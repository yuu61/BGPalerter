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

import Connector from "./connector";
import batchPromises from "batch-promises";
import brembo from "brembo";
import moment from "moment";
import {AS, Path} from "../../domain/bgp/asPath";
import type {ConnectorParams} from "./connector";
import type {Input} from "../../application/ports/input";
import type Storage from "../../application/ports/storage";
import type {Announcement, BgpMessage} from "../../domain/bgp/messages";
import type {Env} from "../../application/environment";

// An entry of the initial state returned by the RIPEstat bgplay API
interface DumpEntry {
    target_prefix: string;
    source_id: string;
    path?: number[];
    community: Announcement["communities"];
}

export interface ConnectorRISDumpParams extends ConnectorParams {
    withdrawNotVisible?: boolean;
}

export default class ConnectorRISDump extends Connector {
    declare params: ConnectorRISDumpParams;
    declare withdrawNotVisible: boolean;
    declare storage: Storage;
    declare lastRun: moment.Moment | null;
    declare _timeoutFileChange?: NodeJS.Timeout;

    constructor(name: string, params: ConnectorRISDumpParams, env: Env) {
        super(name, params, env);
        this.withdrawNotVisible = this.params.withdrawNotVisible || false;
        this.storage = env.storage;
        this.lastRun = null;

        if (this.storage) {
            this.storage
                .get<string>(`run-${this.name}`)
                .then(date => {
                    if (date && !Number.isNaN(Number(date))) {
                        this.lastRun = moment.unix(Number.parseInt(date, 10)).utc();
                    }
                })
                .catch(error => {
                    this.logger.log({
                        level: "error",
                        message: error
                    });
                });
        }
    }

    static override transform = (message: BgpMessage) => [message];

    _shouldDownloadDump = () => !this.lastRun || moment().diff(this.lastRun, "hours") > 2;

    override connect = () => Promise.resolve(true);

    _publishDump = (dump: DumpEntry[], timestamp: number) => {
        const sent: Record<string, boolean> = {};

        for (const entry of dump) {
            const path = new Path((entry.path || []).map(i => new AS(i)));
            const [, peer] = entry.source_id.split("-"); // The format is <rrc>-<peer>
            sent[entry.target_prefix] = true;
            this._message({
                type: "announcement",
                prefix: entry.target_prefix,
                peer: peer as string,
                path,
                originAS: path.getLast() as AS, // Assuming that RIPEstat never returns empty paths
                nextHop: null,
                aggregator: null,
                timestamp,
                communities: entry.community
            } satisfies Announcement);
        }

        // This feature is not reachable for now
        if (this.withdrawNotVisible) {
            for (const entry of dump) {
                if (!sent[entry.target_prefix]) {
                    this._message({
                        type: "withdrawal",
                        prefix: entry.target_prefix,
                        peer: null,
                        timestamp
                    });
                }
            }
        }
    };

    _loadResource = (resource: string | AS) => {
        const stop = moment().subtract(2, "hours").utc();
        const url = brembo.build("https://stat.ripe.net/data/bgplay/data.json", {
            params: {
                resource,
                rrcs: "0,11,13,14,15,16",
                unix_timestamps: "TRUE",
                starttime: moment(stop).subtract(2, "minutes").unix(),
                stoptime: stop.unix()
            }
        });

        return this.axios<{data?: {initial_state?: DumpEntry[]}}>({
            responseType: "json",
            url
        })
            .then(data => {
                const dump = data?.data?.data?.initial_state;
                if (dump) {
                    this._publishDump(dump, stop.valueOf());
                }
            })
            .catch(error => {
                this.logger.log({
                    level: "error",
                    message: `Cannot download historic RIS data ${error}`
                });
            });
    };

    _subscribe = (input: Input) => {
        if (!this._shouldDownloadDump()) {
            return;
        }

        const asns = input.getMonitoredASns().map(i => i.asn);
        const prefixes = input
            .getMonitoredPrefixes()
            .filter(i => !asns.includes(i.asn))
            .map(i => i.prefix);
        const dumps = [...asns, ...prefixes];

        if (dumps.length === 0) {
            return;
        }

        this.storage.set(`run-${this.name}`, moment.utc().unix()).catch(error => {
            this.logger.log({
                level: "error",
                message: error
            });
        });

        return batchPromises(1, dumps, this._loadResource);
    };

    override subscribe = (input: Input) => {
        this._subscribe(input);

        input.onChange(() => {
            if (this._timeoutFileChange) {
                clearTimeout(this._timeoutFileChange);
            }
            this._timeoutFileChange = setTimeout(() => {
                this._subscribe(input);
            }, 2000);
        });

        return Promise.resolve();
    };
}
