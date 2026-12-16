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
import axiosEnrich from "../utils/axiosEnrich";
import {isDefined, isNotEmpty} from "../utils/helpers";
import type {HttpClient} from "../utils/axiosEnrich";
import type PubSub from "../utils/pubSub";
import type RpkiUtils from "../utils/rpkiUtils";
import type Storage from "../utils/storage";
import type Input from "../inputs/input";
import type {AS} from "../model";
import type {
    Alert,
    AlertGroup,
    BgpMessage,
    Env,
    LoadedConfig,
    Logger,
    MatchedRule,
    Message,
    MonitoredAS,
    MonitoredPrefix,
    NonEmptyArray
} from "../types";

interface VerboseMatch {
    matched: MonitoredPrefix;
    included: boolean;
}

interface GetMoreSpecificMatches {
    (prefix: string, includeIgnoredMorespecifics: boolean, verbose: true): VerboseMatch[];

    (prefix: string, includeIgnoredMorespecifics?: boolean, verbose?: false): MonitoredPrefix[];
}

export interface MonitorParams {
    thresholdMinPeers?: number;
    maxDataSamples?: number;
    notificationIntervalSeconds?: number;
}

// A falsy value means that the alerts are not ready to be sent
export type SquashedAlerts = string | false | null | undefined;

// M is the type of the messages accepted by the filter method, E is the extra information attached to the alerts
export default class Monitor<M = Message, E = unknown> {
    declare config: LoadedConfig;
    declare pubSub: PubSub;
    declare logger: Logger;
    declare rpki: RpkiUtils;
    declare input: Input;
    declare storage: Storage;
    declare params: MonitorParams;
    declare maxDataSamples: number;
    declare name: string;
    declare channel: string;
    declare monitored: unknown;
    declare axios: HttpClient;
    declare alerts: Record<string, Alert<M, E>[]>;
    declare sent: Record<string, number>;
    declare truncated: Record<string, number>;
    declare fadeOff: Record<string, number>;
    declare internalConfig: {
        notificationInterval: number;
        checkFadeOffGroups: number;
        fadeOff: number;
    };
    declare _persistStatusTimer?: NodeJS.Timeout | null;

    constructor(name: string, channel: string, params: MonitorParams, env: Env, input: Input) {
        this.config = env.config;
        this.pubSub = env.pubSub;
        this.logger = env.logger;
        this.rpki = env.rpki;
        this.input = input;
        this.storage = env.storage;
        this.params = params || {};
        this.maxDataSamples = this.params.maxDataSamples || 1000;
        this.name = name;
        this.channel = channel;
        this.monitored = [];

        this.axios = axiosEnrich(axios, `${env.clientId}/${env.version}`);

        this.alerts = {}; // Dictionary containing the alerts <id, Array>. The id is the "group" key of the alert.
        this.sent = {}; // Dictionary containing the last sent unix timestamp of each group <id, int>
        this.truncated = {}; // Dictionary containing <id, boolean> if the alerts Array for "id" is truncated according to maxDataSamples
        this.fadeOff = {}; // Dictionary containing the last alert unix timestamp of each group  <id, int> which contains alerts that have been triggered but are not ready yet to be sent (e.g., thresholdMinPeers not yet reached)

        this._retrieveStatus();
        this.internalConfig = {
            notificationInterval:
                (this.params.notificationIntervalSeconds || this.config.notificationIntervalSeconds || 14400) * 1000,
            checkFadeOffGroups: (this.config.checkFadeOffGroupsSeconds || 30) * 1000,
            fadeOff: (this.config.fadeOffSeconds || 60 * 6) * 1000
        };

        setInterval(this._publishFadeOffGroups, this.internalConfig.checkFadeOffGroups);

        this.input.onChange(() => {
            this.updateMonitoredResources();
        });
    }

    getPeers = (alerts: Alert<BgpMessage>[]): number =>
        [...new Set(alerts.map(alert => alert.matchedMessage.path?.getFirst() ?? alert.matchedMessage.peer))].length;

    updateMonitoredResources = (): void => {
        throw new Error(`The method updateMonitoredResources must be implemented in ${this.name}`);
    };

    monitor = (_message: M): Promise<unknown> =>
        new Promise((_resolve, reject) => {
            reject("You must implement a monitor method");
        });

    filter = (_message: Message): boolean => {
        throw new Error(`The method filter must be implemented in ${this.name}`);
    };

    squashAlerts = (_alerts: NonEmptyArray<Alert<M, E>>): SquashedAlerts => {
        throw new Error(`The method squashAlerts must be implemented in ${this.name}`);
    };

    _squash = (id: string): AlertGroup | undefined => {
        const alerts = this.alerts[id];
        if (!isNotEmpty(alerts)) {
            return;
        }

        const message = this.squashAlerts(alerts);
        if (!message) {
            return;
        }

        let earliest = Number.POSITIVE_INFINITY;
        let latest = Number.NEGATIVE_INFINITY;

        for (const alert of alerts) {
            const timestamp = (alert.matchedMessage as {timestamp?: number} | undefined)?.timestamp ?? alert.timestamp;
            earliest = Math.min(timestamp, earliest);
            latest = Math.max(timestamp, latest);
        }

        const [firstAlert] = alerts;

        return {
            id,
            truncated: this.truncated[id] || false,
            origin: this.name,
            earliest,
            latest,
            affected: firstAlert.affected,
            message,
            data: alerts
        };
    };

