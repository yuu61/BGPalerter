import axios from "redaxios";
import brembo from "brembo";
import type {AnnouncedPrefix, MoreSpecific, Neighbors, RoutingData} from "../../application/ports/routingData";

// Only the parts used here
interface RipeStatAnswer<T> {
    data?: T;
}

const apiTimeout = 120000;

export default class RipeStat implements RoutingData {
    declare clientId: string;
    declare logger: (...messages: unknown[]) => void;
    declare debug: boolean;

    constructor(clientId: string, logger: (...messages: unknown[]) => void, debug: boolean) {
        this.clientId = clientId;
        this.logger = logger;
        this.debug = debug;
    }

    _queryRipeStat = <T>(dataset: string, params: Record<string, string | number>): Promise<T | undefined> => {
        const url = brembo.build("https://stat.ripe.net", {
            path: ["data", dataset, "data.json"],
            params: {
                ...params,
                data_overload_limit: "ignore"
            }
        });

        if (this.debug) {
            this.logger("Query", url);
        }

        return axios<RipeStatAnswer<T>>({
            url,
            method: "GET",
            responseType: "json",
            // @ts-expect-error redaxios has no timeout option, this value is ignored
            timeout: apiTimeout
        }).then(({data}) => data?.data);
    };

    getNeighbors = (asn: string): Promise<Neighbors | undefined> =>
        this._queryRipeStat<{neighbours?: {asn: number; type: string}[]}>("asn-neighbours", {
            client: this.clientId,
            resource: asn,
            lod: 0
        })
            .then(data => {
                const neighbors = data?.neighbours || [];
                const out = {
                    asn,
                    upstreams: neighbors.filter(i => i.type === "left").map(i => i.asn),
                    downstreams: neighbors.filter(i => i.type === "right").map(i => i.asn)
                };

                this.logger(`Detected upstreams for ${out.asn}: ${out.upstreams.join(", ")}`);
                this.logger(`Detected downstreams for ${out.asn}: ${out.downstreams.join(", ")}`);

                return out;
            })
            .catch((error): undefined => {
                this.logger(error);
                this.logger(`RIPEstat asn-neighbours query failed: cannot retrieve information for ${asn}`);
            });

    getMultipleOrigins = (prefix: string): Promise<number[]> =>
        this._queryRipeStat<{asns?: {asn: number}[]}>("prefix-overview", {
            min_peers_seeing: 0,
            client: this.clientId,
            resource: prefix
        })
            .then(data => (data?.asns || []).map(i => i.asn))
            .catch(error => {
                this.logger(error);
                this.logger(`RIPEstat prefix-overview query failed: cannot retrieve information for ${prefix}`);

                return [];
            });

    getAnnouncedMoreSpecifics = (prefix: string): Promise<MoreSpecific[]> => {
        this.logger(`Generating monitoring rule for ${prefix}`);

        return this._queryRipeStat<{
            prefixes?: {relationship: string; origin_asn: string; asn_name: string; prefix: string}[];
        }>("related-prefixes", {
            client: this.clientId,
            resource: prefix
        })
            .then(data =>
                (data?.prefixes || [])
                    .filter(i => i.relationship === "Overlap - More Specific")
                    .map(i => {
                        this.logger(`Detected more specific ${i.prefix}`);

                        return {
                            asn: i.origin_asn,
                            description: i.asn_name,
                            prefix: i.prefix
                        };
                    })
            )
            .catch(() => {
                this.logger(`RIPEstat related-prefixes query failed: cannot retrieve information for ${prefix}`);

                return [];
            });
    };

    getAnnouncedPrefixes = (asn: string): Promise<AnnouncedPrefix[]> =>
        this._queryRipeStat<{prefixes?: AnnouncedPrefix[]}>("announced-prefixes", {
            client: this.clientId,
            resource: asn
        }).then(data => data?.prefixes || []);
}
