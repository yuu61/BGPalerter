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
    notValidated?: true; // The validation was not possible. "valid" is null, but the prefix may be covered by a ROA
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
    declare _retryDelayMinutes: number;
    declare _retryTimer?: NodeJS.Timeout | null;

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

        this._retryDelayMinutes = 1;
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
                // If a refresh fails (false), the status doesn't change: the previous list, if any, is still used
                this.status.data ||= data;

                return data;
            })
            .catch(() => {
                this.status.data = false;
                this._retryDownload();

                if (!this._cannotDownloadErrorOnce) {
                    this.logger.log({
                        level: "error",
                        message: "The VRP list cannot be downloaded."
                    });
                }
                this._cannotDownloadErrorOnce = true;
            });

    // If the first download fails, rpki-validator doesn't try again until the next refresh
    _retryDownload = () => {
        if (!this._retryTimer && this._retryDelayMinutes < (this.params.refreshVrpListMinutes ?? 0)) {
            this._retryTimer = setTimeout(
                () => {
                    this._retryTimer = null;

                    if (!this.status.data) {
                        this.rpki.empty(); // Forget the failed download
                        this._preCache();
                    }
                },
                this._retryDelayMinutes * 60 * 1000
            );
            this._retryDelayMinutes *= 2;
        }
    };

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
            .then(results => {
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

    validate = (prefix: string, origin: AS) => this.validateBatch([{prefix, origin}]).then(([result]) => result);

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

    _getNotValidated = ({prefix, origin}: {prefix: string; origin: AS}): RpkiResult => ({
        valid: null,
        covering: [],
        prefix,
        origin,
        notValidated: true
    });

    _logValidationError = (error: unknown) => {
        this.logger.log({
            level: "error",
            message: `RPKI validation failed due to: ${error}`
        });
    };

    // There is always a result for each item, see notValidated
    validateBatch = async (batch: {prefix: string; origin: AS}[]): Promise<RpkiResult[]> => {
        await this._preCache();

        if (batch.length > 0 && !this.status.data) {
            this._logValidationError("the VRP list is not available");

            return batch.map(this._getNotValidated);
        }

        return Promise.all(
            batch.map(item =>
                this._validateOrigin(item).catch(error => {
                    this._logValidationError(error);

                    return this._getNotValidated(item);
                })
            )
        );
    };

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
