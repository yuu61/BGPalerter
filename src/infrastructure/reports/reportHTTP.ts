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
import type {Options} from "redaxios";
import type {ReportParams} from "./report";
import type {AlertGroup} from "../../domain/alerting/alert";
import type {Env} from "../../application/environment";

export interface ReportHTTPParams extends ReportParams {
    name?: string;
    method?: string;
    headers?: Record<string, string>;
    isTemplateJSON?: boolean;
    hooks?: Record<string, string>;
    userGroups?: Record<string, string>;
    templates: Record<string, string>;
}

export default class ReportHTTP extends Report {
    declare params: ReportHTTPParams;
    declare name: string;
    declare method: string;
    declare headers: Record<string, string>;

    constructor(channels: string[], params: ReportHTTPParams, env: Env) {
        super(channels, params, env);

        this.name = "reportHTTP"; // The configured name is ignored
        this.enabled = true;
        this.method = (this.params.method ?? "post").toLowerCase();

        if (!["post", "put", "patch", "delete"].includes(this.method)) {
            this.logger.log({
                level: "error",
                message: `${this.name} is not enabled: the configured HTTP method is not valid`
            });
            this.enabled = false;
        }

        if (!this.getUserGroup("default")) {
            this.logger.log({
                level: "error",
                message: `${this.name} is not enabled: no default group defined`
            });
            this.enabled = false;
        }

        this.headers = this.params.headers || {};
        if (this.params.isTemplateJSON) {
            this.headers["Content-Type"] = "application/json";
        }
    }

    override getUserGroup = (group: string | string[]): string | undefined => {
        const groups = this.params.hooks || this.params.userGroups || {};

        return groups[group as string] || groups["default"];
    };

    getTemplate = (_group: string | string[], channel: string, _content: AlertGroup): string => {
        // @ts-expect-error without a default template, the alerts of the channels not configured are lost with a TypeError
        return this.params.templates[channel] || this.params.templates["default"];
    };

    _sendHTTPMessage = (group: string | string[], channel: string, content: AlertGroup) => {
        const url = this.getUserGroup(group);
        if (url) {
            const context = this.getContext(channel, content);

            if ((this.params.showPaths ?? 0) > 0 && (context.pathNumber ?? 0) > 0) {
                context.summary = `${context.summary}. Top ${context.pathNumber} most used AS paths: ${context.paths}.`;
            }
            const blob = this.parseTemplate(this.getTemplate(group, channel, content), context);

            this.logger.log({
                level: "info",
                message: `[${this.name}] sending report to: ${url}`
            });

            this.axios({
                url,
                method: this.method as NonNullable<Options["method"]>,
                headers: this.headers,
                data: this.params.isTemplateJSON ? JSON.parse(blob) : blob
            }).catch(error => {
                this.logger.log({
                    level: "error",
                    message: error
                });
            });
        }
    };

    override report = (channel: string, content: AlertGroup) => {
        if (this.enabled) {
            for (const group of this._getGroups(content)) {
                this._sendHTTPMessage(group, channel, content);
            }
        }
    };
}
