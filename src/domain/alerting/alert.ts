import type {AS} from "../bgp/asPath";
import type {NonEmptyArray} from "../shared/collections";
import type {PathRule} from "../monitoring/pathRule";

// The rule triggering an alert: a monitored prefix, a monitored AS, or just a user group
export interface MatchedRule {
    group?: string | string[];
    prefix?: string;
    asn?: AS | string;
    description?: string;
    path?: PathRule | PathRule[];
}

export interface Alert<M = unknown, E = unknown> {
    timestamp: number;
    affected: string | number;
    matchedRule: MatchedRule;
    matchedMessage: M;
    extra: E;
}

// What the reports receive: all the alerts with the same id, squashed
export interface AlertGroup {
    id: string;
    truncated: number | false;
    origin: string;
    earliest: number;
    latest: number;
    affected: string | number;
    message: string;
    data: NonEmptyArray<Alert>;
    hash?: string;
}
