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

import cluster from "node:cluster";
import fs from "node:fs";
import inputYml from "./infrastructure/inputs/inputYml"; // Default input connector
import type {Worker as ClusterWorker} from "node:cluster";
import type Consumer from "./application/consumer";
import type Input from "./infrastructure/inputs/input";
import type PubSub from "./application/pubSub";
import type {LoadedConfig} from "./application/environment";
import type {ConfigConnectorConstructor, Env, InputConnectorConstructor} from "./types";
import type {Logger} from "./application/ports/logger";

export interface WorkerParams {
    configFile?: string | undefined;
    volume?: string | undefined;
    configConnector?: ConfigConnectorConstructor;
    inputConnector?: InputConnectorConstructor;
    groupFile?: string | undefined;
}

export default class Worker {
    declare config: LoadedConfig;
    declare logger: Logger;
    declare input: Input;
    declare pubSub: PubSub;
    declare version: string;
    declare consumer?: Consumer; // Undefined in the primary process, with multiProcess
    declare processMonitors: unknown[];

    constructor({configFile, volume, configConnector, inputConnector, groupFile}: WorkerParams) {
        globalThis.EXTERNAL_CONFIG_CONNECTOR = globalThis.EXTERNAL_CONFIG_CONNECTOR || configConnector;
        globalThis.EXTERNAL_INPUT_CONNECTOR = globalThis.EXTERNAL_INPUT_CONNECTOR || inputConnector;
        globalThis.EXTERNAL_CONFIG_FILE = globalThis.EXTERNAL_CONFIG_FILE || configFile;
        globalThis.EXTERNAL_GROUP_FILE = globalThis.EXTERNAL_GROUP_FILE || groupFile;
        globalThis.EXTERNAL_VOLUME_DIRECTORY = globalThis.EXTERNAL_VOLUME_DIRECTORY || volume;

        const env: Env = require("./env");

        this.config = env.config;
        this.logger = env.logger;
        this.input = new (globalThis.EXTERNAL_INPUT_CONNECTOR || inputYml)(env);
        this.pubSub = env.pubSub;
        this.version = env.version;
        this.processMonitors = [];

        if (!this.config.multiProcess) {
            this.main(env);
            this.consumer = this._createConsumer(env);
        } else if (cluster.isPrimary) {
            this.main(env, cluster.fork());
        } else {
            this.consumer = this._createConsumer(env);
        }
    }

    _createConsumer = (env: Env) => {
        const ConsumerClass = (require("./application/consumer") as typeof import("./application/consumer")).default;

        return new ConsumerClass(env, this.input);
    };

    main = (env: Env, worker?: ClusterWorker) => {
        const LossyBuffer = (require("./application/lossyBuffer") as typeof import("./application/lossyBuffer"))
            .default;
        const ConnectorFactory = (
            require("./application/connectorFactory") as typeof import("./application/connectorFactory")
        ).default;

        console.log("BGPalerter, version:", this.version, "environment:", this.config.environment);

        // Write pid on a file
        if (this.config.pidFile) {
            try {
                fs.writeFileSync(this.config.pidFile, (process.pid || "").toString());
            } catch (error) {
                this.logger.log({
                    level: "error",
                    message: `Cannot write pid file: ${error}`
                });
            }
        }

        const connectorFactory = new ConnectorFactory(env);

        if (this.config.uptimeMonitor) {
            this.logger.log({
                level: "error",
                message:
                    "The uptime monitor configuration changed. Please see the documentation https://github.com/nttgin/BGPalerter/blob/main/docs/process-monitors.md"
            });
        }

        if (this.config.processMonitors) {
            for (const uptimeEntry of this.config.processMonitors) {
                const UptimeModule = require(`./infrastructure/processMonitors/${uptimeEntry.file}`).default;
                this.processMonitors.push(new UptimeModule(connectorFactory, uptimeEntry.params, env));
            }
        }

        const bufferCleaningInterval = 200;
        this.config.maxMessagesPerSecond = this.config.maxMessagesPerSecond || 6000;
        const buffer = new LossyBuffer(
            Math.trunc(this.config.maxMessagesPerSecond / (1000 / bufferCleaningInterval)),
            bufferCleaningInterval,
            this.logger
        );
        connectorFactory.loadConnectors();

        for (const connector of connectorFactory.getConnectors()) {
            connector.onMessage(message => {
                buffer.add({
                    connector: connector.name,
                    message
                });
            });
            if (worker) {
                buffer.onData(message => {
                    worker.send(message);
                });
            } else {
                buffer.onData(message => {
                    this.pubSub.publish("data", message);
                });
            }
        }

        return connectorFactory.connectConnectors(this.input).catch(error => {
            this.logger.log({
                level: "error",
                message: error
            });
        });
    };
}
