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
const dgram = require("dgram");
const fs = require("fs");
const http = require("http");
const {WebSocketServer} = require("ws");
const eventually = require("./helpers/eventually");
const expect = chai.expect;
const volume = "volumetests/failures/";
const asyncTimeout = 20000;

global.EXTERNAL_DELAY_TEST = 200;

const PubSub = require("../src/utils/pubSub").default;

const getEnv = config => {
    const errors = [];

    return {
        errors,
        config: {
            environment: "test",
            volume: "",
            connectors: [],
            monitors: [],
            reports: [],
            ...config
        },
        logger: {
            log: ({level, message}) => {
                if (level === "error") {
                    errors.push(message.message || message);
                }
            }
        },
        pubSub: new PubSub(),
        clientId: "test",
        version: "0.0.1"
    };
};

describe("Failures", function () {
    it("the WebSocket server doesn't complete the handshake", async function () {
        const WebSocket = require("../src/utils/WebSocket").default;
        const webSocketServer = new WebSocketServer({noServer: true});
        const server = http.createServer();
        let attempts = 0;

        server.on("upgrade", (request, socket, head) => {
            attempts++;
            if (attempts > 1) {
                // The first attempt doesn't receive any answer
                webSocketServer.handleUpgrade(request, socket, head, () => {});
            }
        });
        await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));

        const client = new WebSocket(`ws://127.0.0.1:${server.address().port}/`, {});
        const errors = [];
        client.connectionDelay = 10;
        client.reconnectSeconds = 100;
        client.openConnectionTimeoutSeconds = 500;
        client.on("error", error => errors.push(error.message));

        const opened = new Promise(resolve => client.on("open", resolve));
        client.connect();
        await opened;

        expect(errors).to.deep.equal(["connection timed out"]);
        expect(attempts).to.equal(2);

        client.disconnect();
        server.close();
    }).timeout(asyncTimeout);

    it("the prefix list is not valid after a change", async function () {
        const InputYml = require("../src/inputs/inputYml").default;

        const writeList = (file, prefixes, asns) => {
            const rules = prefixes.map(
                ([prefix, asn]) => `${prefix}:\n  description: test\n  asn: ${asn}\n  ignoreMorespecifics: false\n`
            );
            const options = `options:\n  monitorASns:\n${asns.map(asn => `    ${asn}:\n      group: default\n`).join("")}`;

            fs.writeFileSync(volume + file, rules.join("") + options);
        };
        fs.mkdirSync(volume, {recursive: true});
        writeList("a.yml", [["192.0.2.0/24", 64496]], [64496]);
        writeList("b.yml", [["198.51.100.0/24", 64497]], [64497]);

        const env = getEnv({volume, monitoredPrefixesFiles: ["a.yml", "b.yml"]});
        const input = new InputYml(env);
        let changes = 0;
        input.onChange(() => changes++);

        const getState = () => ({
            asns: input.getMonitoredASns().map(i => i?.asn.getValue()),
            prefixes: input
                .getMonitoredPrefixes()
                .map(i => i?.prefix)
                .sort(),
            matches: input.getMoreSpecificMatches("192.0.2.0/25").map(i => i.asn.getValue())
        });
        const initialState = {
            asns: [64496, 64497],
            prefixes: ["192.0.2.0/24", "198.51.100.0/24"],
            matches: [64496]
        };

        await eventually(() => expect(changes).to.equal(1));
        expect(getState()).to.deep.equal(initialState);

        const wrongLists = [
            {prefixes: [["192.0.2.0/24", "abc"]], asns: [64496], error: "Not valid AS number"},
            {
                prefixes: [["192.0.2.0/24", 64498]],
                asns: [64498, 64497],
                error: "Duplicate entry for monitored AS 64497"
            },
            {
                prefixes: [
                    ["192.0.2.0/24", 64498],
                    ["198.51.100.0/24", 64498]
                ],
                asns: [64498],
                error: "Duplicate entry for 198.51.100.0/24"
            }
        ];

        for (const {prefixes, asns, error} of wrongLists) {
            env.errors.length = 0;
            writeList("a.yml", prefixes, asns);
            await eventually(() => expect(env.errors).to.deep.equal([error]));
            expect(getState()).to.deep.equal(initialState); // The previous rules are still used
            expect(changes).to.equal(1);
        }

        writeList("a.yml", [["192.0.2.0/24", 64498]], [64498]);
        await eventually(() => expect(changes).to.equal(2));
        expect(getState()).to.deep.equal({
            ...initialState,
            asns: [64498, 64497],
            matches: [64498]
        });

        // The other files are watched too
        writeList(
            "b.yml",
            [
                ["198.51.100.0/24", 64497],
                ["203.0.113.0/24", 64497]
            ],
            [64499]
        );
        await eventually(() => expect(changes).to.equal(3));
        expect(getState()).to.deep.equal({
            asns: [64498, 64499],
            prefixes: ["192.0.2.0/24", "198.51.100.0/24", "203.0.113.0/24"],
            matches: [64498]
        });

        input.stopWatching();
        writeList("a.yml", [["192.0.2.0/24", 64496]], [64496]);
        writeList("b.yml", [["198.51.100.0/24", 64497]], [64497]);
        await new Promise(resolve => setTimeout(resolve, 1000));
        expect(changes).to.equal(3);
    }).timeout(asyncTimeout);

    for (const [file, error] of [
        [
            "reportEmail",
            "In notifiedEmails, for reportEmail, a group named 'default' is required for communications to the admin."
        ],
        ["reportWebex", "Webex is not enabled: no default group defined"],
        ["reportAlerta", "Alerta is not enabled: no default group defined"]
    ]) {
        it(`${file} has no contacts`, function () {
            const Consumer = require("../src/consumer").default;
            const Report = require("../src/reports/report").default;
            const received = [];

            class NextReport extends Report {
                report = (channel, content) => received.push(content.message);
            }

            const channels = ["hijack"];
            const env = getEnv({
                reports: [
                    {class: require(`../src/reports/${file}`).default, channels, params: {}},
                    {class: NextReport, channels, params: {}}
                ]
            });
            const consumer = new Consumer(env, {});

            expect(env.errors).to.deep.equal([error]);
            expect(consumer.reports.map(i => i.enabled)).to.deep.equal([false, true]);

            env.pubSub.publish("hijack", {message: "test", data: []});
            expect(received).to.deep.equal(["test"]);
        });
    }

    it("a monitor and a report cannot be created", async function () {
        const Consumer = require("../src/consumer").default;
        const Monitor = require("../src/monitors/monitor").default;
        const MonitorVisibility = require("../src/monitors/monitorVisibility").default;
        const Report = require("../src/reports/report").default;
        const monitored = [];
        const received = [];

        class NextMonitor extends Monitor {
            filter = () => true;
            monitor = message => Promise.resolve(monitored.push(message));
        }

        class WrongReport {
            constructor() {
                throw new Error("wrong report");
            }
        }

        class NextReport extends Report {
            report = (channel, content) => received.push(content.message);
        }

        const env = getEnv({
            connectors: [{name: "tes", class: {transform: message => [message]}}],
            monitors: [
                {class: MonitorVisibility, name: "wrong", channel: "visibility", params: {threshold: 10}},
                {class: NextMonitor, name: "next", channel: "hijack", params: {}}
            ],
            reports: [
                {class: WrongReport, channels: ["hijack"], params: {}},
                {class: NextReport, channels: ["hijack"], params: {}}
            ]
        });
        const input = {onChange: () => null, getMonitoredPrefixes: () => []};
        const consumer = new Consumer(env, input);

        expect(env.errors).to.deep.equal([
            "The parameter threshold has been replaced by thresholdMinPeers and it will be soon deprecated.",
            "wrong report"
        ]);
        expect(consumer.monitors.map(i => i.name)).to.deep.equal(["next"]);
        expect(consumer.reports.length).to.equal(1);

        env.pubSub.publish("data", [{connector: "tes", message: "test"}]);
        expect(monitored).to.deep.equal(["test"]);

        env.pubSub.publish("hijack", {message: "test", data: []});
        expect(received).to.deep.equal(["test"]);
        expect(env.errors.length).to.equal(2);
    });

    it("reportSyslog has no default template", async function () {
        const ReportSyslog = require("../src/reports/reportSyslog").default;
        const server = dgram.createSocket("udp4");
        const received = [];

        server.on("message", message => received.push(message.toString()));
        await new Promise(resolve => server.bind(0, "127.0.0.1", resolve));

        const env = getEnv();
        const report = new ReportSyslog(
            ["hijack", "software-update"],
            {
                host: "127.0.0.1",
                port: server.address().port,
                transport: "udp",
                templates: {hijack: "hijack template: ${summary}"}
            },
            env
        );
        const getContent = message => ({message, data: [{matchedRule: {}, matchedMessage: {}}]});

        env.pubSub.publish("software-update", getContent("new version"));
        await eventually(() => expect(received.length).to.equal(1), 3000);
        expect(received[0]).to.contain("new version");

        // In case of other errors, the process is not stopped and the error is logged
        report.parseTemplate = () => {
            throw new Error("wrong template");
        };
        env.pubSub.publish("software-update", getContent("new version"));
        await eventually(() => expect(env.errors).to.deep.equal(["Syslog: Error: wrong template"]), 3000);

        report.client.close();
        server.close();
    }).timeout(asyncTimeout);

    it("a report fails asynchronously", async function () {
        const pubSub = new PubSub();
        const log = console.log;
        const logged = [];
        console.log = message => logged.push(message);

        try {
            // Without handling the error, the process would be stopped
            pubSub.subscribe("hijack", () => Promise.reject(new Error("asynchronous error")));
            pubSub.publish("hijack", {});
            await new Promise(resolve => setTimeout(resolve, 50));
        } finally {
            console.log = log;
        }

        expect(logged.map(i => i.message)).to.deep.equal(["asynchronous error"]);
    });
});
