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

import WebSocket from "../http/WebSocket";
import Connector from "./connector";
import {AS, Path} from "../../domain/bgp/asPath";
import brembo from "brembo";
import ipUtils from "ip-sub";
import batchPromises from "batch-promises";
import type {ConnectorParams} from "./connector";
import type {Input} from "../../application/ports/input";
import type {WebSocketOptions} from "../http/WebSocket";
import type {BgpMessage} from "../../domain/bgp/messages";
import type {Env} from "../../application/environment";

interface RisAnnouncement {
    next_hop: string;
    prefixes: string[];
}

const beacons = {
    v4: [
        "84.205.64.0/24",
        "84.205.65.0/24",
        "84.205.67.0/24",
        "84.205.68.0/24",
        "84.205.69.0/24",
        "84.205.70.0/24",
        "84.205.71.0/24",
        "84.205.74.0/24",
        "84.205.75.0/24",
        "84.205.76.0/24",
        "84.205.77.0/24",
        "84.205.78.0/24",
        "84.205.79.0/24",
        "84.205.73.0/24",
        "84.205.82.0/24",
        "93.175.149.0/24",
        "93.175.151.0/24",
        "93.175.153.0/24"
    ],
    v6: [
        "2001:7FB:FE00::/48",
        "2001:7FB:FE01::/48",
        "2001:7FB:FE03::/48",
        "2001:7FB:FE04::/48",
        "2001:7FB:FE05::/48",
        "2001:7FB:FE06::/48",
        "2001:7FB:FE07::/48",
        "2001:7FB:FE0A::/48",
        "2001:7FB:FE0B::/48",
        "2001:7FB:FE0C::/48",
        "2001:7FB:FE0D::/48",
        "2001:7FB:FE0E::/48",
        "2001:7FB:FE0F::/48",
        "2001:7FB:FE10::/48",
        "2001:7FB:FE12::/48",
        "2001:7FB:FE13::/48",
        "2001:7FB:FE14::/48",
        "2001:7FB:FE15::/48",
        "2001:7FB:FE16::/48",
        "2001:7FB:FE17::/48",
        "2001:7FB:FE18::/48"
    ]
};

const selectedBeacons = [
    ...beacons.v4.sort(() => 0.5 - Math.random()).slice(0, 3),
    ...beacons.v6.sort(() => 0.5 - Math.random()).slice(0, 3)
];

let filteredBeacons = selectedBeacons;

// For IPv6, RIS often adds the link-local address: "2001:db8::1,fe80::1"
const getNextHop = (nextHop?: string | null): string | undefined =>
    (nextHop || "").split(",").find(address => ipUtils.isValidIP(address));

const acceptPrefix = (prefix: string, possibleRIS: boolean) =>
    ipUtils.isValidPrefix(prefix) && !(possibleRIS && filteredBeacons.some(p => ipUtils.isEqualPrefix(p, prefix)));

// The path rules that can be evaluated directly by RIS: an AS number, a sequence of AS numbers, or an AS set
const optimizedPathRegexes = [/^\^*\d+\$*$/u, /^\^*[\d+,]+\d+\$*$/u, /^\^*\[[\d+,]+\d+\]\$*$/u];

export interface RisSubscription {
    moreSpecific?: boolean;
    lessSpecific?: boolean;
    type?: string;
    host?: string | null;
    prefix?: string;
    path?: string;
    socketOptions?: {
        includeRaw?: boolean;
        acknowledge?: boolean;
    };
}

export interface ConnectorRISParams extends ConnectorParams {
    url: string;
    carefulSubscription?: boolean;
    perMessageDeflate?: boolean;
    authorizationHeader?: string | null;
    disableCanary?: boolean;
    subscription: RisSubscription;
}

