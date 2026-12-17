import ipUtils from "ip-sub";
import {AS} from "../bgp/asPath";
import type {MonitoredAS, MonitoredPrefix} from "./monitoredResources";
import type {PathRule} from "./pathRule";

export interface PrefixRule {
    description: string;
    asn: number | string | (number | string)[];
    ignoreMorespecifics: boolean;
    ignore?: boolean | undefined;
    group?: string | string[];
    includeMonitors?: string[];
    excludeMonitors?: string[];
    path?: PathRule | PathRule[];
    valid?: boolean | null;
}

export interface ASRule {
    group?: string | string[];
    upstreams?: number | string | (number | string)[] | null;
    downstreams?: number | string | (number | string)[] | null;
}

export interface PrefixListOptions {
    monitorASns?: Record<string, ASRule> | undefined;
    generate?: GenerateOptions;
}

export type PrefixList = Record<string, PrefixRule> & {options?: PrefixListOptions};

// How the list was generated, to update it automatically
export interface GenerateOptions {
    asnList?: string[] | null;
    exclude?: string[] | null;
    excludeDelegated?: boolean | undefined;
    prefixes?: string[] | null;
    monitoredASes?: string[] | boolean | undefined;
    historical?: boolean | undefined;
    group?: string | null;
}

// The neighbors can be a list or a single AS. If the list is empty, any neighbor triggers an alert
export const toNeighbors = (asns: ASRule["upstreams"]): AS | null => {
    const list = asns === "" ? [] : [asns ?? []].flat();

    return list.length > 0 ? new AS(list) : null;
};

// An undefined list of neighbors means that they are not monitored
export const toMonitoredAS = (
    asn: string,
    {group = "default", upstreams, downstreams, ...rule}: ASRule
): MonitoredAS => ({
    asn: new AS(asn),
    group: [group].flat(),
    ...rule,
    ...(upstreams !== undefined && {upstreams: toNeighbors(upstreams)}),
    ...(downstreams !== undefined && {downstreams: toNeighbors(downstreams)})
});

export const toMonitoredPrefix = (
    prefix: string,
    {group = "default", ignore = false, excludeMonitors = [], includeMonitors = [], ...rule}: PrefixRule
): MonitoredPrefix => ({
    prefix,
    group: [group].flat(),
    ignore,
    excludeMonitors,
    includeMonitors,
    ...rule,
    asn: new AS(rule.asn)
});

// The opposite of toMonitoredAS and toMonitoredPrefix
export const toPrefixList = (
    monitoredPrefixes: MonitoredPrefix[],
    monitoredASes: MonitoredAS[],
    options: PrefixListOptions
): PrefixList => {
    const prefixes: Record<string, unknown> = {};
    const monitorASns: NonNullable<PrefixListOptions["monitorASns"]> = {};

    for (const {prefix, ...rule} of monitoredPrefixes) {
        const entries = Object.entries({...rule, asn: rule.asn.getValue()}).filter(
            ([key, value]) =>
                !(["includeMonitors", "excludeMonitors"].includes(key) && Array.isArray(value) && value.length === 0)
        );
        prefixes[prefix] = JSON.parse(JSON.stringify(Object.fromEntries(entries))); // Don't share the objects
    }

    for (const {asn, group, upstreams, downstreams} of monitoredASes) {
        monitorASns[asn.getValue() as number] = {
            group: [group].flat(),
            upstreams: upstreams ? upstreams.numbers : null,
            downstreams: downstreams ? downstreams.numbers : null
        };
    }

    return {...prefixes, options: {...options, monitorASns}} as PrefixList;
};

// The data sources can be temporarily unavailable: a new list with only a part of the previous entries is not reliable
export const isIncomplete = (
    oldPrefixList: PrefixList,
    newPrefixList: PrefixList,
    thresholdPercentage: number
): boolean => Object.keys(newPrefixList).length <= (Object.keys(oldPrefixList).length / 100) * thresholdPercentage;

// Update newPrefixList with the rules already in use, and remove the new prefixes that cannot be trusted. It returns the removed ones
export const mergePrefixLists = (oldPrefixList: PrefixList, newPrefixList: PrefixList): string[] => {
    const {options: _options, ...oldRules} = oldPrefixList;
    const asns: unknown[] = [
        ...Object.values(oldRules as Record<string, PrefixRule>).map(i => i.asn),
        ...Object.keys(oldPrefixList.options?.monitorASns || {})
    ];
    const newPrefixesNotMergeable: string[] = [];

    for (const [prefix, newRule] of Object.entries(newPrefixList as Record<string, PrefixRule>)) {
        const oldRule = oldPrefixList[prefix];

        if (ipUtils.isValidPrefix(prefix)) {
            if (oldRule) {
                // Apply old description to the prefix
                newPrefixList[prefix] = oldRule;
            } else if (!(newRule.valid || [newRule.asn].flat().some(asn => asns.includes(asn)))) {
                // The prefix didn't exist, it is not RPKI valid, and it is not announced by a monitored ASn
                newPrefixesNotMergeable.push(prefix);
                delete newPrefixList[prefix];
            }
        }
    }

    return newPrefixesNotMergeable;
};
