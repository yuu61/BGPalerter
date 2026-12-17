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

import {setTimeout as sleep} from "node:timers/promises";
import {expect} from "chai";
import eventually from "./eventually";
import type PubSub from "../../src/application/pubSub";
import type {AlertGroup} from "../../src/domain/alerting/alert";

const unexpectedAlertsWait = 1000; // Time to detect unexpected alerts: several test messages, fade-off checks, and RPKI validations

/**
 * Returns a list which is filled with the alerts published on the channel.
 */
const collectAlerts = (pubSub: PubSub, channel: string): AlertGroup[] => {
    const alerts: AlertGroup[] = [];
    pubSub.subscribe(channel, alert => alerts.push(JSON.parse(JSON.stringify(alert))));

    return alerts;
};

/**
 * Waits for the alerts with the expected IDs, and returns all the received ones by ID.
 */
const waitForAlerts = async (alerts: AlertGroup[], expectedIds: string[], timeout?: number) => {
    await eventually(() => expect(alerts.map(i => i.id)).to.include.members(expectedIds), timeout);
    await sleep(unexpectedAlertsWait);

    const received = Object.fromEntries(alerts.map(alert => [alert.id, alert]));
    expect(alerts.length, "some alerts are sent more than once").to.equal(Object.keys(received).length);

    for (const alert of alerts) {
        expect(alert).to.contain.keys(["latest", "earliest"]);
    }

    return received;
};

export {collectAlerts, waitForAlerts};
