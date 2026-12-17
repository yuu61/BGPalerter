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

import axios from "redaxios";
import axiosEnrich from "../http/axiosEnrich";
import ipUtils from "ip-sub";
import type {HttpClient} from "../../application/ports/httpClient";
import type PubSub from "../../application/pubSub";
import type {Connector as ConnectorPort} from "../../application/ports/connector";
import type {Input} from "../../application/ports/input";
import type {Env, LoadedConfig} from "../../application/environment";
import type {Logger} from "../../application/ports/logger";
import type {Message} from "../../application/message";

// The part of the messages used to filter their source
interface SourcedMessage {
    data?: {peer: string; peerAS: number};
}

type MessageCallback = (message: SourcedMessage) => void;

interface Filters {
    asns: number[];
    prefixes: string[];
}

export interface ConnectorParams {
    blacklistSources?: (string | number)[] | null;
}

export default class Connector implements ConnectorPort {
    declare version: string;
    declare config: LoadedConfig;
    declare logger: Logger;
    declare pubSub: PubSub;
    declare params: ConnectorParams;
    declare name: string;
    declare connected?: boolean;
    declare messageCallback: MessageCallback | null;
    declare connectCallback: ((message: string) => void) | null;
    declare errorCallback: ((error: unknown) => void) | null;
    declare disconnectCallback: ((message?: string) => void) | null;
    declare axios: HttpClient;

    constructor(name: string, params: ConnectorParams, env: Env) {
        this.version = env.version;
        this.config = env.config;
        this.logger = env.logger;
        this.pubSub = env.pubSub;
        this.params = params;
        this.name = name;
        this.messageCallback = null;
        this.connectCallback = null;
        this.errorCallback = null;
        this.disconnectCallback = null;

        this.axios = axiosEnrich(axios, `${env.clientId}/${env.version}`);
    }

    static transform = (_message: never): Message[] | undefined => {
        throw new Error("The method transform (STATIC) MUST be implemented");
    };

    _isBlacklisted = ({prefixes, asns}: Filters, {data}: SourcedMessage): boolean => {
        if (data && (data.peerAS || data.peer)) {
            const messagePeer = ipUtils.toPrefix(data.peer);

            return (
                prefixes.some(
                    prefix => ipUtils.isEqualPrefix(prefix, messagePeer) || ipUtils.isSubnet(prefix, messagePeer)
                ) || asns.includes(data.peerAS)
            );
        }

        return false;
    };

    _parseFilters = (callback: MessageCallback): MessageCallback | null => {
        const {blacklistSources = []} = this.params;

        if (blacklistSources) {
            const filters: Filters = {
                asns: blacklistSources.filter(i => Number.isInteger(i)) as number[],
                prefixes: (blacklistSources as string[])
                    .filter(i => ipUtils.isValidPrefix(i) || ipUtils.isValidIP(i))
                    .map(i => ipUtils.toPrefix(i))
            };

            return message => {
                if (!this._isBlacklisted(filters, message)) {
                    callback(message);
                }
            };
        }
        return null;
    };

    connect = (): Promise<unknown> =>
        new Promise((_resolve, reject) => reject(new Error("The method connect MUST be implemented")));

    _error = (error: unknown) => {
        if (this.errorCallback) {
            this.errorCallback(error);
        }
    };

    subscribe = (_input: Input): Promise<unknown> | undefined => {
        throw new Error("The method subscribe MUST be implemented");
    };

    _disconnect = (message?: string) => {
        this.connected = false;
        if (this.disconnectCallback) {
            this.disconnectCallback(message);
        }
    };

    _message = (message: unknown) => {
        if (this.messageCallback) {
            this.messageCallback(message as SourcedMessage);
        }
    };

    _connect = (message: string) => {
        this.connected = true;
        if (this.connectCallback) {
            this.connectCallback(message);
        }
    };

    onConnect = (callback: (message: string) => void) => {
        this.connectCallback = callback;
    };

    onMessage = (callback: MessageCallback) => {
        const filterCallback = this._parseFilters(callback);

        if (filterCallback) {
            this.messageCallback = filterCallback;
        } else {
            this.messageCallback = callback;
        }
    };

    onError = (callback: (error: unknown) => void) => {
        this.errorCallback = callback;
    };

    onDisconnect = (callback: (message?: string) => void) => {
        this.disconnectCallback = callback;
    };

    disconnect = (): void => {
        throw new Error("The method disconnect MUST be implemented");
    };
}
