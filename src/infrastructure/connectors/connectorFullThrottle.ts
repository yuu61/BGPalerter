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

// IMPORTANT: This Connector is just for stress tests during development. Please, ignore!

import Connector from "./connector";
import {AS, Path} from "../../domain/bgp/asPath";
import type {ConnectorParams} from "./connector";
import type {RisMessage, RisUpdate} from "./connectorRIS";
import type {Input} from "../../application/ports/input";
import type {BgpMessage} from "../../domain/bgp/messages";
import type {Env} from "../../application/environment";

export default class ConnectorFullThrottle extends Connector {
    declare updates: RisMessage[];

    constructor(name: string, params: ConnectorParams, env: Env) {
        super(name, params, env);
        this.updates = [
            {
                data: {
                    announcements: [
                        {
                            prefixes: ["175.254.205.0/25", "170.254.205.0/25", "2001:db8:123::/48"],
                            next_hop: "124.0.0.3"
                        }
                    ],
                    peer: "124.0.0.3",
                    path: [1, 2, 3, 65000]
                },
                type: "ris_message"
            },
            {
                data: {
                    announcements: [
                        {
                            prefixes: ["165.254.255.0/25"],
                            next_hop: "124.0.0.2"
                        }
                    ],
                    peer: "124.0.0.2",
                    path: [1, 2, 3, [4, 15562]]
                },
                type: "ris_message"
            },
            {
                data: {
                    announcements: [
                        {
                            prefixes: ["2a00:5884:ffff::/48"],
                            next_hop: "124.0.0.3"
                        }
                    ],
                    peer: "124.0.0.3",
                    path: [1, 2, 3, 208585]
                },
                type: "ris_message"
            },
            {
                data: {
                    announcements: [
                        {
                            prefixes: ["2a00:5884::/32"],
                            next_hop: "124.0.0.3"
                        }
                    ],
                    peer: "124.0.0.3",
                    path: [1, 2, 3, [204092, 45]]
                },
                type: "ris_message"
            },
            {
                data: {
                    announcements: [
                        {
                            prefixes: ["2a00:5884::/32"],
                            next_hop: "124.0.0.3"
                        }
                    ],
                    peer: "124.0.0.3",
                    path: [1, 2, 3, [15563]]
                },
                type: "ris_message"
            },
            {
                data: {
                    announcements: [
                        {
                            prefixes: ["2a00:5884::/32"],
                            next_hop: "124.0.0.3"
                        }
                    ],
                    peer: "124.0.0.3",
                    path: [1, 2, 3, 204092]
                },
                type: "ris_message"
            }
        ];
    }

    static override transform = (message: RisMessage | RisUpdate): BgpMessage[] | undefined => {
        if (message.type !== "ris_message") {
            return;
        }

        const update = message.data;
        const aggregator = update["aggregator"] || null;
        const peer = update["peer"];
        const path = new Path((update["path"] || []).map(i => new AS(i)));
        const originAS = path.getLast() as AS; // All the updates above have a path

        return [
            ...(update["announcements"] || []).flatMap(announcement =>
                (announcement["prefixes"] || []).map(
                    (prefix): BgpMessage => ({
                        type: "announcement",
                        prefix,
                        peer,
                        path,
                        originAS,
                        nextHop: announcement["next_hop"],
                        aggregator
                    })
                )
            ),
            ...(update["withdrawals"] || []).map((prefix): BgpMessage => ({type: "withdrawal", prefix, peer}))
        ];
    };

    override connect = () => Promise.resolve(true);

    override subscribe = (_params: Input) => {
        this._startStream();

        return Promise.resolve(true);
    };

    _startStream = () => {
        setInterval(() => {
            // just create a huge amount of useless messages
            for (const updates of Array.from({length: 10}, () => this.updates)) {
                for (const update of updates) {
                    this._message(update);
                }
            }
        }, 2);
    };
}