export interface RisUpdate {
    type?: "UPDATE" | "KEEPALIVE" | "OPEN" | "NOTIFICATION" | "RIS_PEER_STATE";
    announcements?: RisAnnouncement[];
    withdrawals?: string[];
    aggregator?: unknown;
    possibleRIS?: boolean;
    peer: string;
    peer_asn?: string;
    community?: unknown[];
    timestamp?: number;
    path?: (number | number[])[];
}

// https://ris-live.ripe.net/manual/
export type RisMessage = {type: "ris_message"; data: RisUpdate} | {type: "ris_error"; data: {message: string}};

export default class ConnectorRIS extends Connector {
    declare params: ConnectorRISParams;
    declare ws: WebSocket | null; // Created by connect()
    declare environment: string;
    declare subscription: Input | null;
    declare agent: unknown;
    declare subscribed: Record<string, boolean>;
    declare canaryBeacons: Record<string, boolean>;
    declare clientId: string;
    declare instanceId: string;
    declare risSubscriptionDelay: number;
    declare url: string;
    declare _timerCheckCanary?: NodeJS.Timeout;
    declare _timeoutFileChange?: NodeJS.Timeout;

    constructor(name: string, params: ConnectorRISParams, env: Env) {
        super(name, params, env);
        this.ws = null;
        this.environment = env.config.environment;
        this.subscription = null;
        this.agent = env.agent;
        this.subscribed = {};
        this.canaryBeacons = {};
        this.clientId = env.clientId;
        this.instanceId = env.instanceId;
        this.risSubscriptionDelay = 200;

        this.url = brembo.build(this.params.url, {
            params: {
                client_version: env.version,
                client: this.clientId,
                instance: this.instanceId
            }
        });
    }

    static _parseUpdate = (update: RisUpdate): BgpMessage[] => {
        const possibleRIS = update["possibleRIS"] || false;
        const peer = update["peer"];
        const peerAS = update["peer_asn"];
        const timestamp = Number(update["timestamp"]) * 1000;
        const path = new Path((update["path"] || []).map(i => new AS(i)));
        const originAS = path.getLast();

        const withdrawals = (update["withdrawals"] || [])
            .filter(prefix => acceptPrefix(prefix, possibleRIS))
            .map((prefix): BgpMessage => ({type: "withdrawal", prefix, peer, peerAS, timestamp}));

        if (!originAS) {
            return withdrawals;
        }

        const announcements = (update["announcements"] || []).flatMap(announcement => {
            const nextHop = getNextHop(announcement["next_hop"]);

            if (!nextHop) {
                return [];
            }

            return (announcement["prefixes"] || [])
                .filter(prefix => acceptPrefix(prefix, possibleRIS))
                .map(
                    (prefix): BgpMessage => ({
                        type: "announcement",
                        prefix,
                        peer,
                        peerAS,
                        path,
                        originAS,
                        nextHop,
                        aggregator: update["aggregator"] || null,
                        timestamp,
                        communities: update["community"] || []
                    })
                );
        });

        return [...announcements, ...withdrawals];
    };

    static override transform = (message: RisMessage | RisUpdate): BgpMessage[] | undefined => {
        if (message.type === "ris_error") {
            throw new Error(`Error from RIS: ${message.data.message}`);
        }

        if (message.type !== "ris_message") {
            return;
        }

        try {
            return ConnectorRIS._parseUpdate(message.data);
        } catch (error) {
            throw new Error(`Error during transform (${ConnectorRIS.name}): ${(error as Error).message}`, {
                cause: error
            });
        }
    };

    _shouldCanaryMonitoringStart = () => this.environment !== "research" && !this.params.disableCanary;

    _openConnect = (resolve: (connected: boolean) => void, data: {connection: string}) => {
        resolve(true);
        this._connect(`${this.name} connector connected (instance:${this.instanceId} connection:${data.connection})`);
        if (this.subscription) {
            this.subscribe(this.subscription);
        }
    };

