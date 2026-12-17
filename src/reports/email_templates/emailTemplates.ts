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

import fs from "node:fs";
import path from "node:path";
import type {Logger} from "../../application/ports/logger";

const templateHijack = [
    "${summary}",
    "",
    "",
    "DETAILS:",
    "------------------------------------------------------",
    "Monitored prefix:     ${prefix}",
    "Prefix Description:   ${description}",
    "Usually announced by: ${asn}",
    "Event type:           ${type}",
    "Now announced by:     ${neworigin}",
    "Now announced with:   ${newprefix}",
    "When event started:   ${earliest} UTC",
    "Last event:           ${latest} UTC",
    "Detected by peers:    ${peers}",
    "See in BGPlay:        ${bgplay}",
    "",
    "Top ${pathNumber} most used AS paths:",
    "${paths}"
].join("\n");

const templateNewPrefix = [
    "${summary}",
    "",
    "",
    "DETAILS:",
    "------------------------------------------------------",
    "Monitored prefix:     ${prefix}",
    "Prefix Description:   ${description}",
    "Usually announced by: ${asn}",
    "Event type:           ${type}",
    "Detected new prefix:  ${newprefix}",
    "Announced by:         ${neworigin}",
    "When event started:   ${earliest} UTC",
    "Last event:           ${latest} UTC",
    "Detected by peers:    ${peers}",
    "See in BGPlay:        ${bgplay}"
].join("\n");

const templatePath = [
    "${summary}",
    "",
    "",
    "DETAILS:",
    "------------------------------------------------------",
    "Event type:           ${type}",
    "When event started:   ${earliest} UTC",
    "Last event:           ${latest} UTC",
    "",
    "",
    "Top ${pathNumber} triggering AS paths:",
    "${paths}"
].join("\n");

const templateSoftwareUpdate = "${summary}";

const templateVisibility = [
    "${summary}",
    "",
    "",
    "DETAILS:",
    "------------------------------------------------------",
    "Monitored prefix:     ${prefix}",
    "Prefix Description:   ${description}",
    "Prefix origin:        ${asn}",
    "Event type:           ${type}",
    "When event started:   ${earliest} UTC",
    "Last event:           ${latest} UTC",
    "Detected by peers:    ${peers}",
    "See in BGPlay:        ${bgplay}"
].join("\n");

const templateMisconfiguration = [
    "${summary}",
    "",
    "",
    "DETAILS:",
    "------------------------------------------------------",
    "Event type:           ${type}",
    "When event started:   ${earliest} UTC",
    "Last event:           ${latest} UTC",
    "",
    "",
    "Top ${pathNumber} most used AS paths:",
    "${paths}"
].join("\n");

const templateRPKI = [
    "${summary}",
    "",
    "",
    "DETAILS:",
    "------------------------------------------------------",
    "Event type:           ${type}",
    "When event started:   ${earliest} UTC",
    "Last event:           ${latest} UTC",
    "See:                  ${rpkiLink}"
].join("\n");

const templateRoa = [
    "${summary}",
    "",
    "",
    "DETAILS:",
    "------------------------------------------------------",
    "Event type:           ${type}",
    "When event started:   ${earliest} UTC",
    "Last event:           ${latest} UTC"
].join("\n");

const defaultTemplate = "${summary}";

export default class EmailTemplates {
    declare indexedFiles: Record<string, string>;

    constructor(logger: Logger) {
        // Relative to the working directory, the users can edit the templates. This file must stay in the same directory, so that
        // the directory exists also in the compiled code (e.g., in Docker), where the user running BGPalerter may not be able to create it
        const directory = "src/reports/email_templates/";
        const templateFiles = [
            {
                channel: "hijack",
                content: templateHijack
            },
            {
                channel: "newprefix",
                content: templateNewPrefix
            },
            {
                channel: "path",
                content: templatePath
            },
            {
                channel: "software-update",
                content: templateSoftwareUpdate
            },
            {
                channel: "visibility",
                content: templateVisibility
            },
            {
                channel: "misconfiguration",
                content: templateMisconfiguration
            },
            {
                channel: "rpki",
                content: templateRPKI
            },
            {
                channel: "roa",
                content: templateRoa
            }
        ];

        this.indexedFiles = {};

        if (!fs.existsSync(directory)) {
            fs.mkdirSync(directory, {recursive: true});
        }

        for (const template of templateFiles) {
            try {
                const file = path.resolve(directory, `${template.channel}.txt`);

                if (fs.existsSync(file)) {
                    this.indexedFiles[template.channel] = fs.readFileSync(file, "utf8");
                } else {
                    fs.writeFileSync(file, template.content);
                    this.indexedFiles[template.channel] = template.content;
                }
            } catch (error) {
                logger.log({
                    level: "error",
                    message: `Email template: ${error}`
                });
            }
        }
    }

    getTemplate = (channel: string) => this.indexedFiles[channel] || defaultTemplate;
}
