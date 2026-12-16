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

import {parseArgs} from "node:util";
import type {ParseArgsConfig} from "node:util";
import type {GeneratePrefixesParameters, PrefixList} from "./src/types";
import fs from "node:fs";
import yaml from "js-yaml";
import {loadYaml} from "./src/utils/yaml";
import {isDefined} from "./src/utils/helpers";
import os from "node:os";
import {version} from "./package.json";

interface CliOption {
    // At least one between short and long is required
    short?: string;
    long?: string;
    type: "boolean" | "string";
    description?: string;
}

interface CliCommand {
    usage: string;
    description: string;
    required?: string[];
    options: CliOption[];
}

type CommandName = "run" | "generate";

// The values of the options of all the commands, by short name
interface CliParams {
    h?: boolean;
    v?: boolean;

    // run
    c?: string;
    t?: boolean;
    M?: boolean;
    d?: string;
    E?: string;

    // generate
    o: string; // Always set for this command, since it is required
    a?: string;
    e?: string;
    p?: string;
    l?: string;
    i?: boolean;
    s?: string;
    m?: boolean;
    g?: string;
    A?: boolean;
    D?: boolean;
    H?: boolean;
    u?: boolean;
    n?: boolean;
    pf?: string;
}

const commonOptions: CliOption[] = [
    {short: "h", long: "help", type: "boolean", description: "Show help"},
    {short: "v", long: "version", type: "boolean", description: "Show version number"}
];

// Options without a description are accepted but not shown in the help
const commands: Record<CommandName, CliCommand> = {
    run: {
        usage: "bgpalerter [options]",
        description: "Run BGPalerter (default)",
        options: [
            ...commonOptions,
            {short: "c", long: "config", type: "string", description: "Config file to load"},
            {short: "t", long: "test", type: "boolean", description: "Test the configuration with fake BGP updates"},
            {short: "M", long: "skip-memory-check", type: "boolean", description: "Skip memory check"},
            {
                short: "d",
                long: "data-volume",
                type: "string",
                description: "A directory where configuration and data is persisted"
            },
            {short: "E", type: "string"}
        ]
    },
    generate: {
        usage: "bgpalerter generate [options]",
        description: "Generate prefixes to monitor",
        required: ["o"],
        options: [
            ...commonOptions,
            {short: "o", long: "output", type: "string", description: "Write to file"},
            {short: "a", long: "asn", type: "string", description: "AS number to monitor"},
            {short: "e", long: "exclude", type: "string", description: "Comma-separated list of prefixes to exclude"},
            {short: "p", long: "prefixes", type: "string", description: "Comma-separated list of prefixes to include"},
            {
                short: "l",
                long: "prefixes-file",
                type: "string",
                description: "File containing the prefixes to include in the monitoring. One prefix for each line"
            },
            {short: "i", long: "ignore-delegated", type: "boolean", description: "Ignore delegated prefixes"},
            {
                short: "s",
                long: "monitor-as",
                type: "string",
                description: "List of monitored ASes to be added for generic monitoring in options.monitorASns."
            },
            {
                short: "m",
                long: "monitor-as-origin",
                type: "boolean",
                description: "Automatically generate list of monitored ASes (options.monitorASns) from prefix origins."
            },
            {
                short: "g",
                long: "group",
                type: "string",
                description: "Define a user group for all the generated rules."
            },
            {
                short: "A",
                long: "append",
                type: "boolean",
                description: "Append the new configuration to the previous one."
            },
            {short: "D", long: "debug", type: "boolean", description: "Provide verbose output for debugging"},
            {
                short: "H",
                long: "historical",
                type: "boolean",
                description:
                    "Use historical visibility data for generating prefix list (prefixes visible in the last week)."
            },
            {
                short: "u",
                long: "upstreams",
                type: "boolean",
                description: "Detect a list of allowed upstream ASes and enable detection of new left-side ASes"
            },
            {
                short: "n",
                long: "downstreams",
                type: "boolean",
                description: "Detect a list of allowed downstream ASes and enable detection of new right-side ASes."
            },
            {long: "pf", type: "string"}
        ]
    }
};

const getHelp = (commandName: CommandName) => {
    const {usage, description, options} = commands[commandName];
    const visible = options
        .filter(i => i.description)
        .map(i => ({
            flags: [i.short && `-${i.short}`, i.long && `--${i.long}`].filter(Boolean).join(", "),
            description: i.description
        }));
    const width = Math.max(...visible.map(i => i.flags.length)) + 2;

    return [
        `Usage: ${usage}`,
        "",
        description,
        "",
        "Commands:",
        "  bgpalerter           Run BGPalerter (default)",
        "  bgpalerter generate  Generate prefixes to monitor",
        "",
        "Options:",
        ...visible.map(i => `  ${i.flags.padEnd(width)}${i.description}`),
        "",
        "Examples:",
        "  bgpalerter generate -a 2914 -o prefixes.yml  Generate prefixes for AS2914",
        "",
        "Copyright (c) 2019, NTT Ltd"
    ].join("\n");
};

