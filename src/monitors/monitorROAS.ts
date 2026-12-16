import Monitor from "./monitor";
import md5 from "md5";
import {diff, getRelevant} from "../utils/rpkiDiffingTool";
import {AS} from "../model";
import {compareStrings, isDefined} from "../utils/helpers";
import moment from "moment";
import ipUtils from "ip-sub";
import batchPromises from "batch-promises";
import type {Metadata, ExpiringElement, Vrp} from "rpki-validator";
import type {MonitorParams} from "./monitor";
import type {VrpDiff} from "../utils/rpkiDiffingTool";
import type Input from "../inputs/input";
import type {Alert, Env, Message, MonitoredAS, MonitoredPrefix, NonEmptyArray} from "../types";

// For each trust anchor, the tolerated percentage of deleted or expiring ROAs
type Tolerance = Record<string, number>;

// Empty if enableAdvancedRpkiStats is false
type ExpiringItems = {type: "roa" | "chain"; expiring: string[]} | {type?: undefined; expiring?: undefined};

type RoasExtra = ExpiringItems & {
    subType: "ta-malfunction" | "ta-expire" | "roa-expire" | "roa-diff";
    rpkiMetadata: Metadata;
    ta?: string;
    diff?: string[];
    vrps?: Vrp[];
    roaExpirationHours?: number;
    vrpCount?: number;
    vrpCountBefore?: number;
    vrpCountAfter?: number;
    disappearedPercentage?: number;
    expiredPercentage?: number;
    expiringVrps?: number;
};

const getTaToleranceDict = (tolerance: number | Tolerance): Tolerance => {
    if (typeof tolerance === "number") {
        return {
            ripe: tolerance,
            apnic: tolerance,
            arin: tolerance,
            lacnic: tolerance,
            afrinic: tolerance
        };
    }

    return tolerance;
};

export interface MonitorROASParams extends MonitorParams {
    enableDiffAlerts?: boolean;
    enableExpirationAlerts?: boolean;
    enableExpirationCheckTA?: boolean;
    enableDeletedCheckTA?: boolean;
    enableAdvancedRpkiStats?: boolean;
    diffEverySeconds?: number;
    checkTaEverySeconds?: number;
    roaExpirationAlertHours?: number;
    checkOnlyASns?: boolean;
    toleranceExpiredRoasTA?: number | Tolerance;
    toleranceDeletedRoasTA?: number | Tolerance;
}

export default class MonitorROAS extends Monitor<string, RoasExtra> {
    // The matched message is directly the text of the alert

    declare params: MonitorROASParams;
    declare monitored: {
        asns: MonitoredAS[];
        prefixes: MonitoredPrefix[];
    };
    declare enableDiffAlerts: boolean;
    declare enableExpirationAlerts: boolean;
    declare enableExpirationCheckTA: boolean;
    declare enableDeletedCheckTA: boolean;
    declare enableAdvancedRpkiStats: boolean;
    declare diffEverySeconds: number;
    declare checkExpirationVrpsEverySeconds: number;
    declare checkTaEverySeconds: number;
    declare roaExpirationAlertHours: number;
    declare checkOnlyASns: boolean;
    declare toleranceExpiredRoasTA: Tolerance;
    declare toleranceDeletedRoasTA: Tolerance;
    declare timesDeletedTAs: Record<string, number>;
    declare seenTAs: Record<string, boolean>;
    declare _oldVrps?: Vrp[];

    constructor(name: string, channel: string, params: MonitorROASParams, env: Env, input: Input) {
        super(name, channel, params, env, input);
        this.logger = env.logger;
        this.rpki = env.rpki;

        // Enabled checks
        this.enableDiffAlerts = params.enableDiffAlerts ?? true;
        this.enableExpirationAlerts = params.enableExpirationAlerts ?? true;
        this.enableExpirationCheckTA = params.enableExpirationCheckTA ?? true;
        this.enableDeletedCheckTA = params.enableDeletedCheckTA ?? true;
        this.diffEverySeconds = Math.max(params.diffEverySeconds || 600, 200);
        this.checkExpirationVrpsEverySeconds = Math.max(this.diffEverySeconds, 300);
        this.checkTaEverySeconds = Math.max(params.checkTaEverySeconds || 15 * 60, this.diffEverySeconds);
        this.enableAdvancedRpkiStats = params.enableAdvancedRpkiStats ?? true;

        // Default parameters
        this.roaExpirationAlertHours = params.roaExpirationAlertHours || 2;
        this.checkOnlyASns = params.checkOnlyASns ?? true;

        this.toleranceExpiredRoasTA = getTaToleranceDict(params.toleranceExpiredRoasTA || 20);
        this.toleranceDeletedRoasTA = getTaToleranceDict(params.toleranceDeletedRoasTA || 20);
        this.timesDeletedTAs = {};
        this.seenTAs = {};
        this.monitored = {
            asns: [],
            prefixes: []
        };

        this._enablePeriodicCheck(this.enableDiffAlerts, this._diffVrps, this.diffEverySeconds);
        this._enablePeriodicCheck(
            this.enableExpirationAlerts,
            this._verifyExpiration,
            this.checkExpirationVrpsEverySeconds
        );

        this._enablePeriodicCheck(this.enableDeletedCheckTA, this._checkDeletedRoasTAs, this.checkTaEverySeconds); // Check for TA malfunctions for too many deleted roas
        this._enablePeriodicCheck(this.enableExpirationCheckTA, this._checkExpirationTAs, this.checkTaEverySeconds); // Check for TA malfunctions for too many expiring roas
    }

