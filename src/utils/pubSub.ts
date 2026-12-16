type Subscriber = (content: any, channel: string) => void;

export default class PubSub {
    declare callbacks: Record<string, Subscriber[]>;

    constructor() {
        this.callbacks = {};
    };

    subscribe(channel: string, callback: Subscriber) {
        this.callbacks[channel] = this.callbacks[channel] || [];
        this.callbacks[channel].push(callback);
    };

    publish(channel: string, content: unknown) {
        for (let clb of this.callbacks[channel] || []) {
            new Promise(function (resolve, reject) {
                clb(content, channel);
                resolve(true);
            })
                .catch(console.log);
        }
    };

}