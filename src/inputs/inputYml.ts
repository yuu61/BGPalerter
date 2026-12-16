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

import yaml from "js-yaml";
import {loadYaml} from "../utils/yaml";
import fs from "node:fs";
import Input from "./input";
import ipUtils from "ip-sub";
import {AS} from "../model";
import {compileRegex, isDefined, toPathRules} from "../utils/helpers";
import type {
    ASRule,
    Env,
    MonitoredAS,
    MonitoredPrefix,
    PathRule,
    PrefixList,
    PrefixListOptions,
    PrefixRule
} from "../types";

// The neighbors can be a list or a single AS. If the list is empty, any neighbor triggers an alert
const toNeighbors = (asns: ASRule["upstreams"]): AS | null => {
    const list = asns === "" ? [] : [asns ?? []].flat();

    return list.length > 0 ? new AS(list) : null;
};

const areValidNeighbors = (asns: ASRule["upstreams"]) => {
    try {
        toNeighbors(asns);

        return true;
    } catch {
        return false;
    }
};

const addUnique = <T>(items: Map<string, T>, key: string, value: T, error: string) => {
    if (items.has(key)) {
        throw new Error(error);
    }
    items.set(key, value);
};

const isValidLength = (length: unknown) => !length || (typeof length === "number" && length > 1);

const isValidRegex = (pattern?: string) => {
    try {
        return !pattern || Boolean(compileRegex(pattern));
    } catch {
        return false;
    }
};

export default class InputYml extends Input {
    declare options: PrefixListOptions;
    declare defaultPrefixFile?: string;
    declare _watchedPrefixFiles: string[];
    declare _watchPrefixFileTimer?: NodeJS.Timeout;

    constructor(env: Env) {
        super(env);
        this.prefixes = [];
        this.asns = [];
        this.options = {};
        this._watchedPrefixFiles = [];

        if (!this.config.monitoredPrefixesFiles || this.config.monitoredPrefixesFiles.length === 0) {
            throw new Error("The monitoredPrefixesFiles key is missing in the config file");
        }
        if (this.config.monitoredPrefixesFiles.length === 1) {
            this.setReGeneratePrefixList();
        }
    }

    override loadPrefixes = (): Promise<unknown> => {
        const [firstFile = ""] = this.config.monitoredPrefixesFiles || []; // Never empty, see the constructor
        this.defaultPrefixFile = this.config.volume + firstFile;
        if (!fs.existsSync(this.defaultPrefixFile)) {
            return this.generate().then(() => this._loadPrefixes());
        }

        return this._loadPrefixes();
    };

    // Used for all the files, since they are always loaded together
    _prefixFileWatcher = () => {
        if (this._watchPrefixFileTimer) {
            clearTimeout(this._watchPrefixFileTimer);
        }
        this._watchPrefixFileTimer = setTimeout(() => {
            this._loadPrefixes() // In case of error, the previous rules are still used
                .then(() => this._change())
                .catch(error => {
                    this.logger.log({
                        level: "error",
                        message: error
                    });
                });
        }, globalThis.EXTERNAL_DELAY_TEST || 5000);
    };

    _watchPrefixFile = (file: string) => {
        if (!this._watchedPrefixFiles.includes(file)) {
            this._watchedPrefixFiles.push(file);

            fs.watchFile(file, {interval: globalThis.EXTERNAL_DELAY_TEST || 5007}, this._prefixFileWatcher); // 5007 is the default of Node.js
        }
    };

    stopWatching = () => {
        for (const file of this._watchedPrefixFiles) {
            fs.unwatchFile(file, this._prefixFileWatcher);
        }
        this._watchedPrefixFiles = [];
    };

