import ipUtils from "ip-sub";
import {AS} from "../bgp/asPath";
import {isDefined} from "../shared/collections";
import {compileRegex, toPathRules} from "./pathRule";
import {toNeighbors} from "./prefixList";
import type {PathRule} from "./pathRule";
import type {ASRule, PrefixList, PrefixRule} from "./prefixList";

const areValidNeighbors = (asns: ASRule["upstreams"]) => {
    try {
        toNeighbors(asns);

        return true;
    } catch {
        return false;
    }
};

const isValidLength = (length: unknown) => !length || (typeof length === "number" && length > 1);

const isValidRegex = (pattern?: string) => {
    try {
        return !pattern || Boolean(compileRegex(pattern));
    } catch {
        return false;
    }
};

const getAsErrors = ([asn, {upstreams, downstreams}]: [string, ASRule]): string[] => {
    const errors: string[] = [];

    if (!new AS(asn).isValid()) {
        errors.push("Not a valid AS number in monitorASns");
    }
    if (!areValidNeighbors(upstreams)) {
        errors.push(`One of the upstream ASes provided for AS${asn} is not valid`);
    }
    if (!areValidNeighbors(downstreams)) {
        errors.push(`One of the downstream ASes provided for AS${asn} is not valid`);
    }

    return errors;
};

const getOriginError = (prefix: string, item: PrefixRule): string | null => {
    const isAsn = ["string", "number"].includes(typeof item.asn) || Array.isArray(item.asn);

    return isAsn && new AS(item.asn).isValid() ? null : `Not a valid AS number for: ${prefix}`;
};

const getMonitorsError = (prefix: string, {includeMonitors, excludeMonitors}: PrefixRule): string | null => {
    if (includeMonitors !== undefined && excludeMonitors !== undefined) {
        return `You can define only one of includeMonitor or excludeMonitor for: ${prefix}`;
    }

    if (excludeMonitors !== undefined && !Array.isArray(excludeMonitors)) {
        return `Not a valid excludeMonitor value for: ${prefix}`;
    }

    if (includeMonitors !== undefined && !Array.isArray(includeMonitors)) {
        return `Not a valid includeMonitor value for: ${prefix}`;
    }

    return null;
};

const getPrefixError = ([prefix, item]: [string, PrefixRule], environment: string): string | null => {
    if (!(prefix && ipUtils.isValidPrefix(prefix))) {
        return `Not a valid prefix: ${prefix}`;
    }

    if (environment === "research") {
        item.asn = item.asn || 0;
    }

    const originError = getOriginError(prefix, item);
    if (originError) {
        return originError;
    }

    if (!["string", "number"].includes(typeof item.description)) {
        return `Not a valid description for: ${prefix}`;
    }

    if (typeof item.ignoreMorespecifics !== "boolean") {
        return `Not a valid ignoreMorespecifics value for: ${prefix}`;
    }

    if (item.ignore !== undefined && typeof item.ignore !== "boolean") {
        return `Not a valid ignore value for: ${prefix}`;
    }

    if (toPathRules(item.path).some(rule => !rule || typeof rule !== "object" || Array.isArray(rule))) {
        return `Not a valid path value for: ${prefix}`;
    }

    return getMonitorsError(prefix, item);
};

const getPathRuleError = (rule: PathRule): string | null => {
    if (!rule.matchDescription) {
        return "No matchDescription set";
    }

    for (const pattern of [rule.match, rule.notMatch]) {
        if (!isValidRegex(pattern)) {
            return `Not valid Path regex ${pattern}`;
        }
    }

    if (!isValidLength(rule.maxLength)) {
        return "Not valid maxLength";
    }

    return isValidLength(rule.minLength) ? null : "Not valid minLength";
};

// With the environment "research", the missing origins are replaced in the list itself
export const getPrefixListError = ({options, ...rules}: PrefixList, environment: string): string | undefined => {
    const optionsErrors = Object.entries(options?.monitorASns || {}).flatMap(getAsErrors);
    const prefixesErrors = Object.entries(rules as Record<string, PrefixRule>).map(rule =>
        getPrefixError(rule, environment)
    );
    const [error] = [...prefixesErrors, ...optionsErrors].filter(isDefined);

    return error;
};

// The wrong parameters of the path rules are only reported: the rest of the configuration is loaded anyway
export function* getPathErrors({options: _options, ...rules}: PrefixList): Generator<string> {
    for (const [prefix, {path}] of Object.entries(rules as Record<string, PrefixRule>)) {
        for (const error of toPathRules(path).map(getPathRuleError)) {
            if (error) {
                yield `${error} in the path rules of: ${prefix}`;
            }
        }
    }
}
