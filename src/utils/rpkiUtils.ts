import RpkiValidator from "rpki-validator";
import fs from "node:fs";
import axiosEnrich from "./axiosEnrich";
import axios from "redaxios";
import moment from "moment";
import fingerprint from "object-fingerprint";
import type {Metadata, ValidationResult, ValidatorOptions, Vrp} from "rpki-validator";
import type {AS} from "../model";
import type {Announcement, Env, LoadedConfig, Logger, MatchedRule, NonEmptyArray, RpkiConfig} from "../types";

type ValidationCallback = (result: RpkiResult, message: Announcement, matchedRule: MatchedRule) => void;

interface QueueItem {
    message: Announcement;
    matchedRule: MatchedRule;
    callback: ValidationCallback;
}

// The limits of rpki-validator. With a lower value, it downloads the list only once
const minimumRefreshMinutes: Record<string, number> = {
    api: 1,
    cloudflare: 20,
    ntt: 15,
    packetvis: 1,
    ripe: 10,
    rpkiclient: 5
};

export interface RpkiResult extends ValidationResult {
    prefix: string;
    origin: AS;
}

export interface RpkiStatus {
    data: boolean;
    stale: boolean;
    provider: string;
}

export default class RpkiUtils {
    declare config: LoadedConfig;
    declare params: RpkiConfig;
    declare clientId: string;
    declare logger: Logger;
    declare userAgent: string;
    declare status: RpkiStatus;
    declare queue: QueueItem[];
    declare rpki: RpkiValidator;
    declare oldDigest?: string;
    declare watchFileTimer?: NodeJS.Timeout;
    declare _watchedVrpFile?: string | null;
    declare _vrpFileWatcher?: (() => void) | null;
    declare _cannotDownloadErrorOnce?: boolean;

    constructor(env: Env) {
        this.config = env.config;
        this.params = this.config.rpki || {};
        this.clientId = env.clientId || "";
        this.logger = env.logger;
        this.userAgent = `${this.clientId}/${env.version}`;
        const defaultMarkDataAsStaleAfterMinutes = 120;

        if (this.params.preCacheROAs === false) {
            throw new Error("The preCacheROAs parameter is not supported anymore");
        }

        const provider = this._getVrpProvider();
        const refreshMinutes = this._getRefreshMinutes(provider);
        this.params.vrpProvider = provider;
        this.params.refreshVrpListMinutes = refreshMinutes;

        if (
            this.params.markDataAsStaleAfterMinutes !== undefined &&
            this.params.markDataAsStaleAfterMinutes <= (refreshMinutes ?? 0)
        ) {
            this.logger.log({
                level: "error",
                message: `The specified markDataAsStaleAfterMinutes cannot be <= of refreshVrpListMinutes (${defaultMarkDataAsStaleAfterMinutes} minutes will be used).`
            });
            this.params.markDataAsStaleAfterMinutes = defaultMarkDataAsStaleAfterMinutes;
        }

        this.status = {
            data: true,
            stale: false,
            provider
        };

        this._loadRpkiValidator();

        const staleMinutes = this.params.markDataAsStaleAfterMinutes ?? 0;
        if (staleMinutes > 0) {
            this._markAsStale();
            setInterval(this._markAsStale, staleMinutes * 60 * 1000);
        }

        this.queue = [];
        setInterval(this._validateQueue, 500); // Periodically validate prefixes-origin pairs
    }

    _getVrpProvider = (): string => {
        const {url, vrpProvider, vrpFile} = this.params;
        const [defaultProvider] = RpkiValidator.providers;
        const isApi = Boolean(url) || vrpProvider === "api";

        if (isApi && !url) {
            this.params.url = null;
            this.logger.log({
                level: "error",
                message: "No url provided for the vrps api. Using default vrpProvider."
            });
        }

        if (vrpFile) {
            return "external";
        }

        if (isApi) {
            return url ? "api" : defaultProvider;
        }

        if (vrpProvider && !RpkiValidator.providers.includes(vrpProvider)) {
            this.logger.log({
                level: "error",
                message: "The specified vrpProvider is not valid. Using default vrpProvider."
            });

            return defaultProvider;
        }

        return vrpProvider || defaultProvider;
    };

    _getRefreshMinutes = (provider: string): number | null => {
        const {vrpFile, refreshVrpListMinutes} = this.params;
        const minimum = minimumRefreshMinutes[provider] ?? 1;

        if (vrpFile) {
            return null;
        }

        if (refreshVrpListMinutes && refreshVrpListMinutes < minimum) {
            this.logger.log({
                level: "error",
                message: `The specified refreshVrpListMinutes is too low for ${provider} (${minimum} minutes will be used).`
            });
        }

        return Math.max(refreshVrpListMinutes || 0, minimum);
    };

    _loadRpkiValidatorFromVrpProvider = () => {
        if (!this.rpki) {
            const rpkiValidatorOptions: ValidatorOptions = {
                defaultRpkiApi: null,
                connector: this.status.provider,
                clientId: this.clientId,
                advancedStatsRefreshRateMinutes: this.params.advancedStatsRefreshRateMinutes ?? 120,
                axios: axiosEnrich(axios, this.userAgent)
            };

            if (this.params.url) {
                rpkiValidatorOptions.url = this.params.url;
            }
            this.rpki = new RpkiValidator(rpkiValidatorOptions);

            this._preCache();
        }
    };

