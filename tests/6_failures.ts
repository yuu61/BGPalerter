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
import dgram from "node:dgram";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import {setTimeout as sleep} from "node:timers/promises";
import batchPromises from "batch-promises";
import RpkiValidator from "rpki-validator";
import {WebSocketServer} from "ws";
import Consumer from "../src/application/consumer";
import ConnectorRIS from "../src/infrastructure/connectors/connectorRIS";
import InputYml from "../src/infrastructure/inputs/inputYml";
import {AS, Path} from "../src/domain/bgp/asPath";
import Monitor from "../src/application/monitors/monitor";
import MonitorHijack from "../src/application/monitors/monitorHijack";
import MonitorRPKI from "../src/application/monitors/monitorRPKI";
import MonitorVisibility from "../src/application/monitors/monitorVisibility";
import Report from "../src/infrastructure/reports/report";
import ReportAlerta from "../src/infrastructure/reports/reportAlerta";
import ReportEmail from "../src/infrastructure/reports/reportEmail";
import ReportSyslog from "../src/infrastructure/reports/reportSyslog";
import ReportWebex from "../src/infrastructure/reports/reportWebex";
import PubSub from "../src/application/pubSub";
import RestApi from "../src/infrastructure/http/restApi";
import RpkiUtils from "../src/infrastructure/rpki/rpkiUtils";
import WebSocket from "../src/infrastructure/http/WebSocket";
import eventually from "./helpers/eventually";
import type {AddressInfo} from "node:net";
import type Input from "../src/infrastructure/inputs/input";
import type Storage from "../src/application/ports/storage";
import type {RpkiResult} from "../src/domain/rpki/rpkiResult";
import type {RpkiStatus} from "../src/application/ports/rpki";
import type {Env} from "../src/types";
import type {AlertGroup} from "../src/domain/alerting/alert";
import type {Announcement} from "../src/domain/bgp/messages";
import type {ConnectorConstructor, LoadedConfig, LoadedMonitor, LoadedReport} from "../src/application/environment";
import type {Message} from "../src/application/message";
import type {MonitoredPrefix} from "../src/domain/monitoring/monitoredResources";
import type {PathRule} from "../src/domain/monitoring/pathRule";
import type {PrefixList} from "../src/domain/monitoring/prefixList";
import type {RestConfig, RpkiConfig} from "../src/application/configuration";

const volume = "volumetests/failures/";
const asyncTimeout = 20000;
const storeDelay = 200;

globalThis.EXTERNAL_DELAY_TEST = storeDelay;

interface TestEnv extends Env {
    errors: unknown[];
}

// Only what is needed by the tested components
const getEnv = (config?: Partial<LoadedConfig>) => {
    const errors: unknown[] = [];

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
                    errors.push((message as Error).message || message);
                }
            }
        },
        pubSub: new PubSub(),
        clientId: "test",
        version: "0.0.1"
    } as TestEnv;
};

// Only the methods used by the tested components
const mock = <T>(methods: Partial<T>) => methods as T;

const getAddressInfo = (server: net.Server | undefined) => server?.address() as AddressInfo;

