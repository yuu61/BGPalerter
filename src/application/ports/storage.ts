import type {LoadedConfig} from "../environment";

const validKey = /^[A-Za-z0-9\-_]+$/u;

export interface StorageParams {
    validitySeconds?: number;
    directory?: string;
}

export interface StoredItem {
    date: number;
    value: unknown;
}

export default class Storage {
    declare config: LoadedConfig;
    declare params: StorageParams;
    declare validity: number;

    constructor(params: StorageParams, config: LoadedConfig) {
        this.config = config;
        this.params = params;
        this.validity =
            (this.params.validitySeconds ? this.params.validitySeconds * 1000 : null) || Number.POSITIVE_INFINITY;
    }

    set = (key: string, value: unknown): Promise<unknown> => {
        if (validKey.test(key)) {
            const envelop = {
                date: Date.now(),
                value
            };

            return this._set(key, envelop);
        }
        return Promise.reject("Not a valid key. Use only chars and dashes.");
    };

    // If there is no valid item, the result is an empty object
    get = <T>(key: string): Promise<T> =>
        this._get(key).then(data => {
            if (data) {
                const {date, value} = data;
                const now = Date.now();
                if (date + this.validity >= now) {
                    return value as T;
                }
            }
            return {} as T;
        });

    _set = (_key: string, _value: StoredItem): Promise<unknown> => {
        throw new Error("The set method must be implemented");
    };

    _get = (_key: string): Promise<StoredItem | null> => {
        throw new Error("The get method must be implemented");
    };
}
