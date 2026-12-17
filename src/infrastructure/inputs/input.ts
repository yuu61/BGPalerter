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

import generatePrefixes from "../prefixListGenerator/generatePrefixesList";
import {isContainedIn} from "../../domain/monitoring/monitoredResources";
import {isRuleApplicable} from "../../domain/monitoring/matching";
import {isIncomplete, mergePrefixLists} from "../../domain/monitoring/prefixList";
import LongestPrefixMatch from "longest-prefix-match";
import type {Env, LoadedConfig} from "../../application/environment";
import type {PrefixList} from "../../domain/monitoring/prefixList";
import type {Logger} from "../../application/ports/logger";
import type {PrefixListWizard} from "../../application/ports/prefixListWizard";
import type {MonitoredAS, MonitoredPrefix} from "../../domain/monitoring/monitoredResources";
import type Storage from "../../application/ports/storage";

export default class Input {
    declare prefixes: MonitoredPrefix[];
    declare asns: MonitoredAS[];
    declare config: LoadedConfig;
    declare storage: Storage;
    declare logger: Logger;
    declare prefixListWizard: PrefixListWizard;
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
        this.prefixListWizard = env.prefixListWizard;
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

    _isAlreadyContained = (prefix: string, lessSpecifics: MonitoredPrefix[]) => isContainedIn(prefix, lessSpecifics);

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

    _filterIgnoreMorespecifics = (i: MonitoredPrefix, prefix: string, includeIgnoredMorespecifics: boolean) =>
        isRuleApplicable(i, prefix, includeIgnoredMorespecifics);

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
        this.prefixListWizard
            .getParameters()
            .then(parameters =>
                generatePrefixes({
                    ...parameters,
                    getCurrentPrefixesList: () => this.retrieve()
                })
            )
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

    _mergePrefixLists = (oldPrefixList: PrefixList, newPrefixList: PrefixList) => {
        const newPrefixesNotMergeable = mergePrefixLists(oldPrefixList, newPrefixList);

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

        if (isIncomplete(oldPrefixList, newPrefixList, this.prefixListDiffFailThreshold)) {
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