    _messageToJsonCanary = (data: string) => {
        this._checkCanary();
        const message: {data?: Partial<RisUpdate>} = JSON.parse(data);
        const lastAS = message.data?.path?.at(-1);
        // Otherwise, don't alter the data. Number() converts also an AS set containing only this AS ([12654])
        if (message.data && Number(lastAS) === 12654) {
            message.data.possibleRIS = true;
        }
        this._message(message);
    };

    _messageToJson = (data: string) => {
        this._message(JSON.parse(data));
    };

    _appendListeners = (ws: WebSocket, resolve: (connected: boolean) => void, reject: (error?: unknown) => void) => {
        ws.on("message", this._shouldCanaryMonitoringStart() ? this._messageToJsonCanary : this._messageToJson);
        ws.on("close", (error: unknown) => {
            if (this.connected) {
                this._disconnect(
                    `RIPE RIS disconnected (error: ${error}). Read more at https://github.com/nttgin/BGPalerter/blob/main/docs/ris-disconnections.md`
                );
            } else {
                this._disconnect("It was not possible to establish a connection with RIPE RIS");
                reject();
            }
        });
        ws.on("error", (error: {message: unknown; connection: string}) => {
            this._error(`${this.name} ${error.message} (instance:${this.instanceId} connection:${error.connection})`);
        });
        ws.on("open", (data: {connection: string}) => this._openConnect(resolve, data));
    };

    override connect = () =>
        new Promise<boolean>((resolve, reject) => {
            try {
                if (this.ws) {
                    this.ws.disconnect();
                }
                const wsOptions: WebSocketOptions = {
                    perMessageDeflate: this.params.perMessageDeflate
                };

                if (this.params.authorizationHeader) {
                    wsOptions.headers = {
                        Authorization: this.params.authorizationHeader
                    };
                }

                this.ws = new WebSocket(this.url, wsOptions);
                this.ws.connect();
                this._appendListeners(this.ws, resolve, reject);
            } catch (error) {
                this._error(error);
                reject(error);
            }
        });

    override disconnect = () => {
        if (this.ws) {
            this._disconnect(`${this.name} disconnected`);
        }
    };

    _send = (data: object): Promise<void> => {
        if (!this.ws) {
            return Promise.reject(new Error("The connector is not connected"));
        }

        return this.ws.send(JSON.stringify({type: "ris_subscribe", data}));
    };

    _sendAndWait = async (data: object) => {
        await this._send(data);

        // Slow down subscriptions to avoid RIS drop/ban
        await new Promise(resolve => {
            setTimeout(resolve, this.risSubscriptionDelay);
        });
    };

    _subscribeToAll = (_input: Input) => this._send(this.params.subscription);

    _optimizedPathMatch = (regex = "") => {
        const withoutPrefix = regex.startsWith(".*") ? regex.slice(2) : regex;
        const optimized = withoutPrefix.endsWith(".*") ? withoutPrefix.slice(0, -2) : withoutPrefix;

        return optimizedPathRegexes.some(i => i.test(optimized)) ? optimized : null;
    };

    _subscribeToPrefixes = (input: Input): Promise<unknown> => {
        let monitoredPrefixes = input.getMonitoredLessSpecifics();
        const risLimitPrefixes = 10000;
        const {prefix: _prefix, ...params} = this.params.subscription;

        if (monitoredPrefixes.length > risLimitPrefixes) {
            this.logger.log({
                level: "error",
                message: "Prefix list of abnormal length, truncated to 10000 to prevent RIS overload"
            });
            monitoredPrefixes = monitoredPrefixes.slice(0, risLimitPrefixes);
        }

        if (
            monitoredPrefixes.filter(
                i =>
                    ipUtils.isEqualPrefix(i.prefix, "0:0:0:0:0:0:0:0/0") || ipUtils.isEqualPrefix(i.prefix, "0.0.0.0/0")
            ).length === 2
        ) {
            if (!this.subscribed["everything"]) {
                console.log("Monitoring everything");
                this.subscribed["everything"] = true;
            }

            filteredBeacons = []; // No beacons to filter

            return this._send(params);
        }

        return batchPromises(1, monitoredPrefixes, ({prefix}) => {
            if (!this.subscribed[prefix]) {
                console.log("Monitoring", prefix);
                this.subscribed[prefix] = true;
            }

            filteredBeacons = filteredBeacons.filter(
                beacon => !(ipUtils.isEqualPrefix(prefix, beacon) || ipUtils.isSubnet(prefix, beacon))
            );

            return this._sendAndWait({...params, prefix});
        });
    };

