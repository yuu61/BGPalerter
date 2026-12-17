// Declarations for the dependencies that do not ship their own types.
// They describe only the parts of each API that are used in this project.

declare module "batch-promises" {
    function batchPromises<T, R>(batchSize: number, items: T[], callback: (item: T) => R | Promise<R>): Promise<R[]>;
    export = batchPromises;
}

declare module "brembo" {
    // Values are serialized with toString(), null and undefined are skipped
    type Value = {toString: () => string} | null | undefined;

    interface BuildOptions {
        path?: string | Value[];
        params?: Record<string, Value>;
        canonical?: boolean;
        anchor?: Value;
    }

    interface ParsedUrl {
        protocol?: string;
        host: string;
        port: string | null;
        domain: string | null;
        path: string[];
        params: Record<string, string | null>;
        anchor?: string;
    }

    const brembo: {
        build: (base: string, options: BuildOptions) => string;
        parse: (url: string) => ParsedUrl;
    };
    export = brembo;
}

declare module "fast-file-logger" {
    interface FileLoggerParams<T> {
        filename: string;
        directory: string;
        symLink?: string;
        logRotatePattern?: string;
        maxRetainedFiles?: number;
        maxFileSizeMB?: number;
        compressOnRotation?: boolean;
        useUTC?: boolean;
        label?: string;
        levels?: string[];
        format?: (item: {data: T; timestamp: string}) => string;
    }

    export default class FileLogger<T = unknown> {
        constructor(params: FileLoggerParams<T>);
        log(data: T): void;
    }
}

declare module "ip-sub" {
    type AddressFamily = 4 | 6;

    const ipUtils: {
        isValidPrefix: (prefix: string) => boolean;
        isValidIP: (ip: string) => boolean;
        getAddressFamily: (ipOrPrefix: string) => AddressFamily;
        applyNetmask: (prefix: string, af?: AddressFamily) => string; // Binary representation
        isSubnet: (prefixContainer: string, prefixContained: string) => boolean;
        isSubnetBinary: (prefixContainer: string, prefixContained: string) => boolean;
        isEqualPrefix: (prefix1: string, prefix2: string) => boolean;
        _isEqualPrefix: (prefix1: string, prefix2: string, af?: AddressFamily) => boolean;
        sortByPrefixLength: (a: string, b: string) => number;
        toPrefix: (ipOrPrefix: string) => string;
    };
    export = ipUtils;
}

declare module "longest-prefix-match" {
    class LongestPrefixMatch<T = unknown> {
        addPrefix(prefix: string, payload: T): void;
        getMatch(prefix: string, all: boolean): T[];
    }
    export = LongestPrefixMatch;
}

declare module "object-fingerprint" {
    export default function fingerprint(value: unknown): string;
}

declare module "rpki-validator" {
    import type {Options, Response} from "redaxios";

    namespace RpkiValidator {
        interface Vrp {
            prefix: string;
            asn: number;
            maxLength: number;
            ta?: string;
            expires?: number; // Unix timestamp
            notBefore?: number; // Unix timestamp
        }

        interface ValidationResult {
            valid: boolean | null; // null if there is no ROA covering the prefix
            reason?: string | null;
            covering: Vrp[];
        }

        interface Metadata {
            buildmachine?: string;
            buildtime?: string | null;
            elapsedtime?: number;
            lastModified?: string | null;
            lastAttempt?: Date;
            lastUpdate?: Date;
            vrps?: number;
        }

        interface ExpiringElement {
            hash_id: string;
            type: string;
            file: string;
        }

        interface ValidatorOptions {
            connector?: string;
            clientId?: string;
            defaultRpkiApi?: string | null;
            advancedStatsRefreshRateMinutes?: number;
            url?: string;
            axios?: (params: Options) => Promise<Response<unknown>>;
        }
    }

    class RpkiValidator {
        static providers: [string, ...string[]]; // The first one is the default

        constructor(options: RpkiValidator.ValidatorOptions);

        validate(prefix: string, origin: string | number, verbose: true): Promise<RpkiValidator.ValidationResult>;
        validate(prefix: string, origin: string | number, verbose: false): Promise<boolean | null>;
        preCache(everyMinutes?: number | null): Promise<boolean>;
        destroy(): void;
        getAvailableConnectors(): Promise<string[]>;
        setConnector(name: string): void;
        setVRPs(vrps: RpkiValidator.Vrp[]): void;
        empty(): void;
        toArray(): RpkiValidator.Vrp[];
        getMetadata(): RpkiValidator.Metadata;
        getExpiringElements(
            vrp: RpkiValidator.Vrp,
            expires: number,
            now: number
        ): Promise<RpkiValidator.ExpiringElement[]>;
    }
    export = RpkiValidator;
}

declare module "syslog-client" {
    import type {EventEmitter} from "node:events";

    namespace syslog {
        interface ClientOptions {
            syslogHostname?: string;
            port?: number;
            transport?: number;
        }

        interface Client extends EventEmitter {
            log: (message: string, options: object, callback: (error?: Error) => void) => void;
            close: () => void;
        }
    }

    const syslog: {
        Transport: {Tcp: number; Udp: number};
        createClient: (target: string, options: syslog.ClientOptions) => syslog.Client;
    };
    export = syslog;
}

declare module "syslogd" {
    namespace syslogd {
        interface SyslogMessage {
            facility: number;
            severity: number;
            tag: string;
            time: Date;
            hostname: string;
            address: string;
            family: string;
            port: number;
            size: number;
            msg: string;
        }

        interface Server {
            listen: (port: number, callback?: (error: Error | null) => void) => Server;
        }
    }

    function syslogd(handler: (message: syslogd.SyslogMessage) => void): syslogd.Server;
    export = syslogd;
}
