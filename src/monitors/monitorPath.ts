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
import {compileRegex, toPathRules} from "../utils/helpers";
import type {MonitorParams} from "./monitor";
import type Input from "../inputs/input";
import type {Alert, Announcement, Env, Message, MonitoredPrefix, NonEmptyArray, PathRule} from "../types";

interface PathExtra {
    lengthViolation: boolean;
    matchDescription: string;
}

export default class MonitorPath extends Monitor<Announcement, PathExtra> {
    declare thresholdMinPeers: number;

    constructor(name: string, channel: string, params: MonitorParams, env: Env, input: Input) {
        super(name, channel, params, env, input);
        this.thresholdMinPeers = this.params.thresholdMinPeers ?? 1;
        this.updateMonitoredResources();
    }

    override updateMonitoredResources = () => {
        this.monitored = this.input.getMonitoredPrefixes();
    };

    override filter = (message: Message): message is Announcement => message.type === "announcement";

    override squashAlerts = (alerts: NonEmptyArray<Alert<Announcement, PathExtra>>) => {
        const peers = this.getPeers(alerts);

        if (peers >= this.thresholdMinPeers) {
            const lengthViolation = alerts.some(i => i.extra.lengthViolation) ? "(including length violation) " : "";
            return `Matched ${alerts[0].extra.matchDescription} on prefix ${alerts[0].matchedMessage.prefix} ${lengthViolation}${alerts.length} times`;
        }

        return false;
    };

    pathRuleCheck = (pathRule: PathRule, index: number, message: Announcement, matchedRule: MonitoredPrefix) => {
        const pathValues = message.path.getValues();
        const pathString = pathValues.join(",");

        if (pathRule.match && !compileRegex(pathRule.match).test(pathString)) {
            return;
        }

        if (pathRule.notMatch && compileRegex(pathRule.notMatch).test(pathString)) {
            return;
        }

        const tooLong = Boolean(pathRule.maxLength && pathValues.length > pathRule.maxLength);
        const tooShort = Boolean(pathRule.minLength && pathValues.length < pathRule.minLength);
        const lengthViolation = tooLong || tooShort;

        if (!pathRule.maxLength || lengthViolation) {
            this.publishAlert(`${message.prefix}-${index}`, matchedRule.prefix, matchedRule, message, {
                lengthViolation,
                matchDescription: pathRule.matchDescription
            });
        }
    };

    override monitor = (message: Announcement) => {
        const messagePrefix = message.prefix;
        const matchedRules = this.getMoreSpecificMatches(messagePrefix, false);

        for (const matchedRule of matchedRules) {
            if (!matchedRule.ignore && matchedRule.path) {
                for (const [index, pathRule] of toPathRules(matchedRule.path).entries()) {
                    this.pathRuleCheck(pathRule, index, message, matchedRule);
                }
            }
        }

        return Promise.resolve(true);
    };
}
