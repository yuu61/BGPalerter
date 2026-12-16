import axios from "redaxios";
import brembo from "brembo";
import merge from "deepmerge";
import batchPromises from "batch-promises";
import RpkiValidator from "rpki-validator";
import {AS} from "./model";
import ipUtils from "ip-sub";
import axiosEnrich from "./utils/axiosEnrich";
import type {ASRule, GeneratePrefixesParameters, PrefixList, PrefixRule} from "./types";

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

// The answers of RIPEstat, only the parts used here
interface RipeStat<T> {
    data?: T;
}

const apiTimeout = 120000;
const validityPeriodMs = 3600 * 1000 * 28; // 28 hours (1 day and 4 hours margin)
const historicalValidityPeriodMs = 3600 * 1000 * 24 * 7; // 7 days
const clientId = "ntt-bgpalerter";

const parseAsnList = (asns: string[]): string[] => {
    const parsed = asns.map(i => i.replace("AS", ""));
    if (parsed.some(i => !new AS([i]).isValid())) {
        throw new Error("One of the AS number is not valid");
    }

    return parsed;
};

const noRoaDescription = " (No ROA available)";

export = function generatePrefixes(inputParameters: GeneratePrefixesParameters): Promise<PrefixList> {
    const {
        excludeDelegated,
        prefixes,
        debug,
        historical,
        append,
        getCurrentPrefixesList,
        enriched,
        upstreams,
        downstreams
    } = inputParameters;

    const rpki = new RpkiValidator({defaultRpkiApi: null, clientId});

    const exclude = inputParameters.exclude || [];
    const logger = inputParameters.logger || console.log;
    const group = inputParameters.group || "noc";

    const generateList = {} as PrefixList;
    let someNotValidatedPrefixes = false;

    axiosEnrich(axios, clientId);

    if (historical) {
        logger("WARNING: you are using historical visibility data for generating the prefix list.");
    }

    if (!(inputParameters.asnList || prefixes)) {
        throw new Error("You need to specify at least an AS number or a list of prefixes.");
    }

    if (inputParameters.asnList && prefixes) {
        throw new Error("You can specify an AS number or a list of prefixes, not both.");
    }

    const asnList = inputParameters.asnList && parseAsnList(inputParameters.asnList);
    const monitoredASes = Array.isArray(inputParameters.monitoredASes)
        ? parseAsnList(inputParameters.monitoredASes)
        : inputParameters.monitoredASes;

    const queryRipeStat = <T>(dataset: string, params: Record<string, string | number>): Promise<T | undefined> => {
        const url = brembo.build("https://stat.ripe.net", {
            path: ["data", dataset, "data.json"],
            params: {
                ...params,
                data_overload_limit: "ignore"
            }
        });

        if (debug) {
            logger("Query", url);
        }

        return axios<RipeStat<T>>({
            url,
            method: "GET",
            responseType: "json",
            // @ts-expect-error redaxios has no timeout option, this value is ignored
            timeout: apiTimeout
        }).then(({data}) => data?.data);
    };

    const getNeighbors = (asn: string): Promise<Neighbors | undefined> =>
        queryRipeStat<{neighbours?: {asn: number; type: string}[]}>("asn-neighbours", {
            client: clientId,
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

                logger(`Detected upstreams for ${out.asn}: ${out.upstreams.join(", ")}`);
                logger(`Detected downstreams for ${out.asn}: ${out.downstreams.join(", ")}`);

                return out;
            })
            .catch((error): undefined => {
                logger(error);
                logger(`RIPEstat asn-neighbours query failed: cannot retrieve information for ${asn}`);
            });

    const getMultipleOrigins = (prefix: string): Promise<number[]> =>
        queryRipeStat<{asns?: {asn: number}[]}>("prefix-overview", {
            min_peers_seeing: 0,
            client: clientId,
            resource: prefix
        })
            .then(data => (data?.asns || []).map(i => i.asn))
            .catch(error => {
                logger(error);
                logger(`RIPEstat prefix-overview query failed: cannot retrieve information for ${prefix}`);

                return [];
            });

    const getAnnouncedMoreSpecifics = (prefix: string): Promise<MoreSpecific[]> => {
        logger(`Generating monitoring rule for ${prefix}`);

        return queryRipeStat<{
            prefixes?: {relationship: string; origin_asn: string; asn_name: string; prefix: string}[];
        }>("related-prefixes", {
            client: clientId,
            resource: prefix
        })
            .then(data =>
                (data?.prefixes || [])
                    .filter(i => i.relationship === "Overlap - More Specific")
                    .map(i => {
                        logger(`Detected more specific ${i.prefix}`);

                        return {
                            asn: i.origin_asn,
                            description: i.asn_name,
                            prefix: i.prefix
                        };
                    })
            )
            .catch(() => {
                logger(`RIPEstat related-prefixes query failed: cannot retrieve information for ${prefix}`);

                return [];
            });
    };

    const generateRule = async (
        prefix: string,
        asn: string | null,
        ignoreMorespecifics: boolean,
        description: string | null,
        ignore?: boolean
    ) => {
        const asns = await getMultipleOrigins(prefix);
        let origins = asn ? [Number.parseInt(asn, 10)] : [];

        if (asns.length > 0) {
            origins = asns.map(i => Number.parseInt(String(i), 10));
        } else {
            logger(
                "RIPEstat is having issues in returning the origin ASes of some prefixes. The prefix.yml configuration may be incomplete."
            );
        }

        if (origins.length > 0) {
            generateList[prefix] = generateList[prefix] || {
                description: description || "No description provided",
                asn: origins,
                ignoreMorespecifics,
                ignore,
                group
            };
        }
    };

    const isRecentlyAnnounced = ({timelines}: AnnouncedPrefix) => {
        const latest = Math.max(...timelines.map(({endtime}) => (endtime ? Date.parse(endtime) : Date.now())));

        return latest + (historical ? historicalValidityPeriodMs : validityPeriodMs) > Date.now();
    };

    const getAnnouncedPrefixes = async (asn: string): Promise<string[]> => {
        logger(`Getting announced prefixes of AS${asn}`);

        const data = await queryRipeStat<{prefixes?: AnnouncedPrefix[]}>("announced-prefixes", {
            client: clientId,
            resource: asn
        });
        const recent = (data?.prefixes || []).filter(isRecentlyAnnounced).map(i => i.prefix);

        if (recent.length === 0) {
            logger(
                `WARNING: no announced prefixes were detected for AS${asn}. If you are sure the AS provided is announcing at least one prefix, this could be an issue with the data source (RIPEstat). Try to run the generate command with the option -H.`
            );
        }

        const announced = recent.filter(prefix => !exclude.some(excluded => ipUtils.isEqualPrefix(excluded, prefix)));
        await batchPromises(40, announced, prefix => generateRule(prefix, asn, false, null, false));

        return announced;
    };

    const addBaseRules = async (): Promise<string[]> => {
        if (prefixes) {
            await batchPromises(40, prefixes, prefix => generateRule(prefix, null, false, null, false));
            return prefixes;
        }

        const announced = await batchPromises(1, asnList || [], asn =>
            getAnnouncedPrefixes(asn).catch((error): string[] => {
                logger(`It was not possible to retrieve the announced prefixes of ${asn}. ${error}`);
                return [];
            })
        );
        const basePrefixes = announced.flat();
        logger(`Total prefixes detected: ${basePrefixes.length}`);

        return basePrefixes;
    };

    const addMoreSpecifics = async (prefix: string) => {
        try {
            const items = await getAnnouncedMoreSpecifics(prefix);
            await batchPromises(1, items, item =>
                generateRule(item.prefix, item.asn, true, item.description, excludeDelegated)
            );
        } catch (error) {
            logger(`Cannot download more specific prefixes of ${prefix} ${error}`);
        }
    };

    const loadRoas = async () => {
        try {
            const [connector = ""] = await rpki.getAvailableConnectors();
            rpki.setConnector(connector);
        } catch {
            await rpki.preCache();
        }
    };

    const validateRule = async (prefix: string, rule: PrefixRule) => {
        const [asn] = rule.asn as [number]; // There is always at least one origin, see generateRule

        try {
            const isValid = await rpki.validate(prefix, asn, false);

            if (enriched) {
                rule.valid = isValid;
            }

            if (isValid === false) {
                delete generateList[prefix];
                logger(`RPKI invalid: ${prefix} ${asn}`);
            } else if (isValid !== true) {
                rule.description += noRoaDescription;
                someNotValidatedPrefixes = true;
            }
        } catch {
            logger(`RPKI validation query failed: cannot retrieve information for ${prefix}`);
        }
    };

    const getMonitoredAsRules = async (): Promise<Record<string, ASRule>> => {
        const asnNeighbors = await batchPromises(1, asnList || [], getNeighbors);
        const rules: Record<string, ASRule> = {};

        for (const asn of monitoredASes === true ? asnList || [] : monitoredASes || []) {
            logger(`Generating generic monitoring rule for AS${asn}`);
            const neighbors = asnNeighbors.find(i => i?.asn === asn);
            rules[asn] = {
                group,
                upstreams: (upstreams && neighbors?.upstreams) || null,
                downstreams: (downstreams && neighbors?.downstreams) || null
            };
        }

        return rules;
    };

    const generate = async (): Promise<PrefixList> => {
        const basePrefixes = await addBaseRules();
        await batchPromises(1, basePrefixes, addMoreSpecifics);

        await loadRoas();
        // There are only prefixes, the options are added later
        const rules = Object.entries(generateList as Record<string, PrefixRule>);
        await Promise.all(rules.map(([prefix, rule]) => validateRule(prefix, rule)));

        // Without an AS, there is no options.monitorASns
        const monitorOptions = asnList && asnList.length > 0 ? {monitorASns: await getMonitoredAsRules()} : {};

        if (someNotValidatedPrefixes) {
            logger(
                "WARNING: the generated configuration is a snapshot of what is currently announced. Some of the prefixes don't have ROA objects associated. Please, verify the config file by hand!"
            );
        }

        generateList.options = {
            ...monitorOptions,
            generate: {
                exclude,
                excludeDelegated,
                monitoredASes,
                historical,
                group,
                ...(asnList && {asnList}),
                ...(prefixes && {prefixes})
            }
        };

        if (!append) {
            return generateList;
        }

        if (!getCurrentPrefixesList) {
            throw new Error("The current prefix list is required to append the new prefixes to it");
        }

        return merge(await getCurrentPrefixesList(), generateList, {
            arrayMerge: (destinationArray, sourceArray) => [...new Set([...destinationArray, ...sourceArray])]
        });
    };

    return generate();
};
