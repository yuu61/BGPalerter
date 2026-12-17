import type Storage from "./ports/storage";
import type PubSub from "./pubSub";
import type {Connector} from "./ports/connector";
import type {Input} from "./ports/input";
import type Monitor from "./monitors/monitor";
import type {Report} from "./ports/report";
import type {HttpClient} from "./ports/httpClient";
import type {Rpki} from "./ports/rpki";
import type {Logger} from "./ports/logger";
import type {PrefixListWizard} from "./ports/prefixListWizard";
import type {Message} from "./message";
import type {ModuleParams, UserConfig} from "./configuration";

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
    file?: string; // Only to find its user groups, see configYml.ts
    class: ReportConstructor;
    channels: string[];
    params?: ModuleParams | undefined;
}

// The configuration after env.ts replaced the module definitions with the loaded classes
export interface LoadedConfig extends Omit<UserConfig, "connectors" | "monitors" | "reports" | "volume"> {
    connectors: LoadedConnector[];
    monitors: LoadedMonitor[];
    reports: LoadedReport[];
    volume: string; // Empty if not configured
}

export interface Env {
    version: string;
    clientId: string;
    instanceId: string;
    config: LoadedConfig;
    logger: Logger;
    pubSub: PubSub;
    rpki: Rpki;
    storage: Storage;
    http: HttpClient;
    prefixListWizard: PrefixListWizard;
    agent?: unknown;
}

export interface ConnectorConstructor {
    new (name: string, params: never, env: Env): Connector; // Each connector declares its own params

    transform: (message: never) => Message[] | undefined;
}

export type MonitorConstructor = new (name: string, channel: string, params: never, env: Env, input: Input) => Monitor;

export type ReportConstructor = new (channels: string[], params: never, env: Env) => Report;
