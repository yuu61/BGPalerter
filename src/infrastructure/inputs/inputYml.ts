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
import {loadYaml} from "../config/yaml";
import fs from "node:fs";
import Input from "./input";
import ipUtils from "ip-sub";
import {toMonitoredAS, toMonitoredPrefix, toPrefixList} from "../../domain/monitoring/prefixList";
import {getPathErrors, getPrefixListError} from "../../domain/monitoring/prefixListValidation";
import type {MonitoredAS, MonitoredPrefix} from "../../domain/monitoring/monitoredResources";
import type {PrefixList, PrefixListOptions, PrefixRule} from "../../domain/monitoring/prefixList";
import type {Env} from "../../application/environment";

const addUnique = <T>(items: Map<string, T>, key: string, value: T, error: string) => {
    if (items.has(key)) {
        throw new Error(error);
    }
    items.set(key, value);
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

    _loadPrefixes = () =>
        new Promise(resolve => {
            const prefixes = new Map<string, MonitoredPrefix>();
            const asns = new Map<string, MonitoredAS>();

            for (const prefixesFile of this.config.monitoredPrefixesFiles || []) {
                const {options, ...rules} = this._readPrefixFile(prefixesFile) || {};

                Object.assign(this.options, options);

                for (const [asn, rule] of Object.entries(options?.monitorASns || {})) {
                    addUnique(asns, asn, toMonitoredAS(asn, rule), `Duplicate entry for monitored AS ${asn}`);
                }

                for (const [prefix, rule] of Object.entries(rules as Record<string, PrefixRule>)) {
                    addUnique(prefixes, prefix, toMonitoredPrefix(prefix, rule), `Duplicate entry for ${prefix}`);
                }
            }

            this.asns = [...asns.values()];
            this.prefixes = [...prefixes.values()].sort((a, b) => ipUtils.sortByPrefixLength(b.prefix, a.prefix));

            resolve(true);
        });

    validate = (fileContent: PrefixList): boolean => {
        const error = getPrefixListError(fileContent, this.config.environment);

        if (error !== undefined) {
            throw new Error(error);
        }

        for (const message of getPathErrors(fileContent)) {
            this.logger.log({
                level: "error",
                message
            });
        }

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
            resolve(toPrefixList(this.prefixes, this.asns, this.options));
        });
}
