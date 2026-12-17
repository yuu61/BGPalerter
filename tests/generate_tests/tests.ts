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

import {expect} from "chai";
import fs from "node:fs";
import yaml from "js-yaml";
import "../helpers/cacheDownloads";
import generatePrefixes from "../../src/infrastructure/prefixListGenerator/generatePrefixesList";
import type {GeneratePrefixesParameters} from "../../src/application/prefixListGenerator";
import type {PrefixList} from "../../src/domain/monitoring/prefixList";

const asyncTimeout = 120000;

globalThis.EXTERNAL_CONFIG_FILE = "tests/generate_tests/config.test.yml";

const readYaml = (file: string) => yaml.load(fs.readFileSync(file, "utf8")) as PrefixList;

const generate = async (parameters: GeneratePrefixesParameters) => {
    const asns = ["3333"];
    const prefixList = await generatePrefixes({
        asnList: asns,
        exclude: [],
        excludeDelegated: true,
        prefixes: null,
        monitoredASes: asns,
        debug: false,
        historical: true,
        group: null,
        append: false,
        logger: () => null,
        ...parameters
    });

    return yaml.load(yaml.dump(prefixList)) as PrefixList; // As if it was saved and loaded again
};

describe("Prefix List", () => {
    it("generate file - default group - exclude 1 prefix", async () => {
        const expected = readYaml("tests/generate_tests/prefixes.final.default.yml");
        const result = await generate({exclude: ["2001:67c:2e8::/48"]});

        expect(result).to.have.keys(Object.keys(expected));
        expect(result).to.containSubset(expected);
    }).timeout(asyncTimeout);

    it("generate file - specific group - no exclude", async () => {
        const expected = readYaml("tests/generate_tests/prefixes.final.group.yml");
        const result = await generate({group: "test"});

        expect(result).to.have.keys(Object.keys(expected));
        expect(result).to.containSubset(expected);
    }).timeout(asyncTimeout);

    it("generate file - append - no exclude", async () => {
        const expected = readYaml("tests/generate_tests/prefixes.final.append.yml");
        const result = await generate({
            group: "test",
            append: true,
            getCurrentPrefixesList: () => Promise.resolve(readYaml("tests/generate_tests/prefixes.initial.append.yml"))
        });

        expect(result).to.have.keys(Object.keys(expected));
        expect(result).to.containSubset(expected);
    }).timeout(asyncTimeout);
});
