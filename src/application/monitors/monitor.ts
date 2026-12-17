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

import {isDefined, isNotEmpty} from "../../domain/shared/collections";
import {
    addAlert,
    canNotify,
    countPeers,
    createAlertGroup,
    forgetOldNotifications,
    keepPending,
    markAsSent
} from "../../domain/alerting/alertGroups";
import {findMonitoredAS, isMonitorIncluded} from "../../domain/monitoring/matching";
import type {HttpClient} from "../ports/httpClient";
import type PubSub from "../pubSub";
import type {Rpki} from "../ports/rpki";
import type Storage from "../ports/storage";
import type {Input} from "../ports/input";
import type {AS} from "../../domain/bgp/asPath";
import type {Alert, AlertGroup, MatchedRule} from "../../domain/alerting/alert";
import type {BgpMessage} from "../../domain/bgp/messages";
import type {Env, LoadedConfig} from "../environment";
import type {Logger} from "../ports/logger";
import type {Message} from "../message";
import type {MonitoredAS, MonitoredPrefix} from "../../domain/monitoring/monitoredResources";
import type {NonEmptyArray} from "../../domain/shared/collections";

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
    declare rpki: Rpki;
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

        this.axios = env.http;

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

    getPeers = (alerts: Alert<BgpMessage>[]): number => countPeers(alerts);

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

        return createAlertGroup({id, truncated: this.truncated[id] || false, origin: this.name, message}, alerts);
    };

    // The configuration can change at any time
    _getRepetitionPolicy = () => ({
        alertOnlyOnce: this.config.alertOnlyOnce,
        notificationInterval: this.internalConfig.notificationInterval
    });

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

        if (canNotify(this.sent[id], this._getRepetitionPolicy(), now)) {
            addAlert(this, id, context, this.maxDataSamples);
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

        forgetOldNotifications(this, this._getRepetitionPolicy(), now);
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
            markAsSent(this, id, now);
        } else {
            keepPending(this, id, this.internalConfig.fadeOff, now);
        }
    };

    _publishOnChannel = (alert: AlertGroup) => {
        this.pubSub.publish(this.channel, alert);
        this._persistStatus();

        return alert;
    };

    getMonitoredAsMatch = (originAS: AS): MonitoredAS | null =>
        findMonitoredAS(this.input.getMonitoredASns(), originAS);

    _filterMatched =
        (verbose?: boolean) =>
        (matched: MonitoredPrefix): VerboseMatch | MonitoredPrefix | null => {
            if (matched) {
                const included = isMonitorIncluded(matched, this.name);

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
