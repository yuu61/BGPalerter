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
const dgram = require("node:dgram");
const fs = require("node:fs");
const http = require("node:http");
const {setTimeout: sleep} = require("node:timers/promises");
const batchPromises = require("batch-promises");
const {WebSocketServer} = require("ws");
const eventually = require("./helpers/eventually");
const {expect} = chai;
const volume = "volumetests/failures/";
const asyncTimeout = 20000;

globalThis.EXTERNAL_DELAY_TEST = 200;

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

describe("Failures", () => {
    it("the WebSocket server doesn't complete the handshake", async () => {
        const WebSocket = require("../src/utils/WebSocket").default;
        const webSocketServer = new WebSocketServer({noServer: true});
        const server = http.createServer();
        let attempts = 0;

        server.on("upgrade", (request, socket, head) => {
            attempts += 1;
            if (attempts > 1) {
                // The first attempt doesn't receive any answer
                webSocketServer.handleUpgrade(request, socket, head, accepted => accepted.resume());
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

    it("the WebSocket server closes the connections", async () => {
        const WebSocket = require("../src/utils/WebSocket").default;
        const webSocketServer = new WebSocketServer({noServer: true});
        const server = http.createServer();
        let attempts = 0;
        let open = 0;

        server.on("upgrade", (request, socket, head) => {
            attempts += 1;
            open += 1;
            socket.on("close", () => {
                open -= 1;
            });

            if (attempts === 2) {
                socket.destroy(); // Closed before the end of the handshake
            } else {
                webSocketServer.handleUpgrade(request, socket, head, accepted => {
                    if (attempts < 5) {
                        accepted.close();
                    }
                });
            }
        });
        await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));

        const client = new WebSocket(`ws://127.0.0.1:${server.address().port}/`, {});
        const events = [];
        client.connectionDelay = 10;
        client.reconnectSeconds = 100;
        for (const event of ["open", "close"]) {
            client.on(event, () => events.push(event));
        }

        client.connect();
        await eventually(() => expect(attempts).to.equal(5));
        await sleep(500);

        expect(attempts).to.equal(5); // The last connection is not closed
        expect(open).to.equal(1);
        expect(events).to.deep.equal(["open", "close", "close", "open", "close", "open", "close", "open"]);

        // It is closed on purpose, so there are no other attempts
        client.disconnect();
        await sleep(500);
        expect(attempts).to.equal(5);
        expect(open).to.equal(0);

        server.close();
    }).timeout(asyncTimeout);

    it("RIS provides more than one next hop", () => {
        const ConnectorRIS = require("../src/connectors/connectorRIS").default;
        const getNextHops = nextHop =>
            ConnectorRIS.transform({
                type: "ris_message",
                data: {
                    timestamp: 1,
                    peer: "2001:db8::2",
                    peer_asn: "64496",
                    path: [64496, 64497],
                    announcements: [{next_hop: nextHop, prefixes: ["2001:db8:1::/48"]}]
                }
            }).map(i => i.nextHop);

        expect(getNextHops("192.0.2.1")).to.deep.equal(["192.0.2.1"]);
        expect(getNextHops("2001:db8::1")).to.deep.equal(["2001:db8::1"]);
        expect(getNextHops("2001:db8::1,fe80::1")).to.deep.equal(["2001:db8::1"]);

        for (const nextHop of ["", "abc", null, undefined]) {
            expect(getNextHops(nextHop)).to.deep.equal([]);
        }
    });

    it("the prefix list is not valid after a change", async () => {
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
        input.onChange(() => {
            changes += 1;
        });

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

        await batchPromises(1, wrongLists, async ({prefixes, asns, error}) => {
            env.errors.length = 0;
            writeList("a.yml", prefixes, asns);
            await eventually(() => expect(env.errors).to.deep.equal([error]));
            expect(getState()).to.deep.equal(initialState); // The previous rules are still used
            expect(changes).to.equal(1);
        });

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
        await sleep(1000);
        expect(changes).to.equal(3);
    }).timeout(asyncTimeout);

    it("a neighbor is not written as a list", async () => {
        const InputYml = require("../src/inputs/inputYml").default;
        const getNeighbors = value => {
            const input = new InputYml(getEnv({volume, monitoredPrefixesFiles: ["neighbors.yml"]}));
            fs.writeFileSync(
                `${volume}neighbors.yml`,
                `options:\n  monitorASns:\n    64496:\n      group: default\n      upstreams: ${value}\n`
            );

            return input
                .loadPrefixes()
                .then(() => input.getMonitoredASns().map(({upstreams}) => upstreams?.numbers))
                .finally(input.stopWatching);
        };
        fs.mkdirSync(volume, {recursive: true});

        expect(await getNeighbors("[64497, 64498]")).to.deep.equal([[64497, 64498]]);
        expect(await getNeighbors("64497")).to.deep.equal([[64497]]);
        expect(await getNeighbors("'64497'")).to.deep.equal([[64497]]);

        // There are no neighbors, so any neighbor triggers an alert
        expect(await getNeighbors("")).to.deep.equal([undefined]);
        expect(await getNeighbors("[]")).to.deep.equal([undefined]);

        const input = new InputYml(getEnv({volume, monitoredPrefixesFiles: ["neighbors.yml"]}));
        for (const upstreams of [true, false, {a: 1}, ["x"]]) {
            expect(() => input.validate({options: {monitorASns: {64496: {group: "default", upstreams}}}})).to.throw(
                "One of the upstream ASes provided for AS64496 is not valid"
            );
        }
        await input.loadPrefixes();
        input.stopWatching();
    });

    it("the path rules are not valid", () => {
        const InputYml = require("../src/inputs/inputYml").default;
        const validate = path => {
            const env = getEnv({volume, monitoredPrefixesFiles: ["path.yml"]});
            const input = new InputYml(env);
            input.loadPrefixes = () => Promise.resolve(); // Only the validation is needed
            input.validate({"192.0.2.0/24": {description: "test", asn: 64496, ignoreMorespecifics: false, path}});

            return env.errors;
        };
        const rule = {match: ".*64496$", matchDescription: "test"};

        for (const path of [undefined, null, [], rule, [rule, rule]]) {
            expect(validate(path)).to.deep.equal([]);
        }

        expect(validate({...rule, match: "("})).to.deep.equal([
            "Not valid Path regex ( in the path rules of: 192.0.2.0/24"
        ]);

        for (const path of [".*64496$", [".*64496$"], 24, true, [null], [[rule]]]) {
            expect(() => validate(path)).to.throw("Not a valid path value for: 192.0.2.0/24");
        }
    });

    for (const [file, error] of [
        [
            "reportEmail",
            "In notifiedEmails, for reportEmail, a group named 'default' is required for communications to the admin."
        ],
        ["reportWebex", "Webex is not enabled: no default group defined"],
        ["reportAlerta", "Alerta is not enabled: no default group defined"]
    ]) {
        it(`${file} has no contacts`, () => {
            const Consumer = require("../src/consumer").default;
            const Report = require("../src/reports/report").default;
            const received = [];

            class NextReport extends Report {
                report = (_channel, content) => received.push(content.message);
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

    it("a monitor and a report cannot be created", () => {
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
            report = (_channel, content) => received.push(content.message);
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

    it("the alerts and the RPKI valid announcements are continuous", async () => {
        const {AS} = require("../src/model");
        const Monitor = require("../src/monitors/monitor").default;
        const MonitorRPKI = require("../src/monitors/monitorRPKI").default;
        const stored = {};
        const env = getEnv({persistStatus: true, notificationIntervalSeconds: 60});
        env.storage = {
            get: () => Promise.resolve({}),
            set: (key, value) => {
                stored[key] = Object.keys(value.sent || value);
                return Promise.resolve();
            }
        };
        env.rpki = {getStatus: () => ({stale: false}), getMetadata: () => ({})};
        const input = {onChange: () => null};

        class AnyMonitor extends Monitor {
            squashAlerts = () => "test";
        }

        const monitor = new AnyMonitor("any", "hijack", {}, env, input);
        const monitorRPKI = new MonitorRPKI("rpki", "rpki", {}, env, input);
        const origin = new AS(64496);
        await sleep(10);

        // The interval is shorter than the delay before storing the data
        await batchPromises(1, [...new Array(10).keys()], async i => {
            const prefix = `192.0.2.${i}/32`;
            monitor.publishAlert(`alert-${i}`, 64496, {}, {}, {});
            monitorRPKI._validate({prefix, origin, valid: true}, {prefix, originAS: origin}, {});
            await sleep(globalThis.EXTERNAL_DELAY_TEST / 4);
        });

        expect(stored["status-any"]).to.include("alert-0");
        expect(stored["seen-rpki-valid-announcements"]).to.include("a192_0_2_0_32-64496");

        // Also the last ones are stored
        await sleep(globalThis.EXTERNAL_DELAY_TEST * 1.5);
        expect(stored["status-any"].length).to.equal(10);
        expect(stored["seen-rpki-valid-announcements"].length).to.equal(10);
        expect(env.errors).to.deep.equal([]);
    }).timeout(asyncTimeout);

    it("the VRP list is refreshed too often", async () => {
        const RpkiValidator = require("rpki-validator");
        const RpkiUtils = require("../src/utils/rpkiUtils").default;
        const url = "http://127.0.0.1:1/";
        const getMinutes = params => {
            const env = getEnv({rpki: params});
            const {refreshVrpListMinutes} = new RpkiUtils(env).params;

            return {minutes: refreshVrpListMinutes, errors: env.errors};
        };
        // The limits are not exposed by rpki-validator, so here they are compared with its answers
        const isAccepted = async (connector, minutes) => {
            const validator = new RpkiValidator({connector, url, defaultRpkiApi: null, axios: () => Promise.reject()});
            const error = await validator.preCache(minutes).catch(reason => reason);
            validator.destroy();

            return !String(error?.message).includes("at most once every");
        };
        const {fetch} = globalThis;
        globalThis.fetch = () => Promise.reject(new Error("no network"));

        try {
            const limits = await batchPromises(1, [...RpkiValidator.providers, "api"], async vrpProvider => {
                const params = vrpProvider === "api" ? {url} : {vrpProvider};
                const {minutes, errors} = getMinutes(params);

                expect(errors).to.deep.equal([]);
                expect(await isAccepted(vrpProvider, minutes)).to.equal(true);

                // Zero is the same as a missing value
                const tooLow = minutes - 1;
                const error = `The specified refreshVrpListMinutes is too low for ${vrpProvider} (${minutes} minutes will be used).`;

                expect(await isAccepted(vrpProvider, tooLow)).to.equal(tooLow === 0);
                expect(getMinutes({...params, refreshVrpListMinutes: tooLow})).to.deep.equal({
                    minutes,
                    errors: tooLow === 0 ? [] : [error]
                });
                expect(getMinutes({...params, refreshVrpListMinutes: 30})).to.deep.equal({minutes: 30, errors: []});

                return [vrpProvider, minutes];
            });

            expect(Object.fromEntries(limits)).to.include({rpkiclient: 5, cloudflare: 20, api: 1});
        } finally {
            globalThis.fetch = fetch;
        }
    }).timeout(asyncTimeout);

    it("the VRP list cannot be downloaded at boot", async () => {
        const {AS, Path} = require("../src/model");
        const MonitorHijack = require("../src/monitors/monitorHijack").default;
        const MonitorRPKI = require("../src/monitors/monitorRPKI").default;
        const RpkiUtils = require("../src/utils/rpkiUtils").default;
        const roas = [64496, 64497].map(asn => ({asn, prefix: "192.0.2.0/24", maxLength: 32, ta: "ripe"}));
        const body = JSON.stringify({metadata: {buildtime: new Date().toISOString()}, roas});
        const headers = {"content-type": "application/json"};
        const received = [];
        const {fetch} = globalThis;
        globalThis.fetch = () => Promise.reject(new Error("no network"));

        const env = getEnv({rpki: {vrpProvider: "rpkiclient", refreshVrpListMinutes: 15}});
        env.storage = {get: () => Promise.resolve({}), set: () => Promise.resolve()};
        env.rpki = new RpkiUtils(env);
        env.rpki._retryDelayMinutes = 0.01;

        const getRule = prefix => ({
            prefix,
            asn: new AS(64496),
            description: "test",
            group: ["default"],
            includeMonitors: [],
            excludeMonitors: []
        });
        const input = {
            onChange: () => null,
            getMonitoredPrefixes: () => [],
            getMonitoredASns: () => [],
            getMoreSpecificMatches: prefix => [getRule(prefix)]
        };
        const monitors = [
            new MonitorHijack("hijack", "hijack", {thresholdMinPeers: 1}, env, input),
            new MonitorRPKI("rpki", "rpki", {checkUncovered: true, checkDisappearing: true}, env, input)
        ];
        for (const channel of ["hijack", "rpki"]) {
            env.pubSub.subscribe(channel, ({id}) => received.push(`${channel} ${id}`));
        }

        // Each AS announces the prefix: the owner, another AS with a ROA, and one without it
        const announce = async prefix => {
            received.length = 0;
            for (const asn of [64496, 64497, 64498]) {
                const originAS = new AS(asn);
                const message = {
                    type: "announcement",
                    prefix,
                    peer: "198.51.100.1",
                    path: new Path([originAS]),
                    originAS
                };
                for (const monitor of monitors) {
                    monitor.monitor(message);
                }
            }
            await eventually(() => expect(received).to.include(`hijack 64498-${prefix}`));
            await sleep(100);

            return [...received];
        };

        try {
            // The hijacks are reported, but without false RPKI alerts
            expect(await announce("192.0.2.1/32")).to.have.members([
                "hijack 64497-192.0.2.1/32",
                "hijack 64498-192.0.2.1/32"
            ]);
            expect(env.rpki.getStatus()).to.deep.equal({data: false, stale: false, provider: "rpkiclient"});
            expect(env.errors[0]).to.equal("The VRP list cannot be downloaded.");

            // It is downloaded without waiting for the next refresh
            globalThis.fetch = () => Promise.resolve(new Response(body, {headers}));
            await eventually(() => expect(env.rpki.getStatus().data).to.equal(true));
            env.errors.length = 0;

            expect(await announce("192.0.2.2/32")).to.have.members([
                "hijack 64498-192.0.2.2/32",
                "rpki a192_0_2_2_32-64498-false"
            ]);

            // If a refresh fails, rpki-validator returns false and keeps the previous list
            env.rpki.rpki.preCache = () => Promise.resolve(false);
            expect(await announce("192.0.2.3/32")).to.have.members([
                "hijack 64498-192.0.2.3/32",
                "rpki a192_0_2_3_32-64498-false"
            ]);
            expect(env.rpki.getStatus().data).to.equal(true);

            // Only the announcement that cannot be validated is affected
            const {validate} = env.rpki.rpki;
            env.rpki.rpki.validate = (prefix, origin, verbose) =>
                origin === 64497 ? Promise.reject(new Error("wrong item")) : validate(prefix, origin, verbose);
            expect(await announce("192.0.2.4/32")).to.have.members([
                "hijack 64497-192.0.2.4/32",
                "hijack 64498-192.0.2.4/32",
                "rpki a192_0_2_4_32-64498-false"
            ]);
            expect(env.errors).to.deep.equal(["RPKI validation failed due to: Error: wrong item"]);
        } finally {
            globalThis.fetch = fetch;
        }
    }).timeout(asyncTimeout);

    it("the host of the REST API is not specified", async () => {
        const net = require("node:net");
        const RestApi = require("../src/utils/restApi").default;
        const {listen} = net.Server.prototype;
        const servers = [];
        net.Server.prototype.listen = function (...params) {
            servers.push(this);

            return listen.apply(this, params);
        };
        const getAddress = async params => {
            RestApi._instance = null; // It is a singleton
            await new RestApi(params).addUrl("/test", () => null);

            return servers.at(-1).address().address;
        };
        const {_instance: instance} = RestApi;

        try {
            expect(await getAddress({port: 18011})).to.be.oneOf(["127.0.0.1", "::1"]);
            expect(await getAddress({port: 18012, host: undefined})).to.be.oneOf(["127.0.0.1", "::1"]);
            expect(await getAddress({port: 18013, host: "localhost"})).to.be.oneOf(["127.0.0.1", "::1"]);

            // Public only if explicitly requested
            expect(await getAddress({port: 18014, host: null})).to.be.oneOf(["0.0.0.0", "::"]);
            expect(await getAddress({port: 18015, host: "0.0.0.0"})).to.equal("0.0.0.0");
        } finally {
            net.Server.prototype.listen = listen;
            RestApi._instance = instance;
            for (const server of servers) {
                server.close();
            }
        }
    });

    it("reportSyslog has no default template", async () => {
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
                templates: {hijack: "hijack template"}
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

    it("a report fails asynchronously", async () => {
        const pubSub = new PubSub();
        const {log} = console;
        const logged = [];
        console.log = message => logged.push(message);

        try {
            // Without handling the error, the process would be stopped
            pubSub.subscribe("hijack", () => Promise.reject(new Error("asynchronous error")));
            pubSub.publish("hijack", {});
            await sleep(50);
        } finally {
            console.log = log;
        }

        expect(logged.map(i => i.message)).to.deep.equal(["asynchronous error"]);
    });
});
