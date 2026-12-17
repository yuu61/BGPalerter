import type {Logger} from "./ports/logger";

export interface BufferItem {
    connector: string;
    message: unknown;
}

export default class LossyBuffer {
    declare callback: ((items: BufferItem[]) => void) | null;
    declare buffer: BufferItem[];
    declare bufferSize: number;
    declare alertOnce: boolean;
    declare logger: Logger;

    constructor(bufferSize: number, cleaningInterval: number, logger: Logger) {
        this.callback = null;
        this.buffer = [];
        this.bufferSize = bufferSize;
        setInterval(this.sendData, cleaningInterval);
        this.alertOnce = false;
        this.logger = logger;
    }

    sendData = () => {
        if (this.callback && this.buffer.length > 0) {
            this.callback(this.buffer);
            this.buffer = [];
        }
    };

    add = (item: BufferItem) => {
        if (this.buffer.length <= this.bufferSize) {
            this.buffer.push(item);
        } else if (!this.alertOnce) {
            this.alertOnce = true;
            this.logger.log({
                level: "error",
                message:
                    "The data rate is too high, messages are getting dropped due to full buffer. Increase the buffer size if you think your machine could handle more."
            });
        }
    };

    onData = (callback: (items: BufferItem[]) => void) => {
        this.callback = callback;
    };
}
