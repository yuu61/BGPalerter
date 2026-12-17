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

import inquirer from "inquirer";
import type {PrefixListWizard} from "../../application/ports/prefixListWizard";

const prefixListWizard: PrefixListWizard = {
    getParameters: () =>
        inquirer
            .prompt([
                {
                    type: "confirm",
                    name: "continue",
                    message: "The file prefixes.yml cannot be loaded. Do you want to auto-configure BGPalerter?",
                    default: true
                }
            ])
            .then(answer => {
                if (!answer.continue) {
                    throw new Error("Nothing to monitor.");
                }

                return inquirer.prompt([
                    {
                        type: "input",
                        name: "asns",
                        message: "Which Autonomous System(s) you want to monitor? (comma-separated, e.g., 2914,3333)",
                        default: "",
                        validate: value => {
                            const asns = value.split(",").filter(i => i !== "" && !Number.isNaN(Number(i)));
                            return asns.length > 0;
                        }
                    },

                    {
                        type: "confirm",
                        name: "m",
                        message: "Do you want to be notified when your AS is announcing a new prefix?",
                        default: true
                    },

                    {
                        type: "confirm",
                        name: "upstreams",
                        message: "Do you want to be notified when a new upstream AS appears in a BGP path?",
                        default: true
                    },
                    {
                        type: "confirm",
                        name: "downstreams",
                        message: "Do you want to be notified when a new downstream AS appears in a BGP path?",
                        default: true
                    }
                ]);
            })
            .then(nextAnswers => {
                const asns = nextAnswers.asns.split(",");

                return {
                    asnList: asns,
                    exclude: [],
                    excludeDelegated: true,
                    prefixes: null,
                    monitoredASes: nextAnswers.m ? asns : [],
                    debug: false,
                    historical: false,
                    group: null,
                    append: false,
                    logger: null,
                    upstreams: Boolean(nextAnswers.upstreams),
                    downstreams: Boolean(nextAnswers.downstreams)
                };
            })
};

export default prefixListWizard;
