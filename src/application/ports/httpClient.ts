import type {Options, Response} from "redaxios";

export type HttpClient = <T>(params: Options) => Promise<Response<T>>;
