import axios from "redaxios";
import brembo from "brembo";
import merge from "deepmerge";
import batchPromises from "batch-promises";
import RpkiValidator from "rpki-validator";
import {AS} from "./model";
import ipUtils from "ip-sub";
import axiosEnrich from "./utils/axiosEnrich";
import type {GeneratePrefixesParameters, PrefixList} from "./types";

interface Neighbors {
    asn: string;
    upstreams: number[];
    downstreams: number[];
}

interface AnnouncedPrefix {
    prefix: string;
    timelines: {starttime: string; endtime: string}[];
}

interface MoreSpecific {
    asn: string;
    description: string;
    prefix: string;
}

const apiTimeout = 120000;
const clientId = "ntt-bgpalerter";

export = function generatePrefixes(inputParameters: GeneratePrefixesParameters): Promise<PrefixList> {
    let {
        asnList,
        exclude,
        excludeDelegated,
        prefixes,
        monitoredASes,
        debug,
        historical,
        group,
        append,
        logger,
        getCurrentPrefixesList,
        enriched,
        upstreams,
        downstreams
    } = inputParameters;

    const rpki = new RpkiValidator({defaultRpkiApi: null, clientId});

    exclude = exclude || [];
    logger = logger || console.log;
    group = group || "noc";

    const generateList = {} as PrefixList;
    let someNotValidatedPrefixes = false;

    axiosEnrich(axios, clientId);

    if (historical) {
        logger("WARNING: you are using historical visibility data for generating the prefix list.");
    }

    if (!asnList && !prefixes) {
        throw new Error("You need to specify at least an AS number or a list of prefixes.");
    }

    if (asnList && prefixes) {
        throw new Error("You can specify an AS number or a list of prefixes, not both.");
    }

    if (asnList && Array.isArray(asnList) && asnList.length) {
        asnList = asnList.map(i => i.replace("AS", ""));
        if (asnList.some(i => !new AS([i]).isValid())) {
            throw new Error("One of the AS number is not valid");
        }
    }
    if (monitoredASes && Array.isArray(monitoredASes) && monitoredASes.length) {
        monitoredASes = monitoredASes.map(i => i.replace("AS", ""));
        if (monitoredASes.some(i => !new AS([i]).isValid())) {
            throw new Error("One of the AS number is not valid");
        }
    }

    const getNeighbors = (asn: string): Promise<Neighbors | void> => {
        const url = brembo.build("https://stat.ripe.net", {
            path: ["data", "asn-neighbours", "data.json"],
            params: {
                client: clientId,
                resource: asn,
                lod: 0,
                data_overload_limit: "ignore"
            }
        });

        if (debug) {
            logger("Query", url);
        }

        return axios<any>({
            url,
            method: "GET",
            responseType: "json",
            // @ts-expect-error redaxios has no timeout option, this value is ignored
            timeout: apiTimeout
        })
            .then(data => {
                let neighbors: {asn: number; type: string}[] = [];

                if (data.data && data.data.data && data.data.data.neighbours) {
                    const items = data.data.data.neighbours;

                    for (let item of items) {
                        if (item.type === "left" || item.type === "right") {
                            neighbors.push({asn: item.asn, type: item.type});
                        }
                    }
                }

                const uncertain = neighbors.filter(i => i.type === "uncertain");
                const out = {
                    asn,
                    upstreams: neighbors
                        .filter(i => i.type === "left")
                        .concat(uncertain)
                        .map(i => i.asn),
                    downstreams: neighbors
                        .filter(i => i.type === "right")
                        .concat(uncertain)
                        .map(i => i.asn)
                };

                logger(`Detected upstreams for ${out.asn}: ${out.upstreams.join(", ")}`);
                logger(`Detected downstreams for ${out.asn}: ${out.downstreams.join(", ")}`);

                return out;
            })
            .catch(error => {
                logger(error);
                logger(`RIPEstat asn-neighbours query failed: cannot retrieve information for ${asn}`);
            });
    };

    const getMultipleOrigins = (prefix: string): Promise<number[] | void> => {
        const url = brembo.build("https://stat.ripe.net", {
            path: ["data", "prefix-overview", "data.json"],
            params: {
                min_peers_seeing: 0,
                client: clientId,
                resource: prefix,
                data_overload_limit: "ignore"
            }
        });

        if (debug) {
            logger("Query", url);
        }

        return axios<any>({
            url,
            method: "GET",
            responseType: "json",
            // @ts-expect-error redaxios has no timeout option, this value is ignored
            timeout: apiTimeout
        })
            .then(data => {
                let asns: number[] = [];
                if (data.data && data.data.data && data.data.data.asns) {
                    asns = data.data.data.asns.map((i: {asn: number}) => i.asn);
                }

                return asns;
            })
            .catch(error => {
                logger(error);
                logger(`RIPEstat prefix-overview query failed: cannot retrieve information for ${prefix}`);
            });
    };

    const getAnnouncedMoreSpecifics = (prefix: string): Promise<MoreSpecific[] | void> => {
        logger(`Generating monitoring rule for ${prefix}`);
        const url = brembo.build("https://stat.ripe.net", {
            path: ["data", "related-prefixes", "data.json"],
            params: {
                client: clientId,
                resource: prefix,
                data_overload_limit: "ignore"
            }
        });

        if (debug) {
            logger(`Query ${url}`);
        }

        return axios<any>({
            url,
            method: "GET",
            responseType: "json",
            // @ts-expect-error redaxios has no timeout option, this value is ignored
            timeout: apiTimeout
        })
            .then(data => {
                let prefixes: MoreSpecific[] = [];
                if (data.data && data.data.data && data.data.data.prefixes) {
                    prefixes = data.data.data.prefixes
                        .filter((i: {relationship: string}) => i.relationship === "Overlap - More Specific")
                        .map((i: {origin_asn: string; asn_name: string; prefix: string}) => {
                            logger(`Detected more specific ${i.prefix}`);

                            return {
                                asn: i.origin_asn,
                                description: i.asn_name,
                                prefix: i.prefix
                            };
                        });
                }

                return prefixes;
            })
            .catch(() => {
                logger(`RIPEstat related-prefixes query failed: cannot retrieve information for ${prefix}`);
            });
    };

    const generateRule = (
        prefix: string,
        asn: string | null,
        ignoreMorespecifics: boolean,
        description: string | null,
        excludeDelegated?: boolean
    ) =>
        getMultipleOrigins(prefix).then(asns => {
            let origins = asn ? [parseInt(asn)] : [];

            if (asns && Array.isArray(asns) && asns.length) {
                origins = asns.map(i => parseInt(i as unknown as string));
            } else {
                logger(
                    "RIPEstat is having issues in returning the origin ASes of some prefixes. The prefix.yml configuration may be incomplete."
                );
            }

            if (origins.length) {
                generateList[prefix] = generateList[prefix] || {
                    description: description || "No description provided",
                    asn: origins,
                    ignoreMorespecifics: ignoreMorespecifics,
                    ignore: excludeDelegated,
                    group: group
                };
            }
        });

    const getAnnouncedPrefixes = (asn: string): Promise<string[]> => {
        const url = brembo.build("https://stat.ripe.net", {
            path: ["data", "announced-prefixes", "data.json"],
            params: {
                client: clientId,
                resource: asn,
                data_overload_limit: "ignore"
            }
        });

        logger(`Getting announced prefixes of AS${asn}`);

        if (debug) {
            logger(`Query ${url}`);
        }

        return axios<any>({
            url,
            method: "GET",
            responseType: "json",
            // @ts-expect-error redaxios has no timeout option, this value is ignored
            timeout: apiTimeout
        })
            .then((data): AnnouncedPrefix[] => {
                if (data.data && data.data.data && data.data.data.prefixes) {
                    return data.data.data.prefixes.filter((item: AnnouncedPrefix) => {
                        const latest = item.timelines
                            .map(t => (t.endtime ? new Date(t.endtime) : new Date()))
                            .sort((a, b) => (a as any) - (b as any))
                            .pop();

                        const validityPeriodDays = historical
                            ? 3600 * 1000 * 24 * 7
                            : // 7 days
                              3600 * 1000 * 28; // 28 hours (1 day and 4 hours margin)
                        return latest!.getTime() + validityPeriodDays > new Date().getTime();
                    });
                }
                return [];
            })
            .then(list => {
                if (list.length === 0) {
                    logger(
                        `WARNING: no announced prefixes were detected for AS${asn}. If you are sure the AS provided is announcing at least one prefix, this could be an issue with the data source (RIPEstat). Try to run the generate command with the option -H.`
                    );
                }

                return list;
            })
            .then(list => list.filter(i => !exclude.some(excluded => ipUtils.isEqualPrefix(excluded, i.prefix))))
            .then(list => {
                return batchPromises(40, list, i => {
                    return generateRule(i.prefix, asn, false, null, false);
                }).then(() => list.map(i => i.prefix));
            });
    };

    const validatePrefix = (asn: number, prefix: string) => {
        return rpki
            .validate(prefix, asn, false)
            .then(isValid => {
                if (enriched) {
                    generateList[prefix]!.valid = isValid;
                }

                if (isValid === true) {
                    // All good
                } else if (isValid === false) {
                    delete generateList[prefix];
                    logger(`RPKI invalid: ${prefix} ${asn}`);
                } else {
                    generateList[prefix]!.description += " (No ROA available)";
                    someNotValidatedPrefixes = true;
                }
            })
            .catch(error => {
                logger(`RPKI validation query failed: cannot retrieve information for ${prefix}`);
            });
    };

    const getBaseRules = (prefixes?: string[] | null): Promise<string[]> => {
        if (prefixes) {
            return batchPromises(40, prefixes, p => {
                return generateRule(p, null, false, null, false);
            }).then(() => prefixes);
        } else {
            let prefixes: string[] = [];
            return batchPromises(1, asnList!, asn => {
                // One between prefixes and asnList is always defined
                return getAnnouncedPrefixes(asn)
                    .catch(error => {
                        logger(`It was not possible to retrieve the announced prefixes of ${asn}. ${error}`);
                        return prefixes;
                    })
                    .then(plist => (prefixes = prefixes.concat(plist)));
            }).then(() => {
                logger(`Total prefixes detected: ${prefixes.length}`);
                return prefixes;
            });
        }
    };

    return getBaseRules(prefixes)
        .then(items => items.flat())
        .then(prefixes => {
            return batchPromises(1, prefixes, prefix => {
                return getAnnouncedMoreSpecifics(prefix)
                    .then(items => {
                        return batchPromises(1, items as MoreSpecific[], item => {
                            return generateRule(item.prefix, item.asn, true, item.description, excludeDelegated);
                        });
                    })
                    .catch(e => {
                        logger(`Cannot download more specific prefixes of ${prefix} ${e}`);
                    });
            }).catch(e => {
                logger(`Cannot download more specific prefixes ${e}`);
            });
        })
        .then(() => {
            return rpki
                .getAvailableConnectors()
                .then(connectors => rpki.setConnector(connectors[0]!))
                .catch(() => rpki.preCache());
        })
        .then(() => {
            // Check
            return Promise.all(
                Object.keys(generateList).map(prefix =>
                    validatePrefix((generateList[prefix]!.asn as number[])[0]!, prefix)
                )
            ).catch(e => {
                logger(`ROA check failed due to error ${e}`);
            });
        })
        .then(() => {
            // Add the options for monitorASns

            const generateMonitoredAsObject = function (list: string[], asnNeighbors: (Neighbors | void)[]) {
                generateList.options = generateList.options || {};
                generateList.options.monitorASns = generateList.options.monitorASns || {};
                for (let monitoredAs of list) {
                    logger(`Generating generic monitoring rule for AS${monitoredAs}`);
                    const neighbors = asnNeighbors.filter(
                        i => !!i && i.asn.toString() === monitoredAs.toString()
                    ) as Neighbors[];
                    generateList.options.monitorASns[monitoredAs] = {
                        group: group,
                        upstreams: upstreams && neighbors.length ? neighbors[0]!.upstreams : null,
                        downstreams: downstreams && neighbors.length ? neighbors[0]!.downstreams : null
                    };
                }
            };

            let createASesRules: string[] = [];
            if (monitoredASes === true) {
                createASesRules = asnList!; // Not used if there is no asnList
            } else if ((monitoredASes as string[]).length) {
                createASesRules = monitoredASes as string[];
            }

            if (asnList && Array.isArray(asnList) && asnList.length) {
                return batchPromises(1, asnList, getNeighbors).then(asnNeighbors => {
                    generateMonitoredAsObject(createASesRules, asnNeighbors);
                });
            }
            // Otherwise nothing
            return undefined;
        })
        .then(() => {
            if (someNotValidatedPrefixes) {
                logger(
                    "WARNING: the generated configuration is a snapshot of what is currently announced. Some of the prefixes don't have ROA objects associated. Please, verify the config file by hand!"
                );
            }
        })
        .then(() => {
            generateList.options = generateList.options || {};
            generateList.options.generate = {
                exclude,
                excludeDelegated,
                monitoredASes,
                historical,
                group
            };

            if (asnList) {
                generateList.options.generate.asnList = asnList;
            }

            if (prefixes) {
                generateList.options.generate.prefixes = prefixes;
            }

            return append
                ? getCurrentPrefixesList!() // Required by append
                      .then(current =>
                          merge(current, generateList, {
                              arrayMerge: (destinationArray, sourceArray) => {
                                  return [...new Set([...destinationArray, ...sourceArray])];
                              }
                          })
                      )
                : generateList;
        });
};
