// The type of the content depends on the channel. It can return a promise
type Subscriber<T> = (content: T, channel: string) => unknown;

export default class PubSub {
    declare callbacks: Record<string, Subscriber<never>[]>;

    constructor() {
        this.callbacks = {};
    }

    subscribe<T>(channel: string, callback: Subscriber<T>) {
        this.callbacks[channel] = this.callbacks[channel] || [];
        this.callbacks[channel].push(callback);
    }

    publish(channel: string, content: unknown) {
        for (const clb of this.callbacks[channel] || []) {
            new Promise(resolve => {
                resolve(clb(content as never, channel)); // If it is a promise, catch() handles also its errors
            }).catch(console.log);
        }
    }
}
