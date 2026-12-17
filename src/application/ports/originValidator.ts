// The RPKI validation needed to generate the prefix list. It doesn't use the configuration, unlike the one in rpki.ts
export interface OriginValidator {
    getAvailableConnectors: () => Promise<string[]>;
    setConnector: (connector: string) => void;
    preCache: () => Promise<unknown>;
    validate: (prefix: string, origin: number, verbose: false) => Promise<boolean | null>;
}