    _enablePeriodicCheck = (condition: boolean, checkFunction: () => void, seconds: number) => {
        if (condition) {
            if (!globalThis.EXTERNAL_ROA_EXPIRATION_TEST) {
                setTimeout(() => this._skipIfStaleVrps(checkFunction), 30 * 1000); // Initial run
            }
            setInterval(
                () => this._skipIfStaleVrps(checkFunction),
                globalThis.EXTERNAL_ROA_EXPIRATION_TEST || seconds * 1000
            ); // Periodic run
        }
    };

    _skipIfStaleVrps = (callback: () => void) => {
        if (!this.rpki.getStatus().stale) {
            callback();
        }
    };

    _calculateSizes = (vrps: Vrp[]) => {
        const times: Record<string, number> = {};

        for (const ta of Object.keys(this.seenTAs)) {
            times[ta] = 0;
        }

        // Without ta, the VRPs are counted as "undefined", which never triggers an alert
        for (const vrp of vrps as {ta: string}[]) {
            times[vrp.ta] = (times[vrp.ta] || 0) + 1;
            this.seenTAs[vrp.ta] = true;
        }

        return times;
    };

    _checkDeletedRoasTAs = () => {
        const vrps = this.rpki.getVRPs(); // Get all the vrps as retrieved from the rpki validator
        const sizes = this._calculateSizes(vrps);
        const metadata = this.rpki.getMetadata();

        this.logger.log({
            level: "info",
            message: "Performing TA deletion check"
        });

        for (const [ta, newSize] of Object.entries(sizes)) {
            const oldSize = this.timesDeletedTAs[ta];
            const tolerance = this.toleranceDeletedRoasTA[ta];

            if (oldSize && tolerance !== undefined && oldSize > newSize) {
                const percentage = (100 / oldSize) * (oldSize - newSize);

                if (percentage > tolerance) {
                    const message = `Possible TA malfunction or incomplete VRP file: ${percentage.toFixed(2)}% of the ROAs disappeared from ${ta}`;

                    this.publishAlert(`disappeared-${ta}`, ta, {group: "default"}, message, {
                        rpkiMetadata: metadata,
                        subType: "ta-malfunction",
                        vrpCountBefore: oldSize,
                        vrpCountAfter: newSize,
                        disappearedPercentage: percentage,
                        ta
                    });
                }
            }
        }
        this.timesDeletedTAs = sizes;
    };

    _getExpiringVrps = (vrps: Vrp[]) =>
        vrps.filter(({expires}) => expires && expires - moment.utc().unix() < this.roaExpirationAlertHours * 3600);

    _checkExpirationTAs = () => {
        const vrps = this.rpki.getVRPs();
        const expiringVrps = this._getExpiringVrps(vrps);

        const sizes = this._calculateSizes(vrps);
        const expiringSizes = this._calculateSizes(expiringVrps);

        this.logger.log({
            level: "info",
            message: "Performing TA expiration check"
        });

        for (const [ta, vrpCount] of Object.entries(sizes)) {
            const expiringCount = expiringSizes[ta] ?? 0; // Always defined, see seenTAs
            const percentage = (100 / vrpCount) * expiringCount;
            const tolerance = this.toleranceExpiredRoasTA[ta];

            if (tolerance !== undefined && percentage > tolerance) {
                const currentTaVrps = vrps.filter(i => i.ta === ta);
                this._getExpiringItems(currentTaVrps)
                    .then(extra => {
                        const metadata = this.rpki.getMetadata();
                        const message = `Possible TA malfunction or incomplete VRP file: ${percentage.toFixed(2)}% of the ROAs are expiring in ${ta}`;

                        this.publishAlert(`expiring-${ta}`, ta, {group: "default"}, message, {
                            ...extra,
                            subType: "ta-expire",
                            rpkiMetadata: metadata,
                            expiredPercentage: percentage,
                            ta,
                            vrpCount,
                            expiringVrps: expiringCount
                        });
                    })
                    .catch(error => {
                        this.logger.log({
                            level: "error",
                            message: error
                        });
                    });
            }
        }
    };

