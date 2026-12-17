import ipUtils from "ip-sub";
import type {AS} from "../bgp/asPath";
import type {MonitoredAS, MonitoredPrefix} from "./monitoredResources";

// If includeMonitors is not empty, excludeMonitors is ignored
export const isMonitorIncluded = (
    {includeMonitors, excludeMonitors}: Pick<MonitoredPrefix, "includeMonitors" | "excludeMonitors">,
    monitorName: string
): boolean =>
    includeMonitors.length > 0 ? includeMonitors.includes(monitorName) : !excludeMonitors.includes(monitorName);

export const findMonitoredAS = (monitored: MonitoredAS[], originAS: AS): MonitoredAS | null =>
    monitored.find(i => originAS.includes(i.asn)) ?? null;

// A rule is valid also for the more specifics of its prefix, unless ignoreMorespecifics is true
export const isRuleApplicable = (
    rule: Pick<MonitoredPrefix, "prefix" | "ignoreMorespecifics">,
    prefix: string,
    includeIgnoredMorespecifics: boolean
): boolean => includeIgnoredMorespecifics || !rule.ignoreMorespecifics || ipUtils._isEqualPrefix(rule.prefix, prefix);
