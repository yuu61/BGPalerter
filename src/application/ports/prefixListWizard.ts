import type {GeneratePrefixesParameters} from "../prefixListGenerator";

// Asks the user what to monitor, when there is no prefix list yet
export interface PrefixListWizard {
    getParameters: () => Promise<GeneratePrefixesParameters>; // Rejected if the user doesn't want to continue
}