    _verifyExpiration = async () => {
        const metadata = this.rpki.getMetadata();
        const expiringRoas = this._getExpiringVrps(this.rpki.getVRPs());

        if (!this.enableExpirationAlerts) {
            return;
        }

        this.logger.log({
            level: "info",
            message: "Performing expiration check on VRPs"
        });

        const prefixesIn = this.monitored.prefixes.map(i => i.prefix);
        const asnsIn = this.monitored.asns.map(i => i.asn.getValue());
        const relevantVrps = getRelevant(expiringRoas, prefixesIn, asnsIn);

        if (relevantVrps.length > 0) {
            const alerts = this.checkOnlyASns ? [] : await this._checkExpirationPrefixes(relevantVrps, metadata);

            for (const _asn of asnsIn) {
                this._checkExpirationAs(relevantVrps, alerts, metadata);
            }
        }
    };

    _getExpiringItems = async (vrps: Vrp[]): Promise<ExpiringItems> => {
        if (!this.enableAdvancedRpkiStats) {
            return {};
        }

        const uniqItems: Record<string, ExpiringElement> = {};

        await batchPromises(1, vrps.slice(0, 40), async vrp => {
            const expiring = vrp.expires ? await this.rpki.getExpiringElements(vrp, vrp.expires) : [];
            for (const item of expiring) {
                uniqItems[item.hash_id] = item;
            }
        });

        const items = Object.values(uniqItems);
        if (items.length === 0) {
            return Promise.reject("Not found yet");
        }

        return {
            type: items.every(i => i.type === "roa") ? "roa" : "chain",
            expiring: items.map(i => i.file)
        };
    };

    _toSortedStrings = (roas: Vrp[]) => [...new Set(roas.map(this._roaToString))].sort(compareStrings);

    _getExpirationMessage = (extra: ExpiringItems, roas: string[]) => {
        const message = `The following ROAs will expire in less than ${this.roaExpirationAlertHours} hours: ${roas.join("; ")}`;

        return extra.type === "chain"
            ? `${message}. The reason is the expiration of the following parent components: ${extra.expiring.join(", ")}`
            : message;
    };

    _getDiffMessage = (roas: string[]) =>
        roas.length <= 10
            ? `ROAs change detected: ${roas.join("; ")}`
            : `ROAs change detected: ${roas.slice(0, 10).join("; ")} and more...`;

    // The hash will prevent alert duplications in case multiple ASes/prefixes are involved
    _getAlertId = (roas: string[]) => md5(roas.join(","));

    _publishExpiringPrefix = async (matchedRule: MonitoredPrefix, roas: Vrp[], vrps: Vrp[], metadata: Metadata) => {
        try {
            const extra = await this._getExpiringItems(roas);
            const alertsStrings = this._toSortedStrings(roas);

            this.publishAlert(
                this._getAlertId(alertsStrings),
                matchedRule.prefix,
                matchedRule,
                this._getExpirationMessage(extra, alertsStrings),
                {
                    ...extra,
                    vrps,
                    roaExpirationHours: this.roaExpirationAlertHours,
                    rpkiMetadata: metadata,
                    subType: "roa-expire"
                }
            );

            return alertsStrings;
        } catch (error) {
            this._logError(error);

            return [];
        }
    };

    _checkExpirationPrefixes = async (vrps: Vrp[], metadata: Metadata): Promise<string[]> => {
        const prefixes = [...new Set(vrps.map(i => i.prefix))];
        const alerts = await Promise.all(
            prefixes.flatMap(prefix => {
                const roas = vrps.filter(i => ipUtils.isEqualPrefix(i.prefix, prefix)); // Get only the ROAs for this prefix
                const matchedRules = this.getMoreSpecificMatches(prefix, false); // Get the matching rule

                return matchedRules.map(matchedRule => this._publishExpiringPrefix(matchedRule, roas, vrps, metadata));
            })
        );

        return alerts.flat();
    };

    _publishExpiringAs = async (matchedRule: MonitoredAS, vrps: Vrp[], unsentVrps: Vrp[], metadata: Metadata) => {
        try {
            const extra = await this._getExpiringItems(vrps);
            const alertsStrings = this._toSortedStrings(unsentVrps);

            this.publishAlert(
                this._getAlertId(alertsStrings),
                matchedRule.asn.getId(),
                matchedRule,
                this._getExpirationMessage(extra, alertsStrings),
                {
                    ...extra,
                    vrps: unsentVrps,
                    roaExpirationHours: this.roaExpirationAlertHours,
                    rpkiMetadata: metadata,
                    subType: "roa-expire"
                }
            );
        } catch (error) {
            this._logError(error);
        }
    };