    _watchVrpFile = (vrpFile: string) => {
        this._watchedVrpFile = vrpFile;

        this._vrpFileWatcher = () => {
            // Watch the external file to refresh the list
            if (this.watchFileTimer) {
                clearTimeout(this.watchFileTimer);
            }
            this.watchFileTimer = setTimeout(() => {
                this.logger.log({
                    level: "info",
                    message: "VRPs reloaded due to file change."
                });
                this._loadRpkiValidatorFromVrpFile(vrpFile);
            }, globalThis.EXTERNAL_DELAY_TEST || 3000);
        };

        fs.watchFile(vrpFile, {interval: globalThis.EXTERNAL_DELAY_TEST || 5007}, this._vrpFileWatcher); // 5007 is the default of Node.js
    };

    stopWatching = () => {
        if (this._watchedVrpFile && this._vrpFileWatcher) {
            fs.unwatchFile(this._watchedVrpFile, this._vrpFileWatcher);
            this._watchedVrpFile = null;
            this._vrpFileWatcher = null;
        }
    };

    _setVrps = (vrps: Vrp[]) => {
        if (this.rpki) {
            this.rpki.empty();
        } else {
            this.rpki = new RpkiValidator({
                defaultRpkiApi: null,
                connector: "external",
                clientId: this.clientId
            });
        }

        this.rpki.setVRPs(vrps);
        this._preCache();
    };

    _loadRpkiValidatorFromVrpFile = (vrpFile: string) => {
        if (fs.existsSync(vrpFile)) {
            try {
                const content: Vrp[] | {roas?: Vrp[]} | null = JSON.parse(fs.readFileSync(vrpFile, "utf8"));
                const vrps = (Array.isArray(content) ? content : content?.roas) || [];

                if (vrps.length > 0) {
                    this._setVrps(vrps);
                } else {
                    this.logger.log({
                        level: "error",
                        message: "The provided VRPs file is empty. Using default vrpProvider."
                    });
                }
            } catch {
                this.logger.log({
                    level: "error",
                    message: "The provided VRPs file cannot be parsed. Using default vrpProvider."
                });
            }
        } else {
            this.logger.log({
                level: "error",
                message: "The provided VRPs file cannot be found. Using default vrpProvider."
            });
        }

        return this._loadRpkiValidatorFromVrpProvider();
    };

    _loadRpkiValidator = () => {
        if (this.params.vrpFile) {
            const vrpFile = this.config.volume + this.params.vrpFile;
            this._loadRpkiValidatorFromVrpFile(vrpFile);
            this._watchVrpFile(vrpFile);
        } else {
            this._loadRpkiValidatorFromVrpProvider();
        }
    };

    _preCache = () =>
        this.rpki
            .preCache(this.params.refreshVrpListMinutes)
            .then(data => {
                this.status.data = true;

                return data;
            })
            .catch(() => {
                if (!this._cannotDownloadErrorOnce) {
                    this.logger.log({
                        level: "error",
                        message: "The VRP list cannot be downloaded."
                    });
                }
                this._cannotDownloadErrorOnce = true;
            });

    _validateQueue = () => {
        const batch = new Map<string, NonEmptyArray<QueueItem>>();

        for (const item of this.queue) {
            const key = `${item.message.originAS.getId()}-${item.message.prefix}`;
            const items = batch.get(key);

            if (items) {
                items.push(item);
            } else {
                batch.set(key, [item]);
            }
        }
        this.queue = [];

        this.validateBatch(
            [...batch.values()].map(([{message}]) => ({
                prefix: message.prefix,
                origin: message.originAS
            }))
        )
            .then((results = []) => {
                for (const result of results) {
                    const items = batch.get(`${result.origin.getId()}-${result.prefix}`) || [];
                    for (const {message, matchedRule, callback} of items) {
                        callback(result, message, matchedRule);
                    }
                }
            })
            .catch(error => {
                this.logger.log({
                    level: "error",
                    message: error
                });
            });
    };

    addToValidationQueue = (message: Announcement, matchedRule: MatchedRule, callback: ValidationCallback) => {
        if (message.originAS && message.prefix) {
            this.queue.push({message, matchedRule, callback});
        }
    };

    validate = (prefix: string, origin: AS) => {
        return (
            this.validateBatch([{prefix, origin}])
                // @ts-expect-error if the validation failed there are no results, and the promise is rejected with a TypeError
                .then(results => results[0])
        );
    };

    _validateOrigin = async ({prefix, origin}: {prefix: string; origin: AS}): Promise<RpkiResult> => {
        const [firstOrigin] = origin.numbers;
        const result = await this.rpki.validate(prefix, firstOrigin, true);

        // AS SET are always invalid
        if (origin.isASset()) {
            return {valid: false, covering: result?.covering ?? [], prefix, origin};
        }

        return {
            ...result,
            valid: result?.valid ?? null,
            covering: result?.covering ?? [],
            prefix,
            origin
        };
    };

    validateBatch = (batch: {prefix: string; origin: AS}[]): Promise<RpkiResult[] | undefined> =>
        this._preCache()
            .then(() => Promise.all(batch.map(this._validateOrigin)))
            .catch((error): undefined => {
                this.logger.log({
                    level: "error",
                    message: `RPKI validation failed due to:${error}`
                });
            });

    getVRPs = (): Vrp[] => this.rpki.toArray();

    getMetadata = (): Metadata => this.rpki.getMetadata();

    getStatus = (): RpkiStatus => this.status;

    _markAsStale = () => {
        const digest = fingerprint(this.getVRPs());

        if (this.oldDigest) {
            const stale = this.oldDigest === digest;

            if (this.status.stale !== stale) {
                if (stale) {
                    this.logger.log({
                        level: "error",
                        message: "The VRP file is stale"
                    });
                } else {
                    this.logger.log({
                        level: "info",
                        message: "The VRP file is back to normal"
                    });
                }
            }

            this.status.stale = stale;
        }

        this.oldDigest = digest;
    };

    getExpiringElements = (vrp: Vrp, expires: number) =>
        this.rpki.getExpiringElements(vrp, expires, moment.utc().unix());
}
