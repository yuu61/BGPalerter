import ipUtils from "ip-sub";
import type {Announcement} from "../bgp/messages";
import type {MonitoredPrefix} from "../monitoring/monitoredResources";

// A possible hijack
export const isUnexpectedOrigin = (rule: MonitoredPrefix, {originAS}: Announcement): boolean =>
    !(rule.ignore || rule.asn.includes(originAS));

export const isNewMoreSpecific = (rule: MonitoredPrefix, {originAS, prefix}: Announcement): boolean =>
    !rule.ignore && rule.asn.includes(originAS) && !ipUtils._isEqualPrefix(rule.prefix, prefix);

// The withdrawals of the more specifics are not relevant
export const isVisibilityLoss = (rule: MonitoredPrefix, prefix: string): boolean =>
    !rule.ignore && ipUtils._isEqualPrefix(rule.prefix, prefix);
