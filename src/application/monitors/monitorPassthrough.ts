import Monitor from "./monitor";
import type {MonitorParams} from "./monitor";
import type {Input} from "../ports/input";
import type {Alert} from "../../domain/alerting/alert";
import type {Announcement} from "../../domain/bgp/messages";
import type {Env} from "../environment";
import type {NonEmptyArray} from "../../domain/shared/collections";

export default class MonitorPassthrough extends Monitor<Partial<Announcement>> {
    declare count: number;

    constructor(name: string, channel: string, params: MonitorParams, env: Env, input: Input) {
        super(name, channel, params, env, input);
        this.count = 0;
    }

    override updateMonitoredResources = () => {
        // nothing
    };

    override filter = () => true;

    override squashAlerts = (alerts: NonEmptyArray<Alert<Partial<Announcement>>>) => {
        const item = alerts[0].matchedMessage;
        return `type:${item.type} timestamp:${alerts[0].timestamp} prefix:${item.prefix} peer:${item.peer} path:${item.path} nextHop:${item.nextHop} aggregator:${item.aggregator}`;
    };

    override monitor = (message: Partial<Announcement>) =>
        new Promise(resolve => {
            this.publishAlert(
                this.count,
                message.prefix as string,
                {
                    prefix: "0.0.0.0/0",
                    asn: "1234",
                    description: "test"
                },
                message,
                {}
            );

            this.count += 1;

            resolve(true);
        });
}
