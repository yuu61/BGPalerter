import type {Vrp} from "rpki-validator";

function getPrefixes(vrp: Vrp[], asn: number): string[] {
    return [...new Set(vrp.filter(i => i.asn === asn).map(i => i.prefix))];
}

function getRelevant(vrp: Vrp[], prefixes: string[], asns: (number | number[])[] = []): Vrp[] {
    return vrp.filter(i => asns.includes(i.asn) || prefixes.includes(i.prefix));
}

function diff(vrpsOld: Vrp[], vrpsNew: Vrp[], asnIn: number | number[], prefixesIn: string[] = []): VrpDiff[] {
    const asn = Number.parseInt(String(asnIn), 10); // NaN if there is no ASn (empty array)

    let prefixes: string[];
    if (asn) {
        prefixes = [...new Set(prefixesIn)];
    } else {
        prefixes = [...new Set([...prefixesIn, ...getPrefixes(vrpsOld, asn), ...getPrefixes(vrpsNew, asn)])];
    }
    const filteredVrpsOld = JSON.parse(JSON.stringify(getRelevant(vrpsOld, prefixes, [asn]))).map((i: VrpDiff) => {
        i.status = "removed";
        return i;
    });
    const filteredVrpsNew = JSON.parse(JSON.stringify(getRelevant(vrpsNew, prefixes, [asn]))).map((i: VrpDiff) => {
        i.status = "added";
        return i;
    });

    const index: Record<string, VrpDiff[]> = {};

    for (const vrp of filteredVrpsOld.concat(filteredVrpsNew)) {
        const key = `${vrp.ta}-${vrp.prefix}-${vrp.asn}-${vrp.maxLength}`;
        index[key] = index[key] || [];
        index[key].push(vrp);
    }

    return Object.values(index)
        .filter(i => i.length === 1)
        .flat();
}

export type VrpDiff = Vrp & {status: "added" | "removed"};

export {getPrefixes, getRelevant, diff};