describe("Failures", () => {
    it("the WebSocket server doesn't complete the handshake", async () => {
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
        await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));

        const client = new WebSocket(`ws://127.0.0.1:${getAddressInfo(server).port}/`, {});
        const errors: unknown[] = [];
        client.connectionDelay = 10;
        client.reconnectSeconds = 100;
        client.openConnectionTimeoutSeconds = 500;
        client.on("error", (error: {message: unknown}) => errors.push(error.message));

        const opened = new Promise(resolve => client.on("open", resolve));
        client.connect();
        await opened;

        expect(errors).to.deep.equal(["connection timed out"]);
        expect(attempts).to.equal(2);

        client.disconnect();
        server.close();
    }).timeout(asyncTimeout);

    it("the WebSocket server closes the connections", async () => {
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
        await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));

        const client = new WebSocket(`ws://127.0.0.1:${getAddressInfo(server).port}/`, {});
        const events: string[] = [];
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
        const getNextHops = (nextHop: unknown) => {
            const messages = ConnectorRIS.transform({
                type: "ris_message",
                data: {
                    timestamp: 1,
                    peer: "2001:db8::2",
                    peer_asn: "64496",
                    path: [64496, 64497],
                    announcements: [{next_hop: nextHop as string, prefixes: ["2001:db8:1::/48"]}]
                }
            }) as Announcement[];

            return messages.map(i => i.nextHop);
        };

        expect(getNextHops("192.0.2.1")).to.deep.equal(["192.0.2.1"]);
        expect(getNextHops("2001:db8::1")).to.deep.equal(["2001:db8::1"]);
        expect(getNextHops("2001:db8::1,fe80::1")).to.deep.equal(["2001:db8::1"]);

        for (const nextHop of ["", "abc", null, undefined]) {
            expect(getNextHops(nextHop)).to.deep.equal([]);
        }
    });

    it("the prefix list is not valid after a change", async () => {
        const writeList = (file: string, prefixes: [string, number | string][], asns: number[]) => {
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

        const wrongLists: {prefixes: [string, number | string][]; asns: number[]; error: string}[] = [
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
        const getNeighbors = (value: string) => {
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
            const prefixList = {
                options: {monitorASns: {64496: {group: "default", upstreams}}}
            } as unknown as PrefixList;
            expect(() => input.validate(prefixList)).to.throw(
                "One of the upstream ASes provided for AS64496 is not valid"
            );
        }
        await input.loadPrefixes();
        input.stopWatching();
    });

    it("the path rules are not valid", () => {
        const validate = (path: unknown) => {
            const env = getEnv({volume, monitoredPrefixesFiles: ["path.yml"]});
            const input = new InputYml(env);
            input.loadPrefixes = () => Promise.resolve(); // Only the validation is needed
            input.validate({
                "192.0.2.0/24": {
                    description: "test",
                    asn: 64496,
                    ignoreMorespecifics: false,
                    path: path as PathRule
                }
            });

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

    for (const {name, report, error} of [
        {
            name: "reportEmail",
            report: ReportEmail,
            error: "In notifiedEmails, for reportEmail, a group named 'default' is required for communications to the admin."
        },
        {name: "reportWebex", report: ReportWebex, error: "Webex is not enabled: no default group defined"},
        {name: "reportAlerta", report: ReportAlerta, error: "Alerta is not enabled: no default group defined"}
    ]) {
        it(`${name} has no contacts`, () => {
            const received: string[] = [];

            class NextReport extends Report {
                override report = (_channel: string, content: AlertGroup) => received.push(content.message);
            }

            const channels = ["hijack"];
            const env = getEnv({
                reports: [
                    {class: report, channels, params: {}},
                    {class: NextReport, channels, params: {}}
                ] as LoadedReport[]
            });
            const consumer = new Consumer(env, mock<Input>({}));

            expect(env.errors).to.deep.equal([error]);
            expect(consumer.reports.map(i => i.enabled)).to.deep.equal([false, true]);

            env.pubSub.publish("hijack", {message: "test", data: []});
            expect(received).to.deep.equal(["test"]);
        });
    }

    it("a monitor and a report cannot be created", () => {
        const monitored: unknown[] = [];
        const received: string[] = [];

        class NextMonitor extends Monitor {
            override filter = () => true;
            override monitor = (message: Message) => Promise.resolve(monitored.push(message));
        }

        class WrongReport {
            constructor() {
                throw new Error("wrong report");
            }
        }

        class NextReport extends Report {
            override report = (_channel: string, content: AlertGroup) => received.push(content.message);
        }

        const env = getEnv({
            connectors: [{name: "tes", class: mock<ConnectorConstructor>({transform: message => [message]})}],
            monitors: [
                {class: MonitorVisibility, name: "wrong", channel: "visibility", params: {threshold: 10}},
                {class: NextMonitor, name: "next", channel: "hijack", params: {}}
            ] as LoadedMonitor[],
            reports: [
                {class: WrongReport, channels: ["hijack"], params: {}},
                {class: NextReport, channels: ["hijack"], params: {}}
            ] as LoadedReport[]
        });
        const input = mock<Input>({onChange: () => null, getMonitoredPrefixes: () => []});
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
        const stored: Record<string, string[]> = {};
        const env = getEnv({persistStatus: true, notificationIntervalSeconds: 60});
        env.storage = mock<Storage>({
            get: <T>() => Promise.resolve({} as T),
            set: (key, value) => {
                stored[key] = Object.keys((value as {sent?: object}).sent || (value as object));
                return Promise.resolve();
            }
        });
        env.rpki = mock<RpkiUtils>({getStatus: () => ({stale: false}) as RpkiStatus, getMetadata: () => ({})});
        const input = mock<Input>({onChange: () => null});

        class AnyMonitor extends Monitor<unknown> {
            override squashAlerts = () => "test";
        }

        const monitor = new AnyMonitor("any", "hijack", {}, env, input);
        const monitorRPKI = new MonitorRPKI("rpki", "rpki", {}, env, input);
        const origin = new AS(64496);
        await sleep(10);

        // The interval is shorter than the delay before storing the data
        await batchPromises(1, [...new Array(10).keys()], async i => {
            const prefix = `192.0.2.${i}/32`;
            monitor.publishAlert(`alert-${i}`, 64496, {}, {}, {});
            monitorRPKI._validate(
                {prefix, origin, valid: true} as RpkiResult,
                {prefix, originAS: origin} as Announcement,
                {}
            );
            await sleep(storeDelay / 4);
        });

        expect(stored["status-any"]).to.include("alert-0");
        expect(stored["seen-rpki-valid-announcements"]).to.include("a192_0_2_0_32-64496");

        // Also the last ones are stored
        await sleep(storeDelay * 1.5);
        expect(stored["status-any"]).to.have.lengthOf(10);
        expect(stored["seen-rpki-valid-announcements"]).to.have.lengthOf(10);
        expect(env.errors).to.deep.equal([]);
    }).timeout(asyncTimeout);

    it("the VRP list is refreshed too often", async () => {
        const url = "http://127.0.0.1:1/";
        const getMinutes = (params: RpkiConfig) => {
            const env = getEnv({rpki: params});
            const {refreshVrpListMinutes} = new RpkiUtils(env).params;

            return {minutes: refreshVrpListMinutes as number, errors: env.errors};
        };
        // The limits are not exposed by rpki-validator, so here they are compared with its answers
        const isAccepted = async (connector: string, minutes: number) => {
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
        const roas = [64496, 64497].map(asn => ({asn, prefix: "192.0.2.0/24", maxLength: 32, ta: "ripe"}));
        const body = JSON.stringify({metadata: {buildtime: new Date().toISOString()}, roas});
        const headers = {"content-type": "application/json"};
        const received: string[] = [];
        const {fetch} = globalThis;
        globalThis.fetch = () => Promise.reject(new Error("no network"));

        const env = getEnv({rpki: {vrpProvider: "rpkiclient", refreshVrpListMinutes: 15}});
        env.storage = mock<Storage>({get: <T>() => Promise.resolve({} as T), set: () => Promise.resolve()});
        env.rpki = new RpkiUtils(env);
        env.rpki._retryDelayMinutes = 0.01;

        const getRule = (prefix: string) =>
            ({
                prefix,
                asn: new AS(64496),
                description: "test",
                group: ["default"],
                includeMonitors: [],
                excludeMonitors: []
            }) as Partial<MonitoredPrefix> as MonitoredPrefix;
        const input = mock<Input>({
            onChange: () => null,
            getMonitoredPrefixes: () => [],
            getMonitoredASns: () => [],
            getMoreSpecificMatches: (prefix: string) => [getRule(prefix)]
        });
        const monitors = [
            new MonitorHijack("hijack", "hijack", {thresholdMinPeers: 1}, env, input),
            new MonitorRPKI("rpki", "rpki", {checkUncovered: true, checkDisappearing: true}, env, input)
        ];
        for (const channel of ["hijack", "rpki"]) {
            env.pubSub.subscribe(channel, ({id}: AlertGroup) => received.push(`${channel} ${id}`));
        }

        // Each AS announces the prefix: the owner, another AS with a ROA, and one without it
        const announce = async (prefix: string) => {
            received.length = 0;
            for (const asn of [64496, 64497, 64498]) {
                const originAS = new AS(asn);
                const message = {
                    type: "announcement",
                    prefix,
                    peer: "198.51.100.1",
                    path: new Path([originAS]),
                    originAS
                } as Announcement;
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
            env.rpki.rpki.validate = ((prefix: string, origin: string | number, verbose: true) =>
                origin === 64497
                    ? Promise.reject(new Error("wrong item"))
                    : validate(prefix, origin, verbose)) as typeof validate;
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
        const {listen} = net.Server.prototype;
        const servers: net.Server[] = [];
        const singleton: {_instance?: RestApi | null | undefined} = RestApi;
        const {_instance: instance} = singleton;
        net.Server.prototype.listen = function (this: net.Server, ...params: unknown[]) {
            servers.push(this);

            return listen.apply(this, params as Parameters<typeof listen>);
        };
        const getAddress = async (params: RestConfig) => {
            singleton._instance = null;
            await new RestApi(params).addUrl("/test", () => null);

            return getAddressInfo(servers.at(-1)).address;
        };

        try {
            expect(await getAddress({port: 18011})).to.be.oneOf(["127.0.0.1", "::1"]);
            expect(await getAddress({port: 18012, host: undefined})).to.be.oneOf(["127.0.0.1", "::1"]);
            expect(await getAddress({port: 18013, host: "localhost"})).to.be.oneOf(["127.0.0.1", "::1"]);

            // Public only if explicitly requested
            expect(await getAddress({port: 18014, host: null})).to.be.oneOf(["0.0.0.0", "::"]);
            expect(await getAddress({port: 18015, host: "0.0.0.0"})).to.equal("0.0.0.0");
        } finally {
            net.Server.prototype.listen = listen;
            singleton._instance = instance;
            for (const server of servers) {
                server.close();
            }
        }
    });

    it("reportSyslog has no default template", async () => {
        const server = dgram.createSocket("udp4");
        const received: string[] = [];

        server.on("message", message => received.push(message.toString()));
        await new Promise<void>(resolve => server.bind(0, "127.0.0.1", resolve));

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
        const getContent = (message: string) => ({message, data: [{matchedRule: {}, matchedMessage: {}}]});

        env.pubSub.publish("software-update", getContent("new version"));
        await eventually(() => expect(received.length).to.equal(1), 3000);
        expect(received[0]).to.contain("new version");

        // In case of other errors, the process is not stopped and the error is logged
        report.parseTemplate = () => {
            throw new Error("wrong template");
        };
        env.pubSub.publish("software-update", getContent("new version"));
        await eventually(() => expect(env.errors).to.deep.equal(["Syslog: Error: wrong template"]), 3000);

        report.client?.close();
        server.close();
    }).timeout(asyncTimeout);

    it("a report fails asynchronously", async () => {
        const pubSub = new PubSub();
        const {log} = console;
        const logged: Error[] = [];
        console.log = (message: Error) => logged.push(message);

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
