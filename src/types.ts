// The types of the composition root (env.ts and worker.ts), the only ones mentioning the actual classes instead of the ports

import type {Env as ApplicationEnv} from "./application/environment";
import type Config from "./infrastructure/config/config";
import type Input from "./infrastructure/inputs/input";
import type RpkiUtils from "./infrastructure/rpki/rpkiUtils";

// The environment created by env.ts
export interface Env extends ApplicationEnv {
    rpki: RpkiUtils;
}

export type ConfigConnectorConstructor = new () => Pick<Config, "retrieve">;

export type InputConnectorConstructor = new (env: Env) => Input;