    // Return null if the file doesn't exist
    _readPrefixFile = (prefixesFile: string): PrefixList | null => {
        const file = this.config.volume + prefixesFile;

        if (!fs.existsSync(file)) {
            return null;
        }

        const fileContent = fs.readFileSync(file, "utf8");
        let prefixList: PrefixList;

        try {
            prefixList = loadYaml<PrefixList>(fileContent) || {};
            this._watchPrefixFile(file);
        } catch (error) {
            throw new Error(`The file ${prefixesFile} is not valid yml: ${(error as Error).message.split(":")[0]}`, {
                cause: error
            });
        }

        if (Object.keys(prefixList).length === 0) {
            throw new Error(
                `No prefixes to monitor in ${prefixesFile}. Please read https://github.com/nttgin/BGPalerter/blob/main/docs/prefixes.md`
            );
        }

        this.validate(prefixList);

        return prefixList;
    };

    // An undefined list of neighbors means that they are not monitored
    _toMonitoredAs = (asn: string, {group = "default", upstreams, downstreams, ...rule}: ASRule): MonitoredAS => ({
        asn: new AS(asn),
        group: [group].flat(),
        ...rule,
        ...(upstreams !== undefined && {upstreams: toNeighbors(upstreams)}),
        ...(downstreams !== undefined && {downstreams: toNeighbors(downstreams)})
    });

    _toMonitoredPrefix = (
        prefix: string,
        {group = "default", ignore = false, excludeMonitors = [], includeMonitors = [], ...rule}: PrefixRule
    ): MonitoredPrefix => ({
        prefix,
        group: [group].flat(),
        ignore,
        excludeMonitors,
        includeMonitors,
        ...rule,
        asn: new AS(rule.asn)
    });

    _loadPrefixes = () =>
        new Promise(resolve => {
            const prefixes = new Map<string, MonitoredPrefix>();
            const asns = new Map<string, MonitoredAS>();

            for (const prefixesFile of this.config.monitoredPrefixesFiles || []) {
                const {options, ...rules} = this._readPrefixFile(prefixesFile) || {};

                Object.assign(this.options, options);

                for (const [asn, rule] of Object.entries(options?.monitorASns || {})) {
                    addUnique(asns, asn, this._toMonitoredAs(asn, rule), `Duplicate entry for monitored AS ${asn}`);
                }

                for (const [prefix, rule] of Object.entries(rules as Record<string, PrefixRule>)) {
                    addUnique(prefixes, prefix, this._toMonitoredPrefix(prefix, rule), `Duplicate entry for ${prefix}`);
                }
            }

            this.asns = [...asns.values()];
            this.prefixes = [...prefixes.values()].sort((a, b) => ipUtils.sortByPrefixLength(b.prefix, a.prefix));

            resolve(true);
        });

    _getAsErrors = ([asn, {upstreams, downstreams}]: [string, ASRule]): string[] => {
        const errors: string[] = [];

        if (!new AS(asn).isValid()) {
            errors.push("Not a valid AS number in monitorASns");
        }
        if (!areValidNeighbors(upstreams)) {
            errors.push(`One of the upstream ASes provided for AS${asn} is not valid`);
        }
        if (!areValidNeighbors(downstreams)) {
            errors.push(`One of the downstream ASes provided for AS${asn} is not valid`);
        }

        return errors;
    };

    _getOriginError = (prefix: string, item: PrefixRule): string | null => {
        const isAsn = ["string", "number"].includes(typeof item.asn) || Array.isArray(item.asn);

        return isAsn && new AS(item.asn).isValid() ? null : `Not a valid AS number for: ${prefix}`;
    };

    _getMonitorsError = (prefix: string, {includeMonitors, excludeMonitors}: PrefixRule): string | null => {
        if (includeMonitors !== undefined && excludeMonitors !== undefined) {
            return `You can define only one of includeMonitor or excludeMonitor for: ${prefix}`;
        }

        if (excludeMonitors !== undefined && !Array.isArray(excludeMonitors)) {
            return `Not a valid excludeMonitor value for: ${prefix}`;
        }

        if (includeMonitors !== undefined && !Array.isArray(includeMonitors)) {
            return `Not a valid includeMonitor value for: ${prefix}`;
        }

        return null;
    };

