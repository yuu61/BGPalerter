import Monitor from "./monitor";
import type {MonitorParams} from "./monitor";
import type Input from "../inputs/input";
import type {Alert, Env, NonEmptyArray} from "../types";

export default class monitorPassthrough extends Monitor<any> {
    declare count: number;

    constructor(name: string, channel: string, params: MonitorParams, env: Env, input: Input) {
        super(name, channel, params, env, input);
        this.count = 0;
    }

    override updateMonitoredResources = () => {
        // nothing
    };

    override filter = () => {
        return true;
    };

    override squashAlerts = (alerts: NonEmptyArray<Alert>) => {
        const item = alerts[0].matchedMessage;
        return `type:${item.type} timestamp:${alerts[0].timestamp} prefix:${item.prefix} peer:${item.peer} path:${item.path} nextHop:${item.nextHop} aggregator:${item.aggregator}`;
    };

    override monitor = (message: any) =>
        new Promise((resolve, reject) => {
            const prefix = message.prefix;
            this.publishAlert(
                this.count,
                prefix,
                {
                    prefix: "0.0.0.0/0",
                    asn: "1234",
                    description: "test"
                },
                message,
                {}
            );

            this.count++;

            resolve(true);
        });
}
