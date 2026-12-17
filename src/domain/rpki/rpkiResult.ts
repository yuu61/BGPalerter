import type {ValidationResult} from "rpki-validator";
import type {AS} from "../bgp/asPath";

export interface RpkiResult extends ValidationResult {
    prefix: string;
    origin: AS;
    notValidated?: true; // The validation was not possible. "valid" is null, but the prefix may be covered by a ROA
}

export interface Route {
    prefix: string;
    origin: AS;
}

// AS SET are always invalid
export const toRpkiResult = ({prefix, origin}: Route, result: ValidationResult | null | undefined): RpkiResult =>
    origin.isASset()
        ? {valid: false, covering: result?.covering ?? [], prefix, origin}
        : {...result, valid: result?.valid ?? null, covering: result?.covering ?? [], prefix, origin};

export const toNotValidated = ({prefix, origin}: Route): RpkiResult => ({
    valid: null,
    covering: [],
    prefix,
    origin,
    notValidated: true
});
