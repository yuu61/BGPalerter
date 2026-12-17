import {compareStrings} from "../shared/collections";
import type {Vrp} from "rpki-validator";
import type {VrpDiff} from "./vrpDiff";

export const roaToString = ({status, prefix, asn, maxLength, ta}: Vrp & Partial<VrpDiff>): string => {
    const roa = `<${prefix}, ${asn}, ${maxLength}, ${ta || ""}>`;

    return status ? `${status} ${roa}` : roa;
};

// The ID of the alerts depends on this order
export const toSortedStrings = (roas: Vrp[]): string[] => [...new Set(roas.map(roaToString))].sort(compareStrings);

export const isExpiring = ({expires}: Vrp, hours: number, nowSeconds: number): boolean =>
    Boolean(expires && expires - nowSeconds < hours * 3600);
