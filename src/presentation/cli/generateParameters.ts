import fs from "node:fs";
import type {GeneratePrefixesParameters} from "../../application/prefixListGenerator";
import type {CliParams} from "./arguments";

const newLine = /\r?\n/u;

const getPrefixes = (params: CliParams): string[] | null => {
    if (params.p && params.l) {
        throw new Error("The argument -p is not compatible with the argument -l");
    }
    if (params.p) {
        return params.p.split(",");
    }
    if (params.l) {
        if (!fs.existsSync(params.l)) {
            throw new Error("The prefix list file (-l) is not readable");
        }

        return fs
            .readFileSync(params.l, "utf8")
            .split(newLine)
            .filter(i => i !== "");
    }

    return null;
};

const getMonitoredASes = (params: CliParams): string[] | boolean => {
    if (params.s && params.m) {
        throw new Error("You can specify -s or -m, not both");
    }

    return params.s ? params.s.split(",") : Boolean(params.m);
};

// Check and convert the options of the command "generate"
export const getGenerateParameters = (params: CliParams): GeneratePrefixesParameters => {
    if (params.pf) {
        throw new Error("The argument --pf has been deprecated. Use -l instead");
    }

    const prefixes = getPrefixes(params);
    const monitoredASes = getMonitoredASes(params);

    if (!params.o) {
        throw new Error("Output file not specified");
    }

    return {
        asnList: params.a ? params.a.split(",") : null,
        exclude: params.e ? params.e.split(",") : null,
        excludeDelegated: params.i || false,
        prefixes,
        monitoredASes,
        debug: Boolean(params.D),
        historical: Boolean(params.H),
        group: params.g || null,
        append: Boolean(params.A),
        logger: null,
        upstreams: Boolean(params.u),
        downstreams: Boolean(params.n)
    };
};
