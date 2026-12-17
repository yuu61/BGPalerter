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

import moment from "moment";
import brembo from "brembo";
import axios from "redaxios";
import axiosEnrich from "../http/axiosEnrich";
import RpkiValidator from "rpki-validator";
import type {HttpClient} from "../../application/ports/httpClient";
import type {Report as ReportPort} from "../../application/ports/report";
import type PubSub from "../../application/pubSub";
import type {AS} from "../../domain/bgp/asPath";
import {isDefined} from "../../domain/shared/collections";
import type {Alert, AlertGroup} from "../../domain/alerting/alert";
import type {Announcement} from "../../domain/bgp/messages";
import type {Env, LoadedConfig} from "../../application/environment";
import type {Logger} from "../../application/ports/logger";
import type {NonEmptyArray} from "../../domain/shared/collections";

// The message depends on the monitor: for example, the alerts about ROAs have a string
type ReportedAlert = Alert<Partial<Announcement> | undefined>;

export interface ReportParams {
    showPaths?: number | undefined;
    userGroups?: Record<string, string | string[]>; // The format of the contacts depends on the report
}

// The tags available in the templates, see docs/context.md
export interface ReportContext {
    summary: string;
    earliest?: string;
    latest?: string;
    channel?: string;
    type?: string;
    prefix?: string | undefined;
    description?: string | undefined;
    asn?: string | undefined;
    paths?: string;
    pathNumber?: number;
    peers?: number;
    neworigin?: AS | undefined;
    newprefix?: string | undefined;
    bgplay?: string;
    rpkiLink?: string;
    slackUrl?: string;
    markDownUrl?: string;
    extra?: unknown;
}

export default class Report implements ReportPort {
    declare config: LoadedConfig;
    declare logger: Logger;
    declare pubSub: PubSub;
    declare params: ReportParams;
    declare enabled: boolean;
    declare axios: HttpClient;

    constructor(channels: string[], params: ReportParams, env: Env) {
        this.config = env.config;
        this.logger = env.logger;
        this.pubSub = env.pubSub;
        this.params = params;
        this.enabled = true;

        for (const channel of channels) {
            env.pubSub.subscribe(channel, (content: AlertGroup, message) => this.report(message, content));
        }

        this.axios = axiosEnrich(axios, `${env.clientId}/${env.version}`);
    }

    // Without a prefix, the link has no resource
    getBGPlayLink = (
        prefix: string | undefined,
        start: number,
        end: number,
        _instant: null = null,
        rrcs = [0, 1, 2, 5, 6, 7, 10, 11, 13, 14, 15, 16, 18, 20]
    ) => {
        const bgplayTimeOffset = 5 * 60; // 5 minutes
        return brembo.build("https://bgplay.massimocandela.com/", {
            path: [],
            params: {
                resource: prefix,
                ignoreReannouncements: true,
                starttime: moment(start).utc().unix() - bgplayTimeOffset,
                endtime: moment(end).utc().unix(),
                rrcs: rrcs.join(","),
                instant: null,
                type: "bgp"
            }
        });
    };

    // Without a prefix, the link is generic
    getRpkiLink = (prefix: string | undefined, asn: AS | undefined) => {
        const origin = asn?.getValue();
        const originPath = origin && !Array.isArray(origin) ? [origin] : [];

        return brembo.build("https://rpki.massimocandela.com/", {
            path: ["#", prefix, ...originPath],
            params: {
                sources: RpkiValidator.providers.join(",")
            }
        });
    };

    // The paths of the alerts, sorted by the number of times they were seen
    _getTopPaths = (channel: string, alerts: ReportedAlert[], limit: number): string[] => {
        const pathsCount: Record<string, number> = {};

        for (const {matchedMessage} of alerts) {
            const path = matchedMessage?.path;

            if (path && path.length() > 1) {
                const key = JSON.stringify(path.getValues().slice(channel === "path" ? 0 : 1));
                pathsCount[key] = (pathsCount[key] || 0) + 1;
            }
        }

        return Object.entries(pathsCount)
            .sort(([, first], [, second]) => second - first)
            .slice(0, limit)
            .map(([path]) => path);
    };

