import md5 from "md5";
import type axiosInstance from "redaxios";
import type {Options, Response} from "redaxios";
import type {HttpClient} from "../../application/ports/httpClient";
import {isDefined} from "../../domain/shared/collections";

const attempts: Record<string, number> = {};
const numAttempts = 2;

const retry = <T>(sendRequest: HttpClient, error: unknown, params: Options, key: string): Promise<Response<T>> =>
    new Promise((resolve, reject) => {
        setTimeout(() => {
            attempts[key] = (attempts[key] || 0) + 1;
            if (attempts[key] <= numAttempts) {
                resolve(sendRequest(params));
            } else {
                delete attempts[key];
                reject(error);
            }
        }, 2000);
    });

export default function (axios: typeof axiosInstance, userAgent?: string): HttpClient {
    const sendRequest: HttpClient = params =>
        typeof axios.request === "function" ? (axios.request as HttpClient)(params) : axios(params);

    return <T>(params: Options) => {
        const requestParams = params || {};
        // redaxios can serialize headers.common as a literal "common" header.
        const {common: _common, ...headers} = (requestParams.headers || {}) as Record<string, string>;

        if (userAgent && !isDefined(headers["user-agent"] ?? headers["User-Agent"])) {
            headers["user-agent"] = userAgent;
        }

        if (!isDefined(headers["accept-encoding"] ?? headers["Accept-Encoding"])) {
            headers["accept-encoding"] = "gzip";
        }

        const enrichedParams = {
            ...requestParams,
            headers
        };
        const key = md5(JSON.stringify(enrichedParams));

        return sendRequest<T>(enrichedParams)
            .catch(error => retry<T>(sendRequest, error, enrichedParams, key))
            .then(response => {
                delete attempts[key];
                return response;
            });
    };
}
