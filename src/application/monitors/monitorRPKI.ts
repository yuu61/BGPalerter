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

import Monitor from "./monitor";
import {deleteExpired, getRouteKey, isRecentlyValid} from "../../domain/rpki/validAnnouncements";
import type {ValidAnnouncements} from "../../domain/rpki/validAnnouncements";
import type {MonitorParams} from "./monitor";
import type {Metadata, Vrp} from "rpki-validator";
import type {Input} from "../ports/input";
import type {RpkiResult} from "../../domain/rpki/rpkiResult";
import type {Alert, MatchedRule} from "../../domain/alerting/alert";
import type {Announcement} from "../../domain/bgp/messages";
import type {Env} from "../environment";
import type {Message} from "../message";
import type {NonEmptyArray} from "../../domain/shared/collections";

interface RpkiExtra {
    rpkiMetadata: Metadata;
    covering: Vrp[] | null;
    valid: boolean | null;
    subType: "rpki-disappear" | "rpki-unknown" | "rpki-invalid";
    roaDisappeared?: boolean;
}

export interface MonitorRPKIParams extends MonitorParams {
    checkUncovered?: boolean;
    checkDisappearing?: boolean;
    cacheValidPrefixesSeconds?: number;
}

export default class MonitorRPKI extends Monitor<Announcement, RpkiExtra> {
    declare params: MonitorRPKIParams;
    declare thresholdMinPeers: number;
    declare cacheValidPrefixesMs: number;
    declare seenRpkiValidAnnouncementsKey: string;
    declare seenRpkiValidAnnouncements: ValidAnnouncements;
    declare seenRpkiValidAnnouncementsTimer?: NodeJS.Timeout | null;
    declare queue: unknown[];

    constructor(name: string, channel: string, params: MonitorRPKIParams, env: Env, input: Input) {
        super(name, channel, params, env, input);

        this.rpki = env.rpki;
        this.cacheValidPrefixesMs = (this.params.cacheValidPrefixesSeconds || 3600 * 24 * 7) * 1000;
        this.input.onChange(() => {
            this.updateMonitoredResources();
        });

        this.thresholdMinPeers = this.params.thresholdMinPeers ?? 1;
        this.seenRpkiValidAnnouncementsKey = "seen-rpki-valid-announcements";
        this.seenRpkiValidAnnouncements = {};

        this.storage // Reload the previously discovered ROAs (needed to alert in case of disappearing ROAs)
            .get<typeof this.seenRpkiValidAnnouncements>(this.seenRpkiValidAnnouncementsKey)
            .then(prefixes => {
                this.seenRpkiValidAnnouncements = prefixes || {};
            })
            .catch(error => {
                this.logger.log({
                    level: "error",
                    message: error
                });
            });

        this.queue = [];
    }

    override updateMonitoredResources = () => {
        this.monitored = this.input.getMonitoredASns();
    };

    override filter = (message: Message): message is Announcement => message.type === "announcement";

    override squashAlerts = (alerts: NonEmptyArray<Alert<Announcement, RpkiExtra>>) => {
        const peers = this.getPeers(alerts);

        if (peers >= this.thresholdMinPeers) {
            const {matchedMessage: message, extra} = alerts[0];

            if (extra.roaDisappeared && this.params.checkDisappearing) {
                return `The route ${message.prefix} announced by ${message.originAS} is no longer covered by a ROA`;
            }
            if (extra.valid === null && this.params.checkUncovered) {
                return `The route ${message.prefix} announced by ${message.originAS} is not covered by a ROA`;
            }
            if (extra.valid === false) {
                const covering = (extra.covering || []).map(i => `${i.prefix}|AS${i.asn}|maxLength:${i.maxLength}`);
                const coveringString = covering.length > 0 ? `. Valid ROAs: ${covering.join(", ")}` : "";

                return `The route ${message.prefix} announced by ${message.originAS} is not RPKI valid${coveringString}`;
            }
        }

        return false;
    };

    _storeValidAnnouncements = () => {
        deleteExpired(this.seenRpkiValidAnnouncements, this.cacheValidPrefixesMs, Date.now());
        this.storage.set(this.seenRpkiValidAnnouncementsKey, this.seenRpkiValidAnnouncements).catch(error => {
            this.logger.log({
                level: "error",
                message: error
            });
        });
    };

    _isRecentlySeenValid = (cacheKey: string): boolean =>
        isRecentlyValid(this.seenRpkiValidAnnouncements, cacheKey, this.cacheValidPrefixesMs, Date.now());

    _validate = (result: RpkiResult, message: Announcement, matchedRule: MatchedRule) => {
        const {prefix, valid} = result;
        if (result.notValidated || this.rpki.getStatus().stale) {
            return;
        }

        const rpkiMetadata = this.rpki.getMetadata();
        const cacheKey = getRouteKey(result);
        const key = `${cacheKey}-${valid}`;

        if (valid) {
            // Refresh dictionary
            this.seenRpkiValidAnnouncements[cacheKey] = {
                date: Date.now(),
                rpkiValid: true
            };

            // Store dictionary. A running timer is not restarted: with continuous announcements, nothing would be stored
            this.seenRpkiValidAnnouncementsTimer ??= setTimeout(() => {
                this.seenRpkiValidAnnouncementsTimer = null;
                this._storeValidAnnouncements();
            }, globalThis.EXTERNAL_DELAY_TEST || 5000);
        } else if (valid === false) {
            this.publishAlert(key, prefix, matchedRule, message, {
                rpkiMetadata,
                covering: result.covering,
                valid,
                subType: "rpki-invalid"
            });
        } else if (this._isRecentlySeenValid(cacheKey)) {
            this.publishAlert(key, prefix, matchedRule, message, {
                rpkiMetadata,
                covering: null,
                valid: null,
                roaDisappeared: true,
                subType: "rpki-disappear"
            });
        } else if (this.params.checkUncovered) {
            this.publishAlert(key, prefix, matchedRule, message, {
                rpkiMetadata,
                covering: null,
                valid: null,
                subType: "rpki-unknown"
            });
        }
    };

    validate = (message: Announcement, matchedRule: MatchedRule) => {
        this.rpki.addToValidationQueue(message, matchedRule, this._validate);
    };

    override monitor = (message: Announcement) => {
        try {
            const {originAS, prefix} = message;
            const matchedPrefixRules = this.getMoreSpecificMatches(prefix, false, true);

            for (const {matched, included} of matchedPrefixRules) {
                // There is a prefix match, not excluded in any way
                if (included && !matched.ignore) {
                    this.validate(message, matched);
                }
            }

            if (matchedPrefixRules.length === 0) {
                const matchedASRule = this.getMonitoredAsMatch(originAS); // Try AS match
                if (matchedASRule) {
                    this.validate(message, matchedASRule);
                }
            }
        } catch (error) {
            this.logger.log({
                level: "error",
                message: error
            });
        }

        return Promise.resolve(true);
    };
}
