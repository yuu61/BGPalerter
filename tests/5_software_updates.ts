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
import type Worker from "../src/worker";

const volume = "volumetests/";

globalThis.EXTERNAL_VERSION_FOR_TEST = "0.0.1";
globalThis.EXTERNAL_DELAY_TEST = 200;
globalThis.EXTERNAL_CONFIG_FILE = `${volume}config.test.yml`;

// Prepare test environment
if (!fs.existsSync(volume)) {
    fs.mkdirSync(volume, {recursive: true});
}
fs.copyFileSync("tests/config.test.yml", `${volume}config.test.yml`);
fs.copyFileSync("tests/prefixes.test.yml", `${volume}prefixes.test.yml`);
fs.copyFileSync("tests/groups.test.yml", `${volume}groups.test.yml`);

const worker: Worker = require("../index");

// The check is done 20 seconds after the boot. Subscribe now and verify it in the last test file, so that the other tests run in the meantime.
const softwareUpdate = new Promise(resolve => {
    worker.pubSub.subscribe("software-update", (_message, type) => resolve(type));
});

describe("Software updates check", () => {
    it("new version detected", async () => {
        expect(await softwareUpdate).to.equal("software-update");
    }).timeout(40000);
});
