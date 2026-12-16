/*
 * 	BSD 3-Clause License
 *
 * Copyright (c) 2019, NTT Ltd.
 * All rights reserved.
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted provided that the following conditions are met:
 *
 *  Redistributions of source code must retain the above copyright notice, this
 *   list of conditions and the following disclaimer.
 *
 *  Redistributions in binary form must reproduce the above copyright notice,
 *   this list of conditions and the following disclaimer in the documentation
 *   and/or other materials provided with the distribution.
 *
 *  Neither the name of the copyright holder nor the names of its
 *   contributors may be used to endorse or promote products derived from
 *   this software without specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
 * AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
 * IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
 * DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
 * FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
 * DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
 * SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
 * CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
 * OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
 * OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */

import ipUtils from "ip-sub";
import inquirer from "inquirer";
import generatePrefixes from "../generatePrefixesList";
import LongestPrefixMatch from "longest-prefix-match";
import type {
    Env,
    GeneratePrefixesParameters,
    LoadedConfig,
    Logger,
    MonitoredAS,
    MonitoredPrefix,
    PrefixList,
    PrefixRule
} from "../types";
import type Storage from "../utils/storage";

export default class Input {
    declare prefixes: MonitoredPrefix[];
    declare asns: MonitoredAS[];
    declare config: LoadedConfig;
    declare storage: Storage;
    declare logger: Logger;
    declare callbacks: (() => void)[];
    declare prefixListDiffFailThreshold: number;
    declare index: LongestPrefixMatch<MonitoredPrefix>;
    declare regeneratePrefixListTimer?: NodeJS.Timeout;

    constructor(env: Env) {
        this.prefixes = [];
        this.asns = [];
        this.config = env.config;
        this.storage = env.storage;
        this.logger = env.logger;
        this.callbacks = [];
        this.prefixListDiffFailThreshold = 50;
        this.index = new LongestPrefixMatch();

        // This is to load the prefixes after the application is booted
        setTimeout(() => {
            this.loadPrefixes()
                .then(() => this._change())
                .catch(error => {
                    this.logger.log({
                        level: "error",
                        message: error
                    });
                    console.log(error);
                    process.exit(1);
                });
        }, 200);
    }

    _isAlreadyContained = (prefix: string, lessSpecifics: MonitoredPrefix[]) => {
        let p1af: 4 | 6;
        let p1b: string;

        try {
            p1af = ipUtils.getAddressFamily(prefix);
            p1b = ipUtils.applyNetmask(prefix, p1af);
        } catch (error) {
            throw new Error(`${(error as Error).message}: ${prefix}`, {cause: error});
        }

        for (const p2 of lessSpecifics) {
            try {
                const p2af = ipUtils.getAddressFamily(p2.prefix);
                if (p1af === p2af && ipUtils.isSubnetBinary(ipUtils.applyNetmask(p2.prefix, p2af), p1b)) {
                    return true;
                }
            } catch (error) {
                throw new Error(`${(error as Error).message}: ${p2}`, {cause: error});
            }
        }

        return false;
    };

    onChange = (callback: () => void) => {
        this.callbacks.push(callback);
    };

    _change = () => {
        for (const item of this.asns) {
            item.group = [item.group].flat();
        }

        this.index = new LongestPrefixMatch();

        for (const item of this.prefixes) {
            item.group = [item.group].flat();
            this.index.addPrefix(item.prefix, {...item});
        }

        for (const call of this.callbacks) {
            call();
        }
    };

    getMonitoredLessSpecifics = (): MonitoredPrefix[] => {
        const lessSpecifics: MonitoredPrefix[] = [];

        try {
            // From the least specific one
            for (const item of this.prefixes.toReversed()) {
                if (!this._isAlreadyContained(item.prefix, lessSpecifics)) {
                    lessSpecifics.push(item);
                }
            }
        } catch (error) {
            this.logger.log({
                level: "error",
                message: (error as Error).message
            });
        }

        return lessSpecifics;
    };

    getMonitoredMoreSpecifics = (): MonitoredPrefix[] => {
        throw new Error("The method getMonitoredMoreSpecifics MUST be implemented");
    };

    getMonitoredPrefixes = (): MonitoredPrefix[] => {
        throw new Error("The method getMonitoredPrefixes MUST be implemented");
    };

    _filterIgnoreMorespecifics = (i: MonitoredPrefix, prefix: string, includeIgnoredMorespecifics: boolean) => {
        return includeIgnoredMorespecifics || !i.ignoreMorespecifics || ipUtils._isEqualPrefix(i.prefix, prefix); // last piece says "or it is not a more specific"
    };

    getMoreSpecificMatches = (prefix: string, includeIgnoredMorespecifics = false): MonitoredPrefix[] =>
        this.index
            .getMatch(prefix, false)
            .filter(i => this._filterIgnoreMorespecifics(i, prefix, includeIgnoredMorespecifics))
            .map(i => ({...i}));

    getMonitoredASns = (): MonitoredAS[] => {
        throw new Error("The method getMonitoredASns MUST be implemented");
    };

    loadPrefixes = (): Promise<unknown> => {
        throw new Error("The method loadPrefixes MUST be implemented");
    };

    save = (_data: PrefixList): Promise<void> => {
        throw new Error("The method save MUST be implemented");
    };

    retrieve = (): Promise<PrefixList> => {
        throw new Error("The method retrieve MUST be implemented");
    };

