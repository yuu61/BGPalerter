export type LogLevel = "error" | "info" | "verbose";

export interface LogEntry {
    level: LogLevel;
    message: unknown; // A string or the caught error
}

export interface Logger {
    log: (entry: LogEntry) => void;
}
