import type {ExpiringElement, Metadata, Vrp} from "rpki-validator";
import type {MatchedRule} from "../../domain/alerting/alert";
import type {AS} from "../../domain/bgp/asPath";
import type {Announcement} from "../../domain/bgp/messages";
import type {RpkiResult} from "../../domain/rpki/rpkiResult";

export type ValidationCallback = (result: RpkiResult, message: Announcement, matchedRule: MatchedRule) => void;

export interface RpkiStatus {
    data: boolean;
    stale: boolean;
    provider: string;
}

export interface Rpki {
    addToValidationQueue: (message: Announcement, matchedRule: MatchedRule, callback: ValidationCallback) => void;
    validate: (prefix: string, origin: AS) => Promise<RpkiResult | undefined>;
    validateBatch: (batch: {prefix: string; origin: AS}[]) => Promise<RpkiResult[]>;
    getVRPs: () => Vrp[];
    getMetadata: () => Metadata;
    getStatus: () => RpkiStatus;
    getExpiringElements: (vrp: Vrp, expires: number) => Promise<ExpiringElement[]>;
}