    _getChannelContext = (channel: string, content: AlertGroup): Partial<ReportContext> => {
        const alerts = content.data as NonEmptyArray<ReportedAlert>;
        const [{matchedRule, matchedMessage, extra}] = alerts;
        const {prefix, description} = matchedRule;
        const asn = (matchedRule.asn || "").toString();
        const peers = new Set(alerts.map(alert => alert.matchedMessage?.peer)).size;
        const bgplay = () => this.getBGPlayLink(prefix, content.earliest, content.latest);

        switch (channel) {
            case "hijack":
            case "newprefix":
                return {
                    prefix,
                    description,
                    asn,
                    peers,
                    neworigin: matchedMessage?.originAS,
                    newprefix: matchedMessage?.prefix,
                    bgplay: bgplay()
                };

            case "visibility":
                return {prefix, description, asn, peers, bgplay: bgplay()};

            case "software-update":
            case "path":
                return {};

            case "misconfiguration":
                return {asn, prefix: matchedMessage?.prefix};

            case "rpki": {
                const rpkiLink = this.getRpkiLink(matchedMessage?.prefix, matchedMessage?.originAS);

                return {
                    extra,
                    asn,
                    prefix: prefix || matchedMessage?.prefix,
                    description: description || "",
                    neworigin: matchedMessage?.originAS,
                    newprefix: matchedMessage?.prefix,
                    bgplay: bgplay(),
                    rpkiLink,
                    slackUrl: ` [<${rpkiLink}|see>]`,
                    markDownUrl: ` [[see](${rpkiLink})]`
                };
            }

            case "roa":
                return {
                    extra,
                    asn,
                    prefix: prefix || matchedMessage?.prefix,
                    description: description || ""
                };

            case "path-neighbors":
                return {extra, prefix, description: description || "", asn};

            default:
                return {prefix, description: description || "", asn};
        }
    };

    getContext = (channel: string, content: AlertGroup): ReportContext => {
        try {
            const context: ReportContext = {
                summary: content.message,
                earliest: moment(content.earliest).utc().format("YYYY-MM-DD HH:mm:ss"),
                latest: moment(content.latest).utc().format("YYYY-MM-DD HH:mm:ss"),
                channel,
                type: content.origin,
                bgplay: "",
                rpkiLink: "",
                slackUrl: "",
                markDownUrl: "",
                pathNumber: 0,
                paths: ""
            };

            const showPaths = this.params.showPaths ?? 0;
            if (showPaths > 0) {
                const paths = this._getTopPaths(channel, content.data as ReportedAlert[], showPaths);
                context.pathNumber = paths.length;
                context.paths = paths.join(",");
            }

            return {...context, ...this._getChannelContext(channel, content)};
        } catch (error) {
            // This MUST never happen. But if it happens we need to send a basic alert anyway and don't crash
            this.logger.log({
                level: "error",
                message: `It was not possible to generate a context: ${error}`
            });

            return {
                summary: content.message
            };
        }
    };

    parseTemplate = (template: string, context: ReportContext): string =>
        template.replace(/\$\{(?<tag>[^}]*)\}/gu, (_match, tag: keyof ReportContext) => String(context[tag]));

    // It can return a promise
    report = (_channel: string, _content: AlertGroup): unknown => {
        throw new Error("The method report must be implemented");
    };

    // The user groups to notify
    _getGroups = (content: AlertGroup): (string | string[])[] => {
        const groups = content.data.map(i => i.matchedRule.group).filter(isDefined);

        return groups.length > 0 ? [...new Set(groups)] : ["default"];
    };

    getUserGroup = (_group: string | string[]): string | string[] | null | undefined => {
        throw new Error("The method getUserGroup must be implemented");
    };
}
