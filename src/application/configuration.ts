export type ModuleParams = Record<string, unknown>;

export interface ModuleDefinition {
    file: string;
    external?: boolean;
    params?: ModuleParams;
}

export interface ConnectorDefinition extends ModuleDefinition {
    name: string;
}

export interface MonitorDefinition extends ModuleDefinition {
    name: string;
    channel: string;
}

export interface ReportDefinition extends ModuleDefinition {
    channels: string[];
}

export interface LoggingConfig {
    directory: string;
    logRotatePattern: string;
    maxRetainedFiles: number;
    maxFileSizeMB: number;
    compressOnRotation: boolean;
    useUTC?: boolean;
}

export interface RpkiConfig {
    vrpProvider?: string;
    vrpFile?: string;
    url?: string | null;
    refreshVrpListMinutes?: number | null;
    markDataAsStaleAfterMinutes?: number;
    advancedStatsRefreshRateMinutes?: number;
    preCacheROAs?: boolean;
}

export interface RestConfig {
    host?: string | null | undefined;
    port?: number | undefined;
}

// The content of config.yml
export interface UserConfig {
    configVersion?: number;
    environment: string;
    connectors: ConnectorDefinition[];
    monitors: MonitorDefinition[];
    reports: ReportDefinition[];
    processMonitors?: ModuleDefinition[];
    monitoredPrefixesFiles?: string[];
    groupsFile?: string;
    notificationIntervalSeconds: number;
    alertOnlyOnce?: boolean;
    persistStatus?: boolean;
    generatePrefixListEveryDays?: number;
    logging: LoggingConfig;
    rpki?: RpkiConfig;
    rest?: RestConfig;
    checkForUpdatesAtBoot?: boolean;
    pidFile?: string;
    fadeOffSeconds?: number;
    checkFadeOffGroupsSeconds?: number;
    maxMessagesPerSecond?: number;
    multiProcess?: boolean;
    volume?: string;
    httpProxy?: unknown; // No longer supported
    uptimeMonitor?: unknown; // No longer supported
}
