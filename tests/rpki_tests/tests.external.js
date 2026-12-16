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

const chai = require("chai");
const chaiSubset = require("chai-subset");
const fs = require("node:fs");
const {expect} = chai;
const asyncTimeout = 200000;
chai.use(chaiSubset);

globalThis.EXTERNAL_CONFIG_FILE = "tests/rpki_tests/config.rpki.test.external.yml";
globalThis.EXTERNAL_DELAY_TEST = 200;

fs.copyFileSync("tests/rpki_tests/vrp.wrong.json", "tests/rpki_tests/vrp.json");

const worker = require("../../index");
const {pubSub} = worker;
const {rpki} = require("../../src/env");
const eventually = require("../helpers/eventually");
const {collectAlerts, waitForAlerts} = require("../helpers/alerts");

describe("RPKI monitoring external", () => {
    it("external connector", async () => {
        const expectedData = {
            "a82_112_100_0_24-2914-false": {
                id: "a82_112_100_0_24-2914-false",
                origin: "roa-monitor",
                affected: "82.112.100.0/24",
                message:
                    "The route 82.112.100.0/24 announced by AS2914 is not RPKI valid. Valid ROAs: 82.112.100.0/24|AS1234|maxLength:24"
            }
        };

        //Test rpki watch file reloading
        fs.copyFileSync("tests/rpki_tests/vrp.correct.json", "tests/rpki_tests/vrp.json");

        const correctVrps = JSON.parse(fs.readFileSync("tests/rpki_tests/vrp.correct.json", "utf8"));
        await eventually(() => expect(rpki.getVRPs().length).to.equal(correctVrps.length)); // Wait that the watcher realizes the file changed

        const alerts = collectAlerts(pubSub, "roa");
        pubSub.publish("test-type", "rpki");

        const received = await waitForAlerts(alerts, Object.keys(expectedData), asyncTimeout - 10000);
        expect(received).to.have.keys(Object.keys(expectedData));
        expect(received).to.containSubset(expectedData);
        fs.unlinkSync("tests/rpki_tests/vrp.json");
    }).timeout(asyncTimeout);
});
