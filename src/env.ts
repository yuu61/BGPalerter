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
import PubSub from "./application/pubSub";
import FileLogger from "fast-file-logger";
import {version} from "../package.json";
import Storage from "./infrastructure/storage/storageFile";
import RpkiUtils from "./infrastructure/rpki/rpkiUtils";
import axios from "redaxios";
import axiosEnrich from "./infrastructure/http/axiosEnrich";
import ConfigYml from "./infrastructure/config/configYml";
import Config from "./infrastructure/config/config";
import prefixListWizard from "./presentation/cli/prefixListWizard";
import {v4 as uuidv4} from "uuid";
import type {LoadedConfig} from "./application/environment";
import type {Env} from "./types";
import type {LogEntry, Logger} from "./application/ports/logger";

const configConnector = new (globalThis.EXTERNAL_CONFIG_CONNECTOR || ConfigYml)();
const vector = {
    version: globalThis.EXTERNAL_VERSION_FOR_TEST || version,
    clientId: "ntt-bgpalerter"
} as Env;

const config = configConnector.retrieve();

if (globalThis.DRY_RUN) {
    config.connectors = [
        {
            file: "connectorTest",
            name: "tes",
            params: {
                testType: "hijack"
            }
        }
    ];
    config.monitors = [
        {
            file: "monitorPassthrough",
            channel: "hijack",
            name: "monitor-passthrough",
            params: {
                showPaths: 0,
                thresholdMinPeers: 0
            }
        }
    ];
}

config.volume = config.volume || globalThis.EXTERNAL_VOLUME_DIRECTORY || "";

if (config.volume) {
    if (!config.volume.endsWith("/")) {
        config.volume += "/";
    }

    if (!fs.existsSync(config.volume)) {
        fs.mkdirSync(config.volume, {recursive: true});
    }
}

if (!config.configVersion || config.configVersion < Config.configVersion) {
    console.log(
        "Your config.yml file is old. It works, but it may not support all the new features. Update your config file or generate a new one (e.g., rename the file into config.yml.bak, run BGPalerter and proceed with the auto configuration, apply to the new config.yml the personalizations you did in config.yml.bak."
    );
}

const loggingDirectory = config.volume + config.logging.directory;

try {
    if (!fs.existsSync(loggingDirectory)) {
        fs.mkdirSync(loggingDirectory, {recursive: true});
    }
} catch (error) {
    console.log(error);
}

const errorTransport = new FileLogger<LogEntry>({
    logRotatePattern: config.logging.logRotatePattern,
    filename: "error-%DATE%.log",
    symLink: "error.log",
    directory: loggingDirectory,
    maxRetainedFiles: config.logging.maxRetainedFiles,
    maxFileSizeMB: config.logging.maxFileSizeMB,
    compressOnRotation: config.logging.compressOnRotation,
    label: config.environment,
    useUTC: Boolean(config.logging.useUTC),
    format: ({data, timestamp}) => `${timestamp} ${data.level}: ${data.message}`
});

const verboseTransport = new FileLogger<LogEntry>({
    logRotatePattern: config.logging.logRotatePattern,
    filename: "reports-%DATE%.log",
    symLink: "reports.log",
    directory: loggingDirectory,
    maxRetainedFiles: config.logging.maxRetainedFiles,
    maxFileSizeMB: config.logging.maxFileSizeMB,
    compressOnRotation: config.logging.compressOnRotation,
    label: config.environment,
    useUTC: Boolean(config.logging.useUTC),
    format: ({data, timestamp}) => `${timestamp} ${data.level}: ${data.message}`
});

const loggerTransports = {
    verbose: verboseTransport,
    error: errorTransport,
    info: errorTransport
};

const wlogger: Logger = {
    log: (data: LogEntry) => loggerTransports[data.level].log(data)
};

config.monitors = config.monitors || [];
config.monitors.push({
    file: "monitorSwUpdates",
    channel: "software-update",
    name: "software-update"
});

(config as unknown as LoadedConfig).monitors = config.monitors.map(item => ({
    class: require(item.external ? item.file : `./application/monitors/${item.file}`).default,
    channel: item.channel,
    name: item.name,
    params: item.params
}));

(config as unknown as LoadedConfig).reports = (config.reports || []).map(item => ({
    file: item.file,
    class: require(item.external ? item.file : `./infrastructure/reports/${item.file}`).default,
    channels: item.channels,
    params: item.params
}));

// Check if software-update channel is declared
if (!config.reports.some(report => report.channels.includes("software-update"))) {
    for (const report of config.reports) {
        report.channels.push("software-update"); // If not, declare it everywhere
    }
}

config.connectors = config.connectors || [];

config.connectors.push({
    file: "connectorSwUpdates",
    name: "upd"
});

if ([...new Set(config.connectors)].length !== config.connectors.length) {
    throw new Error("Connectors names MUST be unique");
}

(config as unknown as LoadedConfig).connectors = config.connectors.map(item => {
    if (item.name.length !== 3) {
        throw new Error("Connectors names MUST be exactly 3 letters");
    }

    return {
        class: require(item.external ? item.file : `./infrastructure/connectors/${item.file}`).default,
        params: item.params,
        name: item.name
    };
});

if (config.httpProxy) {
    throw new Error("httpProxy configuration no longer supported");
}

vector.storage = new Storage({}, config as unknown as LoadedConfig);
vector.config = config as unknown as LoadedConfig;
vector.logger = wlogger;
vector.pubSub = new PubSub();
vector.http = axiosEnrich(axios, `${vector.clientId}/${vector.version}`);
vector.prefixListWizard = prefixListWizard;
vector.rpki = new RpkiUtils(vector);
vector.instanceId = uuidv4();

export = vector;
