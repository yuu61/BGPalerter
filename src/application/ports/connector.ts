import type {Input} from "./input";

export interface Connector {
    name: string;
    connected?: boolean;
    connect: () => Promise<unknown>;
    subscribe: (input: Input) => Promise<unknown> | undefined;
    onMessage: (callback: (message: unknown) => void) => void;
    onConnect: (callback: (message: string) => void) => void;
    onDisconnect: (callback: (message?: string) => void) => void;
    onError: (callback: (error: unknown) => void) => void;
}
