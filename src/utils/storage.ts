import type {LoadedConfig} from "../types";

export interface StorageParams {
    validitySeconds?: number;
    directory?: string;
}

export interface StoredItem {
    date: number;
    value: any;
}

export default class Storage {

    declare config: LoadedConfig;
    declare params: StorageParams;
    declare validity: number;

    constructor(params: StorageParams, config: LoadedConfig) {
        this.config = config;
        this.params = params;
        this.validity = (this.params.validitySeconds ? (this.params.validitySeconds * 1000) : null) || Infinity;
    };

    set = (key: string, value: unknown): Promise<unknown> => {
        if (/^[A-Za-z0-9\-_]+$/i.test(key)) {
            const envelop = {
                date: new Date().getTime(),
                value
            };

            return this._set(key, envelop);
        } else {

            return Promise.reject("Not a valid key. Use only chars and dashes.");
        }
    };

    get = (key: string): Promise<any> => {
        return this._get(key)
            .then((data) => {
                if (!!data) {
                    const {date, value} = data;
                    const now = new Date().getTime();
                    if (date + this.validity >= now) {
                        return value;
                    }
                }
                return {};
            });
    };

    _set = (key: string, value: StoredItem): Promise<unknown> => {
        throw new Error("The set method must be implemented");
    };

    _get = (key: string): Promise<StoredItem | null> => {
        throw new Error("The get method must be implemented");
    };

}