    _subscribeToASns = (input: Input) => {
        let monitoredASns = input.getMonitoredASns();
        const risLimitAses = 10;

        if (monitoredASns.length > risLimitAses) {
            this.logger.log({
                level: "error",
                message: "AS list of abnormal length, truncated to 10 to prevent RIS overload"
            });
            monitoredASns = monitoredASns.slice(0, risLimitAses);
        }

        return batchPromises(1, monitoredASns, ({asn}) => {
            const asnString = String(asn.getValue());

            if (!this.subscribed[asnString]) {
                console.log(`Monitoring AS${asnString}`);
                this.subscribed[asnString] = true;
            }

            return this._sendAndWait({...this.params.subscription, path: `${asnString}$`});
        });
    };

    _startCanary = async () => {
        if (!this.connected) {
            return;
        }

        try {
            await batchPromises(1, selectedBeacons, prefix => {
                this.canaryBeacons[prefix] = true;

                return this._sendAndWait({
                    moreSpecific: false,
                    lessSpecific: false,
                    prefix,
                    type: "UPDATE",
                    socketOptions: {
                        includeRaw: false,
                        acknowledge: false
                    }
                });
            });
            this._checkCanary();
            this.logger.log({
                level: "info",
                message: "Subscribed to beacons"
            });
        } catch {
            this.logger.log({
                level: "error",
                message: "Failed to subscribe to beacons"
            });
        }
    };

    _checkCanary = () => {
        clearTimeout(this._timerCheckCanary);
        if (!this.connected) {
            this.logger.log({
                level: "info",
                message: "RIS connected again, the streaming session is working properly"
            });
        }
        this.connected = true;
        this._timerCheckCanary = setTimeout(
            () => {
                if (this.connected) {
                    this.connected = false;
                    this.logger.log({
                        level: "error",
                        message: "RIS has been silent for too long, probably there is something wrong"
                    });
                }
                if (this.ws) {
                    this.ws.connect();
                }
            },
            3600 * 1000 * 4.5
        ); // every 4.5 hours
    };

    _onInputChange = (input: Input) => {
        this.connect()
            .then(() => this.subscribe(input))
            .then(() => {
                this.logger.log({
                    level: "info",
                    message: "Prefix rules reloaded"
                });
            })
            .catch(error => {
                if (error) {
                    this.logger.log({
                        level: "error",
                        message: error
                    });
                }
            });
    };

    onInputChange = (input: Input) => {
        input.onChange(() => {
            // An external process may write bits of the file and trigger the reload multiple times
            // the timer is reset on each change and it triggers the reload 2 sec after the process stops writing.
            if (this._timeoutFileChange) {
                clearTimeout(this._timeoutFileChange);
            }
            this._timeoutFileChange = setTimeout(() => {
                this._onInputChange(input);
            }, 5000);
        });
    };

    override subscribe = (input: Input): Promise<boolean> => {
        this.subscription = input;

        return (
            this.params.carefulSubscription
                ? Promise.all<unknown>([this._subscribeToPrefixes(input), this._subscribeToASns(input)])
                : (this._subscribeToAll(input) as Promise<unknown>)
        )
            .then(() => {
                this.logger.log({
                    level: "info",
                    message: "Subscribed to monitored resources"
                });
                if (this._shouldCanaryMonitoringStart()) {
                    this._startCanary();
                }
            })
            .then(() => {
                this.onInputChange(input);

                return true;
            })
            .catch(error => {
                this._error(error);

                return false;
            });
    };
}
