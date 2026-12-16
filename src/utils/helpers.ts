import type {NonEmptyArray, PathRule} from "../types";

// True if the value is neither null nor undefined
export const isDefined = <T>(value: T | null | undefined): value is T => value !== null && value !== undefined;

// The same order of sort() without arguments
export const compareStrings = (a: string, b: string): number => {
    if (a === b) {
        return 0;
    }

    return a < b ? -1 : 1;
};

// For the patterns written by the users, it throws if the pattern is not valid
export const compileRegex = (pattern: string): RegExp =>
    // biome-ignore lint/style/useUnicodeRegex: the u flag rejects patterns that are accepted without it (e.g., "\-")
    new RegExp(pattern);

export const isNotEmpty = <T>(list: T[] | undefined): list is NonEmptyArray<T> => list !== undefined && list.length > 0;

// The path of a prefix can be a single rule or a list. An empty list is handled as a rule without conditions
export const toPathRules = (path?: PathRule | PathRule[] | null): PathRule[] => [path || []].flat();