    // An alert for each AS involved (they may have different user group)
    _getImpactedAsRules = (vrps: Vrp[]) =>
        [...new Set(vrps.map(i => i.asn))].map(asn => this.getMonitoredAsMatch(new AS(asn))).filter(isDefined);

    _checkExpirationAs = (vrps: Vrp[], sent: string[], metadata: Metadata) => {
        try {
            const unsentVrps = vrps.filter(i => !sent.includes(this._roaToString(i)));

            if (unsentVrps.length > 0) {
                for (const matchedRule of this._getImpactedAsRules(vrps)) {
                    this._publishExpiringAs(matchedRule, vrps, unsentVrps, metadata);
                }
            }
        } catch (error) {
            this._logError(error);
        }
    };

    _diffVrps = () => {
        const newVrps = this.rpki.getVRPs(); // Get all the vrps as retrieved from the rpki validator

        if (!this.enableDiffAlerts) {
            return;
        }

        // No diff if there were no vrps before
        if (this._oldVrps) {
            this.logger.log({
                level: "info",
                message: "Performing diff on VRPs"
            });

            const prefixesIn = this.monitored.prefixes.map(i => i.prefix);
            const alerts = this.checkOnlyASns ? [] : this._diffVrpsPrefixes(this._oldVrps, newVrps, prefixesIn);

            for (const {asn} of this.monitored.asns) {
                this._diffVrpsAs(this._oldVrps, newVrps, asn.getValue(), alerts);
            }
        }

        if (newVrps.length > 0) {
            this._oldVrps = newVrps;
        }
    };

    _diffVrpsPrefixes = (oldVrps: Vrp[], newVrps: Vrp[], prefixesIn: string[]): string[] | null => {
        try {
            const roaDiff = diff(oldVrps, newVrps, [], prefixesIn);
            const alerts: string[] = [];

            for (const prefix of new Set(roaDiff.map(i => i.prefix))) {
                const roas = roaDiff.filter(i => ipUtils.isEqualPrefix(i.prefix, prefix)); // Get only the ROAs for this prefix
                const alertsStrings = this._toSortedStrings(roas);

                for (const matchedRule of this.getMoreSpecificMatches(prefix, false)) {
                    alerts.push(...alertsStrings);

                    this.publishAlert(
                        this._getAlertId(alertsStrings),
                        matchedRule.prefix,
                        matchedRule,
                        this._getDiffMessage(alertsStrings),
                        {
                            diff: alertsStrings,
                            subType: "roa-diff",
                            rpkiMetadata: this.rpki.getMetadata()
                        }
                    );
                }
            }

            return alerts;
        } catch (error) {
            this._logError(error);

            return null;
        }
    };

    // sent is null if the diff of the prefixes failed: in this case, there are no alerts for the ASes
    _diffVrpsAs = (oldVrps: Vrp[], newVrps: Vrp[], asn: number | number[], sent: string[] | null) => {
        try {
            const roaDiff = diff(oldVrps, newVrps, asn, []);
            const alertsStrings = sent ? this._toSortedStrings(roaDiff).filter(i => !sent.includes(i)) : [];

            if (alertsStrings.length > 0) {
                for (const matchedRule of this._getImpactedAsRules(roaDiff)) {
                    this.publishAlert(
                        this._getAlertId(alertsStrings),
                        matchedRule.asn.getId(),
                        matchedRule,
                        this._getDiffMessage(alertsStrings),
                        {
                            diff: alertsStrings,
                            subType: "roa-diff",
                            rpkiMetadata: this.rpki.getMetadata()
                        }
                    );
                }
            }
        } catch (error) {
            this._logError(error);
        }
    };

    _logError = (error: unknown) => {
        this.logger.log({
            level: "error",
            message: error
        });
    };

    _roaToString = (roa: Vrp & Partial<VrpDiff>) => {
        if (roa.status) {
            return `${roa.status} <${roa.prefix}, ${roa.asn}, ${roa.maxLength}, ${roa.ta || ""}>`;
        }
        return `<${roa.prefix}, ${roa.asn}, ${roa.maxLength}, ${roa.ta || ""}>`;
    };

    override updateMonitoredResources = () => {
        this.monitored = {
            asns: this.input.getMonitoredASns(),
            prefixes: this.input.getMonitoredPrefixes()
        };
    };

    override filter = (_message: Message) => false;

    override squashAlerts = (alerts: NonEmptyArray<Alert<string, RoasExtra>>) => alerts[0].matchedMessage;

    override monitor = (_message: unknown) => Promise.resolve(true);
}
