import type {ConfigConnectorConstructor, InputConnectorConstructor} from "../src/types";

// Set by index.ts, worker.ts, or the tests before env.ts is loaded
declare global {
    var DRY_RUN: boolean | undefined;
    var EXTERNAL_CONFIG_CONNECTOR: ConfigConnectorConstructor | undefined;
    var EXTERNAL_INPUT_CONNECTOR: InputConnectorConstructor | undefined;
    var EXTERNAL_CONFIG_FILE: string | undefined;
    var EXTERNAL_GROUP_FILE: string | undefined;
    var EXTERNAL_VOLUME_DIRECTORY: string | undefined;
    var EXTERNAL_VERSION_FOR_TEST: string | undefined;
    var EXTERNAL_ROA_EXPIRATION_TEST: number | undefined;
    var EXTERNAL_DELAY_TEST: number | undefined; // Milliseconds, it replaces the fixed delays (e.g., file watchers)
}
