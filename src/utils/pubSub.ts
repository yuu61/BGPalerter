type Subscriber = (content: any, channel: string) => unknown; // It can return a promise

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
                resolve(clb(content, channel)); // If it is a promise, catch() handles also its errors
            })
                .catch(console.log);
        }
    };

}