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

import type {Env} from "./environment";
import type {Connector} from "./ports/connector";
import type {Input} from "./ports/input";

export default class ConnectorFactory {
    declare env: Env;
    declare connectors: Record<string, Connector>;

    constructor(env: Env) {
        this.env = env;
        this.connectors = {};
    }

    getConnector = (name: string) => this.connectors[name];

    getConnectors = () => Object.values(this.connectors);

    loadConnectors = () => {
        const connectors = Object.keys(this.connectors);
        if (connectors.length === 0) {
            for (const connector of this.env.config.connectors) {
                this.connectors[connector.name] = new connector.class(
                    connector.name,
                    (connector.params || {}) as never,
                    this.env
                );
            }
        }
    };

    _connectConnector = (connector: Connector) => {
        connector.onError(error => {
            this.env.logger.log({
                level: "error",
                message: error
            });
        });

        connector.onConnect(message => {
            this.env.logger.log({
                level: "info",
                message
            });
        });

        connector.onDisconnect(error => {
            if (error) {
                this.env.logger.log({
                    level: "error",
                    message: error
                });
            } else {
                this.env.logger.log({
                    level: "info",
                    message: `${connector.name} disconnected`
                });
            }
        });

        return connector.connect().catch(error => {
            // If not connected log the error and move on
            if (error) {
                this.env.logger.log({
                    level: "error",
                    message: error
                });
            }
        });
    };

    connectConnectors = (params: Input) =>
        new Promise((resolve, reject) => {
            const connectors = this.getConnectors();

            if (connectors.length === 0) {
                reject(new Error("No connections available"));
            } else {
                const calls = connectors.map(connector =>
                    this._connectConnector(connector)
                        .then(() => {
                            connector.subscribe(params);
                        })
                        .catch(error => {
                            if (error) {
                                this.env.logger.log({
                                    level: "error",
                                    message: error
                                });
                            }
                        })
                );

                resolve(Promise.all(calls));
            }
        });
}