const getParseArgsOptions = (cliOptions: CliOption[]) => {
    const options: NonNullable<ParseArgsConfig["options"]> = {};

    for (const {short, long, type} of cliOptions) {
        if (long) {
            options[long] = short ? {type, short} : {type};
        }
        // Also accept the single letter as long option (e.g., --d), as documented
        if (short) {
            options[short] = long ? {type} : {type, short};
        }
    }

    return options;
};

const exitWithUsageError = (commandName: CommandName, error: string): never => {
    console.error(`${getHelp(commandName)}\n\n${error}`);
    process.exit(1);
};

const parseCli = (argv: string[]) => {
    const commandName: CommandName = argv[0] === "generate" ? "generate" : "run";
    const spec = commands[commandName];

    const {values} = parseArgs({
        args: commandName === "generate" ? argv.slice(1) : argv,
        options: getParseArgsOptions(spec.options),
        strict: false,
        allowPositionals: true
    });

    const parsed = {} as CliParams & Record<string, unknown>;
    for (const {short, long, type} of spec.options) {
        const key = short || long || ""; // At least one of them is always defined
        const value = [long, short]
            .filter(isDefined)
            .map(i => values[i])
            .find(isDefined);

        if (type === "string" && value === true) {
            exitWithUsageError(commandName, `Not enough arguments following: ${key}`);
        }
        parsed[key] = value;
    }

    if (parsed.h) {
        console.log(getHelp(commandName));
        process.exit(0);
    }

    if (parsed.v) {
        console.log(version);
        process.exit(0);
    }

    const missing = (spec.required || []).filter(i => parsed[i] === undefined);
    if (missing.length > 0) {
        exitWithUsageError(commandName, `Missing required argument: ${missing.join(", ")}`);
    }

    return {command: commandName, params: parsed};
};

const {command, params} = parseCli(process.argv.slice(2));

switch (command) {
    case "generate": {
        const generatePrefixes: typeof import("./src/generatePrefixesList") = require("./src/generatePrefixesList");
        const debug = Boolean(params.D);
        const historical = Boolean(params.H);
        let prefixes: string[] | null = null;
        let monitoredASes: string[] | boolean = false;
        if (params.pf) {
            throw new Error("The argument --pf has been deprecated. Use -l instead");
        }
        if (params.p && params.l) {
            throw new Error("The argument -p is not compatible with the argument -l");
        }
        if (params.p) {
            prefixes = params.p.split(",");
        } else if (params.l) {
            if (fs.existsSync(params.l)) {
                prefixes = fs
                    .readFileSync(params.l, "utf8")
                    .split(/\r?\n/u)
                    .filter(i => i && true);
            } else {
                throw new Error("The prefix list file (-l) is not readable");
            }
        }

        if (params.s && params.m) {
            throw new Error("You can specify -s or -m, not both");
        }
        if (params.s) {
            monitoredASes = params.s.toString().split(",");
        } else if (params.m) {
            monitoredASes = true;
        }

        const inputParameters: GeneratePrefixesParameters & {outputFile: string} = {
            asnList: params.a ? params.a.toString().split(",") : null,
            outputFile: params.o,
            exclude: params.e ? params.e.toString().split(",") : null,
            excludeDelegated: params.i || false,
            prefixes,
            monitoredASes,
            debug,
            historical,
            group: params.g || null,
            append: Boolean(params.A),
            logger: null,
            upstreams: Boolean(params.u),
            downstreams: Boolean(params.n),
            getCurrentPrefixesList: () => Promise.resolve(loadYaml<PrefixList>(fs.readFileSync(params.o, "utf8")) || {})
        };

        if (!inputParameters.outputFile) {
            throw new Error("Output file not specified");
        }

        generatePrefixes(inputParameters)
            .then(content => {
                fs.writeFileSync(params.o, yaml.dump(content));
                process.exit(0);
            })
            .catch(e => {
                console.log(`Something went wrong ${e}`);
                process.exit(1);
            });

        break;
    }

    default: {
        // Run monitor
        if (!params.M && os.totalmem() < 4294967296) {
            throw new Error("You need 4GB of RAM to run BGPalerter");
        }

        globalThis.DRY_RUN = Boolean(params.t);
        if (globalThis.DRY_RUN) {
            console.log("Testing BGPalerter configuration. WARNING: remove -t option for production monitoring.");
        }
        const Worker = (require("./src/worker") as typeof import("./src/worker")).default;
        module.exports = new Worker({
            configFile: params.c,
            volume: params.d,
            groupFile: params.E
        });
    }
}
