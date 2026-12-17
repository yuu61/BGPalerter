import type {MonitoredAS, MonitoredPrefix} from "../../domain/monitoring/monitoredResources";

// The monitored resources. By default they are in prefixes.yml, written by the user or generated automatically
export interface Input {
    onChange: (callback: () => void) => void;
    getMonitoredPrefixes: () => MonitoredPrefix[];
    getMonitoredASns: () => MonitoredAS[];
    getMonitoredLessSpecifics: () => MonitoredPrefix[];
    getMonitoredMoreSpecifics: () => MonitoredPrefix[];
    getMoreSpecificMatches: (prefix: string, includeIgnoredMorespecifics?: boolean) => MonitoredPrefix[];
}
