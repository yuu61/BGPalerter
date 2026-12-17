import axios from "redaxios";
import RpkiValidator from "rpki-validator";
import RipeStat from "./ripeStat";
import axiosEnrich from "../http/axiosEnrich";
import {generatePrefixList} from "../../application/prefixListGenerator";
import type {GeneratePrefixesParameters} from "../../application/prefixListGenerator";
import type {PrefixList} from "../../domain/monitoring/prefixList";

const clientId = "ntt-bgpalerter";

// Not async: the errors about the parameters are thrown directly
export = function generatePrefixes(inputParameters: GeneratePrefixesParameters): Promise<PrefixList> {
    const rpki = new RpkiValidator({defaultRpkiApi: null, clientId});
    const ripeStat = new RipeStat(clientId, inputParameters.logger || console.log, Boolean(inputParameters.debug));

    axiosEnrich(axios, clientId);

    return generatePrefixList(inputParameters, ripeStat, rpki);
};