    generate = () =>
        inquirer
            .prompt([
                {
                    type: "confirm",
                    name: "continue",
                    message: "The file prefixes.yml cannot be loaded. Do you want to auto-configure BGPalerter?",
                    default: true
                }
            ])
            .then(answer => {
                if (!answer.continue) {
                    throw new Error("Nothing to monitor.");
                }

                return inquirer.prompt([
                    {
                        type: "input",
                        name: "asns",
                        message: "Which Autonomous System(s) you want to monitor? (comma-separated, e.g., 2914,3333)",
                        default: "",
                        validate: value => {
                            const asns = value.split(",").filter(i => i !== "" && !Number.isNaN(Number(i)));
                            return asns.length > 0;
                        }
                    },

                    {
                        type: "confirm",
                        name: "m",
                        message: "Do you want to be notified when your AS is announcing a new prefix?",
                        default: true
                    },

                    {
                        type: "confirm",
                        name: "upstreams",
                        message: "Do you want to be notified when a new upstream AS appears in a BGP path?",
                        default: true
                    },
                    {
                        type: "confirm",
                        name: "downstreams",
                        message: "Do you want to be notified when a new downstream AS appears in a BGP path?",
                        default: true
                    }
                ]);
            })
            .then(nextAnswers => {
                const asns = nextAnswers.asns.split(",");

                const inputParameters: GeneratePrefixesParameters = {
                    asnList: asns,
                    exclude: [],
                    excludeDelegated: true,
                    prefixes: null,
                    monitoredASes: nextAnswers.m ? asns : [],
                    debug: false,
                    historical: false,
                    group: null,
                    append: false,
                    logger: null,
                    upstreams: Boolean(nextAnswers.upstreams),
                    downstreams: Boolean(nextAnswers.downstreams),
                    getCurrentPrefixesList: () => this.retrieve()
                };

                return generatePrefixes(inputParameters);
            })
            .then(result => this.save(result))
            .then(() => {
                console.log("Done!");
            })
            .catch(error => {
                console.log(error);
                this.logger.log({
                    level: "error",
                    message: error
                });
                process.exit(1);
            });

    // Update newPrefixList with the rules already in use, and remove the new prefixes that cannot be trusted
    _mergePrefixLists = (oldPrefixList: PrefixList, newPrefixList: PrefixList) => {
        const {options: _options, ...oldRules} = oldPrefixList;
        const asns: unknown[] = [
            ...Object.values(oldRules as Record<string, PrefixRule>).map(i => i.asn),
            ...Object.keys(oldPrefixList.options?.monitorASns || {})
        ];
        const newPrefixesNotMergeable: string[] = [];

        for (const [prefix, newRule] of Object.entries(newPrefixList as Record<string, PrefixRule>)) {
            const oldRule = oldPrefixList[prefix];

            if (ipUtils.isValidPrefix(prefix)) {
                if (oldRule) {
                    // Apply old description to the prefix
                    newPrefixList[prefix] = oldRule;
                } else if (!(newRule.valid || [newRule.asn].flat().some(asn => asns.includes(asn)))) {
                    // The prefix didn't exist, it is not RPKI valid, and it is not announced by a monitored ASn
                    newPrefixesNotMergeable.push(prefix);
                    delete newPrefixList[prefix];
                }
            }
        }

        if (newPrefixesNotMergeable.length > 0) {
            this.logger.log({
                level: "info",
                message: `The rules about ${newPrefixesNotMergeable.join(", ")} cannot be automatically added to the prefix list since their origin cannot be validated. They are not RPKI valid and they are not announced by a monitored AS. Add the prefixes manually if you want to start monitoring them.`
            });
        }
    };

    _regenerate = async (oldPrefixList: PrefixList): Promise<PrefixList> => {
        const inputParameters = oldPrefixList.options?.generate;

        if (!inputParameters) {
            throw new Error("The prefix list cannot be refreshed because it was not generated automatically.");
        }

        const newPrefixList = await generatePrefixes({
            ...inputParameters,
            logger: (_message: unknown) => {
                // Nothing, ignore logs in this case (too many otherwise)
            }
        });

        newPrefixList.options = {...newPrefixList.options, monitorASns: oldPrefixList.options?.monitorASns};

        if (
            Object.keys(newPrefixList).length <=
            (Object.keys(oldPrefixList).length / 100) * this.prefixListDiffFailThreshold
        ) {
            throw new Error("Prefix list generation failed.");
        }

        this._mergePrefixLists(oldPrefixList, newPrefixList);

        return newPrefixList;
    };

    _reGeneratePrefixList = async () => {
        this.logger.log({
            level: "info",
            message: "Updating prefix list"
        });

        this.setReGeneratePrefixList();

        try {
            const oldPrefixList = await this.retrieve();
            await this.save(await this._regenerate(oldPrefixList));
            this.logger.log({
                level: "info",
                message: "Prefix list updated."
            });
        } catch (error) {
            this.logger.log({
                level: "error",
                message: error
            });
        }
    };

    setReGeneratePrefixList = () => {
        const days = this.config.generatePrefixListEveryDays ?? 0;
        if (days >= 1) {
            const refreshTimer = Math.ceil(days) * 24 * 3600 * 1000;
            if (this.regeneratePrefixListTimer) {
                clearTimeout(this.regeneratePrefixListTimer);
            }
            this.regeneratePrefixListTimer = setTimeout(this._reGeneratePrefixList, refreshTimer);
        }
    };
}
