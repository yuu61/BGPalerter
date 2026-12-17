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
import os from "node:os";
import yaml from "js-yaml";
import {version} from "./package.json";
import {loadYaml} from "./src/infrastructure/config/yaml";
import {parseCli} from "./src/presentation/cli/arguments";
import {getGenerateParameters} from "./src/presentation/cli/generateParameters";
import type {PrefixList} from "./src/domain/monitoring/prefixList";

const {command, params} = parseCli(process.argv.slice(2), version);

switch (command) {
    case "generate": {
        const generatePrefixes: typeof import("./src/infrastructure/prefixListGenerator/generatePrefixesList") = require("./src/infrastructure/prefixListGenerator/generatePrefixesList");

        generatePrefixes({
            ...getGenerateParameters(params),
            getCurrentPrefixesList: () => Promise.resolve(loadYaml<PrefixList>(fs.readFileSync(params.o, "utf8")) || {})
        })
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
