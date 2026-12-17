import type {Route} from "./rpkiResult";

// The routes that were RPKI valid, needed to detect the ROAs that disappear
export type ValidAnnouncements = Record<string, {date: number; rpkiValid: boolean}>;

// It is also the key of the stored items, and it is part of the ID of the alerts
export const getRouteKey = ({prefix, origin}: Route): string =>
    `a${[prefix, origin.getValue()].join("-").replace(/[./:]/gu, "_")}`;

export const isRecentlyValid = (seen: ValidAnnouncements, key: string, validity: number, now: number): boolean => {
    const item = seen[key];

    return Boolean(item?.rpkiValid && item.date + validity >= now);
};

export const deleteExpired = (seen: ValidAnnouncements, validity: number, now: number) => {
    for (const [key, {date}] of Object.entries(seen)) {
        if (date + validity < now) {
            delete seen[key];
        }
    }
};
