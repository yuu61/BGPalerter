// Types shared by connectors, monitors, and reports
// "exactOptionalPropertyTypes" is enabled: "| undefined" marks the optional properties that can also be explicitly set to undefined

import type {AS, Path} from "./model";
import type RpkiUtils from "./utils/rpkiUtils";
import type Storage from "./utils/storage";
import type PubSub from "./utils/pubSub";
import type Connector from "./connectors/connector";
import type Input from "./inputs/input";
import type Monitor from "./monitors/monitor";
import type Report from "./reports/report";
import type Config from "./config/config";

export type NonEmptyArray<T> = [T, ...T[]];

// Logging

export type LogLevel = "error" | "info" | "verbose";

export interface LogEntry {
    level: LogLevel;
    message: unknown; // A string or the caught error
}

export interface Logger {
    log: (entry: LogEntry) => void;
}

// Messages, produced by the transform method of the connectors

export interface Announcement {
    type: "announcement";
    prefix: string;
    peer: string;
    peerAS?: string | undefined;
    path: Path;
    originAS: AS;
    nextHop: string | null;
    aggregator: unknown;
    timestamp?: number;
    communities?: unknown[] | undefined;
}

export interface Withdrawal {
    type: "withdrawal";
    prefix: string;
    peer: string | null;
    peerAS?: string | undefined;
    path?: undefined;
    originAS?: undefined;
    timestamp?: number;
}

export interface SoftwareUpdate {
    type: "software-update";
    currentVersion: string;
    newVersion: string;
    repo: string;
}

export type BgpMessage = Announcement | Withdrawal;

export type Message = BgpMessage | SoftwareUpdate;

// Monitored resources

export interface PathRule {
    matchDescription: string;
    match?: string;
    notMatch?: string;
    maxLength?: number;
    minLength?: number;
}

export interface MonitoredPrefix {
    prefix: string;
    asn: AS;
    description: string;
    group: string[];
    ignore: boolean;
    ignoreMorespecifics: boolean;
    includeMonitors: string[];
    excludeMonitors: string[];
    path?: PathRule | PathRule[];
}

export interface MonitoredAS {
    asn: AS;
    group: string[];
    upstreams?: AS | null;
    downstreams?: AS | null;
}

// The content of prefixes.yml

export interface PrefixRule {
    description: string;
    asn: number | string | (number | string)[];
    ignoreMorespecifics: boolean;
    ignore?: boolean | undefined;
    group?: string | string[];
    includeMonitors?: string[];
    excludeMonitors?: string[];
    path?: PathRule | PathRule[];
    valid?: boolean | null;
}

export interface ASRule {
    group?: string | string[];
    upstreams?: number | string | (number | string)[] | null;
    downstreams?: number | string | (number | string)[] | null;
}

export interface PrefixListOptions {
    monitorASns?: Record<string, ASRule> | undefined;
    generate?: GeneratePrefixesParameters;
}

export type PrefixList = Record<string, PrefixRule> & {options?: PrefixListOptions};

export interface GeneratePrefixesParameters {
    asnList?: string[] | null;
    exclude?: string[] | null;
    excludeDelegated?: boolean | undefined;
    prefixes?: string[] | null;
    monitoredASes?: string[] | boolean | undefined;
    debug?: boolean;
    historical?: boolean | undefined;
    group?: string | null;
    append?: boolean;
    logger?: ((...messages: unknown[]) => void) | null;
    getCurrentPrefixesList?: () => Promise<PrefixList>;
    enriched?: boolean;
    upstreams?: boolean;
    downstreams?: boolean;
}

// Alerts

// The rule triggering an alert: a monitored prefix, a monitored AS, or just a user group
export interface MatchedRule {
    group?: string | string[];
    prefix?: string;
    asn?: AS | string;
    description?: string;
    path?: PathRule | PathRule[];
}

export interface Alert<M = unknown, E = unknown> {
    timestamp: number;
    affected: string | number;
    matchedRule: MatchedRule;
    matchedMessage: M;
    extra: E;
}

// What the reports receive: all the alerts with the same id, squashed
export interface AlertGroup {
    id: string;
    truncated: number | false;
    origin: string;
    earliest: number;
    latest: number;
    affected: string | number;
    message: string;
    data: NonEmptyArray<Alert>;
    hash?: string;
}

// Configuration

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

export interface LoadedConnector {
    class: ConnectorConstructor;
    name: string;
    params?: ModuleParams | undefined;
}

export interface LoadedMonitor {
    class: MonitorConstructor;
    name: string;
    channel: string;
    params?: ModuleParams | undefined;
}

export interface LoadedReport {
    file: string;
    class: ReportConstructor;
    channels: string[];
    params?: ModuleParams | undefined;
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

// The configuration after env.ts replaced the module definitions with the loaded classes
export interface LoadedConfig extends Omit<UserConfig, "connectors" | "monitors" | "reports" | "volume"> {
    connectors: LoadedConnector[];
    monitors: LoadedMonitor[];
    reports: LoadedReport[];
    volume: string; // Empty if not configured
}

// Environment, shared by all the components

export interface Env {
    version: string;
    clientId: string;
    instanceId: string;
    config: LoadedConfig;
    logger: Logger;
    pubSub: PubSub;
    rpki: RpkiUtils;
    storage: Storage;
    agent?: unknown;
}

// Constructors of the pluggable components

export interface ConnectorConstructor {
    new (name: string, params: never, env: Env): Connector; // Each connector declares its own params

    transform: (message: never) => Message[] | undefined;
}

export type MonitorConstructor = new (name: string, channel: string, params: never, env: Env, input: Input) => Monitor;

export type ReportConstructor = new (channels: string[], params: never, env: Env) => Report;

export type ConfigConnectorConstructor = new () => Pick<Config, "retrieve">;

export type InputConnectorConstructor = new (env: Env) => Input;
