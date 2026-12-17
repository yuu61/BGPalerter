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

import Monitor from "./monitor";
import ipUtils from "ip-sub";
import {isUnexpectedOrigin} from "../../domain/detection/prefixAnomalies";
import type {MonitorParams} from "./monitor";
import type {Input} from "../ports/input";
import type {AS} from "../../domain/bgp/asPath";
import type {RpkiResult} from "../../domain/rpki/rpkiResult";
import type {Alert, MatchedRule} from "../../domain/alerting/alert";
import type {Announcement} from "../../domain/bgp/messages";
import type {Env} from "../environment";
import type {Message} from "../message";
import type {MonitoredPrefix} from "../../domain/monitoring/monitoredResources";
import type {NonEmptyArray} from "../../domain/shared/collections";

export default class MonitorHijack extends Monitor<Announcement, RpkiResult> {
    declare thresholdMinPeers: number;

    constructor(name: string, channel: string, params: MonitorParams, env: Env, input: Input) {
        super(name, channel, params, env, input);
        this.thresholdMinPeers = this.params.thresholdMinPeers ?? 2;
        this.updateMonitoredResources();
    }

    override updateMonitoredResources = () => {
        this.monitored = this.input.getMonitoredPrefixes();
    };

    override filter = (message: Message): message is Announcement => message.type === "announcement";

    override squashAlerts = (alerts: NonEmptyArray<Alert<Announcement, RpkiResult>>) => {
        const peers = this.getPeers(alerts);

        if (peers >= this.thresholdMinPeers) {
            const matchedRule = alerts[0].matchedRule as MonitoredPrefix;
            const message = alerts[0].matchedMessage;
            const asnText = matchedRule.asn;

            return ipUtils._isEqualPrefix(message.prefix, matchedRule.prefix)
                ? `The prefix ${matchedRule.prefix} (${matchedRule.description}) is announced by ${message.originAS} instead of ${asnText}`
                : `A new prefix ${message.prefix} is announced by ${message.originAS}. ` +
                      `It should be instead ${matchedRule.prefix} (${matchedRule.description}) announced by ${asnText}`;
        }

        return false;
    };

    validate = (message: Announcement, matchedRule: MatchedRule) => {
        this.rpki.addToValidationQueue(message, matchedRule, this._validate);
    };

    _validate = (result: RpkiResult, message: Announcement, matchedRule: MatchedRule) => {
        if (!result.valid) {
            this.publishAlert(
                `${message.originAS.getId()}-${message.prefix}`,
                (matchedRule.asn as AS).getId(),
                matchedRule,
                message,
                {...result}
            );
        }
    };

    override monitor = (message: Announcement) => {
        const messagePrefix = message.prefix;
        const matchedRules = this.getMoreSpecificMatches(messagePrefix, false);

        for (const matchedRule of matchedRules) {
            if (isUnexpectedOrigin(matchedRule, message)) {
                this.validate(message, matchedRule);
            }
        }

        return Promise.resolve(true);
    };
}
