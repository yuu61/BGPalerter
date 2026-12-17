export type NonEmptyArray<T> = [T, ...T[]];

// True if the value is neither null nor undefined
export const isDefined = <T>(value: T | null | undefined): value is T => value !== null && value !== undefined;

// The same order of sort() without arguments
export const compareStrings = (a: string, b: string): number => {
    if (a === b) {
        return 0;
    }

    return a < b ? -1 : 1;
};

export const isNotEmpty = <T>(list: T[] | undefined): list is NonEmptyArray<T> => list !== undefined && list.length > 0;
