import express from "express";
import type {Express, RequestHandler} from "express";
import type {RestConfig} from "../../application/configuration";

export default class RestApi {
    static _instance?: RestApi;

    declare params: RestConfig;
    declare port: number;
    declare host: string | null;
    declare enabled: boolean;
    declare urls: Record<string, RequestHandler>;
    declare server?: Express;
    declare _serverPromise: Promise<void> | null;

    constructor(params: RestConfig) {
        this.params = params;
        this.port = this.params.port || 8011;
        this.host = this.params.host === undefined ? "localhost" : this.params.host || null;
        this.enabled = false;
        this.urls = {};
        this._serverPromise = null;

        if (RestApi._instance) {
            // biome-ignore lint/correctness/noConstructorReturn: the class is a singleton
            return RestApi._instance;
        }

        RestApi._instance = this;
    }

    _startServer = () => {
        if (!this._serverPromise) {
            this._serverPromise = new Promise<void>((resolve, reject) => {
                try {
                    if (this.port) {
                        this.server = express();
                        // If the host is null, it listens on all the addresses
                        this.server.listen(this.port, (this.host || undefined) as string, () => {
                            this.enabled = true;
                            resolve();
                        });
                    } else {
                        this.enabled = false;
                        reject("The port parameter must be specified to start the REST API.");
                    }
                } catch (error) {
                    this.enabled = false;
                    reject(error);
                }
            });
        }

        return this._serverPromise;
    };

    addUrl = (url: string, callback: RequestHandler): Promise<void> => {
        if (this.urls[url]) {
            return Promise.reject("The URL for the REST API already exists and cannot be replaced");
        }
        this.urls[url] = callback;
        return this._startServer().then(() => {
            this.server?.get(url, callback);
        });
    };
}
