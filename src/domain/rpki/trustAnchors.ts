import type {Vrp} from "rpki-validator";

// For each trust anchor, the tolerated percentage of deleted or expiring ROAs
export type Tolerance = Record<string, number>;

export const toTolerance = (tolerance: number | Tolerance): Tolerance =>
    typeof tolerance === "number"
        ? {ripe: tolerance, apnic: tolerance, arin: tolerance, lacnic: tolerance, afrinic: tolerance}
        : tolerance;

// Number of ROAs for each trust anchor. The ones already seen are always included and the new ones are added to them
export const countByTrustAnchor = (vrps: Vrp[], seen: Record<string, boolean>): Record<string, number> => {
    const sizes: Record<string, number> = {};

    for (const ta of Object.keys(seen)) {
        sizes[ta] = 0;
    }

    // Without ta, the VRPs are counted as "undefined", which never triggers an alert
    for (const vrp of vrps as {ta: string}[]) {
        sizes[vrp.ta] = (sizes[vrp.ta] || 0) + 1;
        seen[vrp.ta] = true;
    }

    return sizes;
};

// The trust anchors that lost too many ROAs since the previous count
export const findMassDeletions = (
    previousSizes: Record<string, number>,
    sizes: Record<string, number>,
    tolerance: Tolerance
): {ta: string; percentage: number; before: number; after: number}[] =>
    Object.entries(sizes).flatMap(([ta, after]) => {
        const before = previousSizes[ta];
        const tolerated = tolerance[ta];

        if (!before || tolerated === undefined || after >= before) {
            return [];
        }

        const percentage = (100 / before) * (before - after);

        return percentage > tolerated ? [{ta, percentage, before, after}] : [];
    });

// The trust anchors with too many ROAs that are going to expire
export const findMassExpirations = (
    sizes: Record<string, number>,
    expiringSizes: Record<string, number>,
    tolerance: Tolerance
): {ta: string; percentage: number; total: number; expiring: number}[] =>
    Object.entries(sizes).flatMap(([ta, total]) => {
        const expiring = expiringSizes[ta] ?? 0;
        const tolerated = tolerance[ta];
        const percentage = (100 / total) * expiring;

        return tolerated !== undefined && percentage > tolerated ? [{ta, percentage, total, expiring}] : [];
    });
