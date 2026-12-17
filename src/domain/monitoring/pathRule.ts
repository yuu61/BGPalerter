export interface PathRule {
    matchDescription: string;
    match?: string;
    notMatch?: string;
    maxLength?: number;
    minLength?: number;
}

// For the patterns written by the users, it throws if the pattern is not valid
export const compileRegex = (pattern: string): RegExp =>
    // biome-ignore lint/style/useUnicodeRegex: the u flag rejects patterns that are accepted without it (e.g., "\-")
    new RegExp(pattern);

// The path of a prefix can be a single rule or a list. An empty list is handled as a rule without conditions
export const toPathRules = (path?: PathRule | PathRule[] | null): PathRule[] => [path || []].flat();
