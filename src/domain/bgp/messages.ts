import type {AS, Path} from "./asPath";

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

export type BgpMessage = Announcement | Withdrawal;
