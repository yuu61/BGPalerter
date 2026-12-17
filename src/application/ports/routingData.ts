// The routing data needed to generate the prefix list
export interface Neighbors {
    asn: string;
    upstreams: number[];
    downstreams: number[];
}

export interface AnnouncedPrefix {
    prefix: string;
    timelines: {starttime: string; endtime: string}[];
}

export interface MoreSpecific {
    asn: string;
    description: string;
    prefix: string;
}

export interface RoutingData {
    getAnnouncedPrefixes: (asn: string) => Promise<AnnouncedPrefix[]>; // Rejected in case of error, while the others return an empty result
    getAnnouncedMoreSpecifics: (prefix: string) => Promise<MoreSpecific[]>;
    getMultipleOrigins: (prefix: string) => Promise<number[]>;
    getNeighbors: (asn: string) => Promise<Neighbors | undefined>;
}
