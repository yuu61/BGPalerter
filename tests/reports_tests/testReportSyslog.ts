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
import Syslogd from "syslogd";
import os from "node:os";
import eventually from "../helpers/eventually";
import type {SyslogMessage} from "syslogd";
import type Worker from "../../src/worker";

const asyncTimeout = 20000;

globalThis.EXTERNAL_VERSION_FOR_TEST = "0.0.1";
globalThis.EXTERNAL_CONFIG_FILE = "tests/reports_tests/config.reports.test.yml";

describe("Reports 1", () => {
    const worker: Worker = require("../../index");
    const {pubSub} = worker;

    it("syslog", async () => {
        const expectedData = [
            "The prefix 165.254.225.0/24 (description 1) has been withdrawn.",
            "The prefix 2001:db8:123::/48 (exact matching test) has been withdrawn.",
            "The prefix 2a00:5884::/32 (alarig fix test) has been withdrawn."
        ];
        const received: SyslogMessage[] = [];

        await new Promise<void>((resolve, reject) => {
            Syslogd(info => received.push(info)).listen(1516, error => (error ? reject(error) : resolve()));
        });
        pubSub.publish("test-type", "visibility");

        await eventually(() => {
            const missing = expectedData.filter(i => !received.some(({msg}) => msg.startsWith(i)));
            expect(missing).to.deep.equal([]);
        });

        for (const {hostname, address} of received) {
            expect(hostname).to.equals(os.hostname());
            expect(address).to.equals("127.0.0.1");
        }
    }).timeout(asyncTimeout);
});
