import ipUtils from "ip-sub";
import type {AS} from "../bgp/asPath";
import type {PathRule} from "./pathRule";

export interface MonitoredPrefix {
    prefix: string;
    asn: AS;
    description: string;
    group: string[];
    ignore: boolean;
    ignoreMorespecifics: boolean;
    includeMonitors: string[];
    excludeMonitors: string[];
    path?: PathRule | PathRule[];
}

export interface MonitoredAS {
    asn: AS;
    group: string[];
    upstreams?: AS | null;
    downstreams?: AS | null;
}

// Check if the prefix is already covered by one of the less specifics
export const isContainedIn = (prefix: string, lessSpecifics: MonitoredPrefix[]): boolean => {
    let p1af: 4 | 6;
    let p1b: string;

    try {
        p1af = ipUtils.getAddressFamily(prefix);
        p1b = ipUtils.applyNetmask(prefix, p1af);
    } catch (error) {
        throw new Error(`${(error as Error).message}: ${prefix}`, {cause: error});
    }

    for (const p2 of lessSpecifics) {
        try {
            const p2af = ipUtils.getAddressFamily(p2.prefix);
            if (p1af === p2af && ipUtils.isSubnetBinary(ipUtils.applyNetmask(p2.prefix, p2af), p1b)) {
                return true;
            }
        } catch (error) {
            throw new Error(`${(error as Error).message}: ${p2}`, {cause: error});
        }
    }

    return false;
};