    publishAlert = (
        id: string | number,
        affected: string | number,
        matchedRule: MatchedRule,
        matchedMessage: M,
        extra: E
    ): boolean => {
        const now = Date.now();
        const context = {
            timestamp: now,
            affected,
            matchedRule,
            matchedMessage,
            extra
        };

        if (
            !this.sent[id] ||
            (!this.config.alertOnlyOnce && now > this.sent[id] + this.internalConfig.notificationInterval)
        ) {
            const alerts = this.alerts[id] || [];
            alerts.push(context);
            const [firstAlert = context] = alerts;

            // Check if for each alert group the maxDataSamples parameter is respected
            if (alerts.length > this.maxDataSamples) {
                if (!this.truncated[id]) {
                    this.truncated[id] = firstAlert.timestamp; // Mark as truncated
                }
                this.alerts[id] = alerts.slice(-this.maxDataSamples); // Truncate
            } else {
                this.alerts[id] = alerts;
            }

            this._publishGroupId(id as string, now);

            return true;
        }

        return false;
    };

    _publishFadeOffGroups = () => {
        const now = Date.now();

        for (const id of Object.keys(this.fadeOff)) {
            this._publishGroupId(id, now);
        }

        if (!this.config.alertOnlyOnce) {
            for (const id of Object.keys(this.alerts)) {
                const sent = this.sent[id];
                if (sent !== undefined && now > sent + this.internalConfig.notificationInterval) {
                    delete this.sent[id];
                }
            }
        }
    };

    _retrieveStatus = () => {
        if (this.config.persistStatus && this.storage) {
            this.storage
                .get<Partial<Pick<this, "sent" | "truncated" | "fadeOff">>>(`status-${this.name}`)
                .then(({sent = {}, truncated = {}, fadeOff = {}}) => {
                    this.sent = sent;
                    this.truncated = truncated;
                    this.fadeOff = fadeOff;
                })
                .catch(error => {
                    this.logger.log({
                        level: "error",
                        message: error
                    });
                });
        }
    };

    // A running timer is not restarted: with continuous alerts, the status would never be stored
    _persistStatus = () => {
        this._persistStatusTimer ??= setTimeout(() => {
            this._persistStatusTimer = null;
            this._persistStatusHelper();
        }, globalThis.EXTERNAL_DELAY_TEST || 5000);
    };

    _persistStatusHelper = () => {
        if (this.config.persistStatus && this.storage) {
            const status = {
                sent: this.sent,
                truncated: this.truncated,
                fadeOff: this.fadeOff
            };

            // If there is anything in the cache
            if (Object.values(status).some(i => Object.keys(i).length > 0)) {
                this.storage.set(`status-${this.name}`, status).catch(error => {
                    this.logger.log({
                        level: "error",
                        message: error
                    });
                });
            }
        }
    };

    _publishGroupId = (id: string, now: number) => {
        const group = this._squash(id);

        if (group) {
            this._publishOnChannel(group);
            this.sent[id] = now;

            delete this.alerts[id];
            delete this.fadeOff[id];
            delete this.truncated[id];
        } else if (this.fadeOff[id]) {
            if (now > this.fadeOff[id] + this.internalConfig.fadeOff) {
                delete this.fadeOff[id];
                delete this.alerts[id];
                delete this.truncated[id];
            }
        } else {
            this.fadeOff[id] = this.fadeOff[id] || now;
        }
    };

    _publishOnChannel = (alert: AlertGroup) => {
        this.pubSub.publish(this.channel, alert);
        this._persistStatus();

        return alert;
    };

    getMonitoredAsMatch = (originAS: AS): MonitoredAS | null => {
        const monitored = this.input.getMonitoredASns();

        for (const m of monitored) {
            if (originAS.includes(m.asn)) {
                return m;
            }
        }

        return null;
    };

    _filterMatched =
        (verbose?: boolean) =>
        (matched: MonitoredPrefix): VerboseMatch | MonitoredPrefix | null => {
            if (matched) {
                const included =
                    matched.includeMonitors.length > 0
                        ? matched.includeMonitors.includes(this.name)
                        : !matched.excludeMonitors.includes(this.name);

                if (verbose) {
                    return {
                        matched,
                        included
                    };
                }
                if (included) {
                    return matched;
                }
            }

            return null;
        };

    getMoreSpecificMatches: GetMoreSpecificMatches = (
        prefix: string,
        includeIgnoredMorespecifics?: boolean,
        verbose?: boolean
    ) =>
        this.input
            .getMoreSpecificMatches(prefix, includeIgnoredMorespecifics)
            .map(this._filterMatched(verbose))
            .filter(isDefined) as (VerboseMatch & MonitoredPrefix)[]; // See _filterMatched
}
