import Storage from "../../application/ports/storage";
import type {StorageParams, StoredItem} from "../../application/ports/storage";
import type {LoadedConfig} from "../../application/environment";
import fs from "node:fs";

export default class StorageFile extends Storage {
    declare directory: string;
    declare enabled: boolean;

    constructor(params: StorageParams, config: LoadedConfig) {
        super(params, config);
        this.directory = this.config.volume + (this.params.directory || ".cache/");
        this.enabled = true;
        try {
            if (!fs.existsSync(this.directory)) {
                fs.mkdirSync(this.directory, {recursive: true});
            }
        } catch {
            this.enabled = false;
        }
    }

    override _set = (key: string, value: StoredItem): Promise<unknown> =>
        new Promise((resolve, reject) => {
            if (this.enabled) {
                const file = `${this.directory}${key}.json`;
                try {
                    fs.writeFileSync(file, JSON.stringify(value));
                    resolve(true);
                } catch (error) {
                    reject(error);
                }
            } else {
                reject("The .cache/ directory is not writeable");
            }
        });

    override _get = (key: string): Promise<StoredItem | null> =>
        new Promise((resolve, reject) => {
            if (this.enabled) {
                const file = `${this.directory}${key}.json`;
                try {
                    if (fs.existsSync(file)) {
                        resolve(JSON.parse(fs.readFileSync(file, "utf8")));
                    } else {
                        resolve(null);
                    }
                } catch (error) {
                    reject(error);
                }
            } else {
                reject("The .cache/ directory is not writeable");
            }
        });
}
