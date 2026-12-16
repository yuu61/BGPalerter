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

import Report from "./report";
import {Kafka, logLevel} from "kafkajs";
import type {Producer} from "kafkajs";
import type {ReportParams} from "./report";
import type {AlertGroup, Env} from "../types";

export interface ReportKafkaParams extends ReportParams {
    host?: string;
    port?: number;
    topics: Record<string, string>;
}

export default class ReportKafka extends Report {

    declare params: ReportKafkaParams;
    declare client: Kafka | null;
    declare clientId: string;
    declare producer: Producer | null;
    declare connected: boolean;
    declare host: string;
    declare topics: Record<string, string>;
    declare connecting: Promise<void> | null;

    constructor(channels: string[], params: ReportKafkaParams, env: Env) {
        super(channels, params, env);
        this.client = null;
        this.clientId = env.clientId;
        this.producer = null;
        this.connected = false;
        this.host = [this.params.host || "localhost", this.params.port].filter(i => i != null).join(":");
        this.topics = this.params.topics;
        this.connecting = null;
    }

    _getTopic = (channel: string): string | false => {
        const topic = this.topics[channel] || this.topics["default"];
        if (!topic) {
            this.logger.log({
                level: "error",
                message: "No topic available for alert channel: " + channel
            });
            return false;
        } else {
            return topic;
        }
    };

    _connectToKafka = () => {
        if (!this.connecting) {

            this.client = new Kafka({
                logLevel: logLevel.ERROR,
                clientId: this.clientId,
                brokers: [this.host].flat()
            });

            this.producer = this.client.producer();

            this.connecting = this.producer
                .connect()
                .then(() => {
                    this.connected = true;
                })
                .catch((error) => {
                    this.logger.log({
                        level: "error",
                        message: "Kafka connector error: " + error
                    });
                });
        }

        return this.connecting;
    };

    _getPayload = (topic: string, channel: string, message: AlertGroup) => {
        return {
            topic: topic,
            messages: [{value: JSON.stringify(message)}],
            key: channel,
            attributes: 1,
            timestamp: Date.now()
        };
    };

    override report = (channel: string, content: AlertGroup) => {
        return this._connectToKafka()
            .then(() => {
                const topic = this._getTopic(channel);
                return this.producer! // Created by _connectToKafka
                    .send(this._getPayload(topic as string, channel, content));
            })
            .catch(error => {
                this.logger.log({
                    level: "error",
                    message: error
                });
            });
    };
}