    _getPrefixError = ([prefix, item]: [string, PrefixRule]): string | null => {
        if (!(prefix && ipUtils.isValidPrefix(prefix))) {
            return `Not a valid prefix: ${prefix}`;
        }

        if (this.config.environment === "research") {
            item.asn = item.asn || 0;
        }

        const originError = this._getOriginError(prefix, item);
        if (originError) {
            return originError;
        }

        if (!["string", "number"].includes(typeof item.description)) {
            return `Not a valid description for: ${prefix}`;
        }

        if (typeof item.ignoreMorespecifics !== "boolean") {
            return `Not a valid ignoreMorespecifics value for: ${prefix}`;
        }

        if (item.ignore !== undefined && typeof item.ignore !== "boolean") {
            return `Not a valid ignore value for: ${prefix}`;
        }

        if (toPathRules(item.path).some(rule => !rule || typeof rule !== "object" || Array.isArray(rule))) {
            return `Not a valid path value for: ${prefix}`;
        }

        return this._getMonitorsError(prefix, item);
    };

    _getPathRuleError = (rule: PathRule): string | null => {
        if (!rule.matchDescription) {
            return "No matchDescription set";
        }

        for (const pattern of [rule.match, rule.notMatch]) {
            if (!isValidRegex(pattern)) {
                return `Not valid Path regex ${pattern}`;
            }
        }

        if (!isValidLength(rule.maxLength)) {
            return "Not valid maxLength";
        }

        return isValidLength(rule.minLength) ? null : "Not valid minLength";
    };

    // The wrong parameters of the path rules are only reported: the rest of the configuration is loaded anyway
    _logPathErrors = ([prefix, {path}]: [string, PrefixRule]) => {
        for (const error of toPathRules(path).map(this._getPathRuleError)) {
            if (error) {
                this.logger.log({
                    level: "error",
                    message: `${error} in the path rules of: ${prefix}`
                });
            }
        }
    };

    validate = (fileContent: PrefixList): boolean => {
        const {options, ...rules} = fileContent;
        const prefixRules = Object.entries(rules as Record<string, PrefixRule>);

        const optionsErrors = Object.entries(options?.monitorASns || {}).flatMap(this._getAsErrors);
        const prefixesErrors = prefixRules.map(this._getPrefixError);
        const [error] = [...prefixesErrors, ...optionsErrors].filter(isDefined);

        if (error !== undefined) {
            throw new Error(error);
        }

        prefixRules.forEach(this._logPathErrors);

        return true;
    };

    override getMonitoredMoreSpecifics = () => this.prefixes.filter(p => !p.ignoreMorespecifics);

    override getMonitoredPrefixes = () => this.prefixes;

    override getMonitoredASns = () => this.asns;

    override save = (content: PrefixList): Promise<void> =>
        new Promise((resolve, reject) => {
            if (this.defaultPrefixFile && Object.keys(content).length > 0) {
                fs.writeFileSync(this.defaultPrefixFile, yaml.dump(content)); // In case of error, the promise is rejected
                resolve();
            } else {
                reject(new Error("Empty or not valid prefix list"));
            }
        });

    override retrieve = (): Promise<PrefixList> =>
        new Promise(resolve => {
            const prefixes: Record<string, unknown> = {};
            const monitorASns: NonNullable<PrefixListOptions["monitorASns"]> = {};

            for (const {prefix, ...rule} of this.prefixes) {
                const entries = Object.entries({...rule, asn: rule.asn.getValue()}).filter(
                    ([key, value]) =>
                        !(
                            ["includeMonitors", "excludeMonitors"].includes(key) &&
                            Array.isArray(value) &&
                            value.length === 0
                        )
                );
                prefixes[prefix] = JSON.parse(JSON.stringify(Object.fromEntries(entries))); // Don't share the objects
            }

            for (const asnRule of this.asns) {
                monitorASns[asnRule.asn.getValue() as number] = {
                    group: [asnRule.group].flat(),
                    upstreams: asnRule.upstreams ? asnRule.upstreams.numbers : null,
                    downstreams: asnRule.downstreams ? asnRule.downstreams.numbers : null
                };
            }

            const options = {...this.options, monitorASns};

            resolve({...prefixes, options} as PrefixList);
        });
}
