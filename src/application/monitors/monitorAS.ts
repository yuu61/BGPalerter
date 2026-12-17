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
import type {MonitorParams} from "./monitor";
import type {Input} from "../ports/input";
import type {Alert} from "../../domain/alerting/alert";
import type {Announcement} from "../../domain/bgp/messages";
import type {Env} from "../environment";
import type {Message} from "../message";
import type {NonEmptyArray} from "../../domain/shared/collections";

export interface MonitorASParams extends MonitorParams {
    skipPrefixMatch?: boolean;
}

export default class MonitorAS extends Monitor<Announcement> {
    declare params: MonitorASParams;
    declare thresholdMinPeers: number;
    declare skipPrefixMatch: boolean;

    constructor(name: string, channel: string, params: MonitorASParams, env: Env, input: Input) {
        super(name, channel, params, env, input);
        this.thresholdMinPeers = this.params.thresholdMinPeers ?? 3;
        this.skipPrefixMatch = Boolean(this.params.skipPrefixMatch);
        this.updateMonitoredResources();
    }

    override updateMonitoredResources = () => {
        // nothing
    };

    override filter = (message: Message): message is Announcement => message.type === "announcement";

    override squashAlerts = (alerts: NonEmptyArray<Alert<Announcement>>) => {
        const matchPerPrefix: Record<string, string[]> = {};
        const prefixesOut: string[] = [];

        // Get the peers that triggered the alert for each prefix
        for (const {
            matchedMessage: {prefix, peer}
        } of alerts) {
            const peers = matchPerPrefix[prefix] || [];
            peers.push(peer);
            matchPerPrefix[prefix] = peers;
        }

        // Check if any of the prefixes went above the thresholdMinPeers
        for (const [prefix, peers] of Object.entries(matchPerPrefix)) {
            if (new Set(peers).size >= this.thresholdMinPeers) {
                prefixesOut.push(prefix);
            }
        }

        const {originAS, prefix: firstPrefix} = alerts[0].matchedMessage;

        if (prefixesOut.length > 1) {
            return `${originAS} is announcing some prefixes which are not in the configured list of announced prefixes: ${prefixesOut}`;
        }
        if (prefixesOut.length === 1) {
            return `${originAS} is announcing ${firstPrefix} but this prefix is not in the configured list of announced prefixes`;
        }

        return false;
    };

    override monitor = (message: Announcement) =>
        new Promise(resolve => {
            const {originAS, prefix} = message;
            const matchedASRule = this.getMonitoredAsMatch(originAS);

            if (matchedASRule) {
                const matchedPrefixRules = this.getMoreSpecificMatches(prefix, true, false);
                const id = `${originAS.getId()}-${prefix}`;

                if (this.skipPrefixMatch) {
                    const skipMatches = matchedPrefixRules.flatMap(i => i.group);

                    for (const group of [matchedASRule.group].flat().filter(i => !skipMatches.includes(i))) {
                        this.publishAlert(id, originAS.getId(), {...matchedASRule, group: [group]}, message, {});
                    }
                } else if (matchedPrefixRules.length === 0) {
                    this.publishAlert(id, originAS.getId(), matchedASRule, message, {});
                }
            }

            resolve(true);
        });
}
