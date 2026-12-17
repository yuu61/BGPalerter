import {compileRegex} from "../monitoring/pathRule";
import type {Path} from "../bgp/asPath";
import type {PathRule} from "../monitoring/pathRule";

export interface PathViolation {
    lengthViolation: boolean;
    matchDescription: string;
}

// Null if the path doesn't match the rule
export const getPathViolation = (
    {match, notMatch, maxLength, minLength, matchDescription}: PathRule,
    path: Path
): PathViolation | null => {
    const pathValues = path.getValues();
    const pathString = pathValues.join(",");

    if (match && !compileRegex(match).test(pathString)) {
        return null;
    }

    if (notMatch && compileRegex(notMatch).test(pathString)) {
        return null;
    }

    const tooLong = Boolean(maxLength && pathValues.length > maxLength);
    const tooShort = Boolean(minLength && pathValues.length < minLength);
    const lengthViolation = tooLong || tooShort;

    return !maxLength || lengthViolation ? {lengthViolation, matchDescription} : null;
};
