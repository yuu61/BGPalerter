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
import type Input from "../inputs/input";
import type {Path} from "../model";
import type {Alert, Announcement, Env, Message, MonitoredAS, NonEmptyArray} from "../types";

interface NeighborExtra {
    side: "upstream" | "downstream";
    neighbor: number | string;
}

export default class MonitorPathNeighbors extends Monitor<Announcement, NeighborExtra> {
    declare monitored: MonitoredAS[];
    declare thresholdMinPeers: number;

    constructor(name: string, channel: string, params: MonitorParams, env: Env, input: Input) {
        super(name, channel, params, env, input);
        this.thresholdMinPeers = this.params.thresholdMinPeers ?? 0;
        this.updateMonitoredResources();
    }

    override updateMonitoredResources = () => {
        this.monitored = this.input.getMonitoredASns();
    };

    override filter = (message: Message): message is Announcement =>
        message.type === "announcement" && this.monitored.some(i => message.path.includes(i.asn));

    override squashAlerts = (alerts: NonEmptyArray<Alert<Announcement, NeighborExtra>>) => {
        const peers = this.getPeers(alerts);

        if (peers >= this.thresholdMinPeers) {
            const {matchedRule, extra} = alerts[0];

            return `A new ${extra.side} of ${matchedRule.asn} has been detected: AS${extra.neighbor}`;
        }

        return false;
    };

    // If both the neighbors are new, only the downstream is returned
    _getNewNeighbor = ({asn, upstreams, downstreams}: MonitoredAS, path: Path): NeighborExtra | null => {
        if (upstreams === undefined && downstreams === undefined) {
            return null;
        }

        const [left, right] = path.getNeighbors(asn);

        if (right && downstreams !== undefined && !downstreams?.includes(right)) {
            return {side: "downstream", neighbor: right.getId()};
        }

        if (left && upstreams !== undefined && !upstreams?.includes(left)) {
            return {side: "upstream", neighbor: left.getId()};
        }

        return null;
    };

    override monitor = (message: Announcement) =>
        new Promise(resolve => {
            for (const monitoredAs of this.monitored) {
                const extra = this._getNewNeighbor(monitoredAs, message.path);

                if (extra) {
                    const asn = monitoredAs.asn.getId();
                    this.publishAlert(`${asn}-${extra.neighbor}`, asn, monitoredAs, message, extra);
                }
            }

            resolve(true);
        });
}
