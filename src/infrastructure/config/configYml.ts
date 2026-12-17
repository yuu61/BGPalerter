import Config from "./config";
import yaml from "js-yaml";
import {loadYaml} from "./yaml";
import fs from "node:fs";
import path from "node:path";
import type {UserConfig} from "../../application/configuration";

// For each report module, the groups and their contacts
type UserGroups = Record<string, Record<string, unknown>>;

export default class ConfigYml extends Config {
    declare configFile: string;
    declare groupsFile?: string | undefined;
    declare _groupsFileWatcher?: (() => void) | null;
    declare _watchPrefixFileTimer?: NodeJS.Timeout;

    constructor(params?: unknown) {
        super(params);
        this.configFile =
            globalThis.EXTERNAL_CONFIG_FILE ||
            (globalThis.EXTERNAL_VOLUME_DIRECTORY
                ? `${globalThis.EXTERNAL_VOLUME_DIRECTORY}config.yml`
                : path.resolve(process.cwd(), "config.yml"));

        this.groupsFile = globalThis.EXTERNAL_GROUP_FILE;

        console.log("Loaded config:", this.configFile);
    }

    override save = (config: UserConfig): void => {
        try {
            fs.writeFileSync(this.configFile, yaml.dump(config));
            yaml.load(fs.readFileSync(this.configFile, "utf8")); // Test readability and format
        } catch (error) {
            throw new Error(`Cannot save the configuration in ${this.configFile}`, {cause: error});
        }
    };

    override retrieve = (): UserConfig => {
        const ymlBasicConfig = yaml.dump(this.default);

        if (fs.existsSync(this.configFile)) {
            try {
                const config = loadYaml<UserConfig>(fs.readFileSync(this.configFile, "utf8")) || this.default;
                this._readUserGroupsFiles(config);

                return config;
            } catch (error) {
                throw new Error(
                    `The file ${this.configFile} is not valid yml: ${(error as Error).message.split(":")[0]}`,
                    {cause: error}
                );
            }
        } else {
            console.log("Impossible to load config.yml. A default configuration file has been generated.");

            this.downloadDefault()
                .then(data => {
                    fs.writeFileSync(this.configFile, data);
                    yaml.load(fs.readFileSync(this.configFile, "utf8")); // Test readability and format

                    this._readUserGroupsFiles(data as unknown as UserConfig); // Never reached: data is a Blob, which cannot be written
                })
                .catch(() => {
                    fs.writeFileSync(this.configFile, ymlBasicConfig); // Download failed, write simple default config
                });

            return this.default;
        }
    };

    _loadUserGroups = (config: UserConfig, groupsFile: string) => {
        const userGroups = loadYaml<UserGroups>(fs.readFileSync(groupsFile, "utf8")) || {};

        for (const report of config.reports) {
            const groups = userGroups[report.file];
            if (groups) {
                // @ts-expect-error it throws if the report has no params: at boot the configuration is not loaded
                report.params.userGroups = groups;
            }
        }
    };

    _readUserGroupsFiles = (config: UserConfig) => {
        if (config.groupsFile) {
            this.groupsFile = config.volume
                ? config.volume + config.groupsFile
                : path.resolve(process.cwd(), config.groupsFile);

            const {groupsFile} = this;
            this._loadUserGroups(config, groupsFile);

            this._groupsFileWatcher = () => {
                if (this._watchPrefixFileTimer) {
                    clearTimeout(this._watchPrefixFileTimer);
                }
                this._watchPrefixFileTimer = setTimeout(() => {
                    this._loadUserGroups(config, groupsFile);
                }, globalThis.EXTERNAL_DELAY_TEST || 5000);
            };

            fs.watchFile(groupsFile, {interval: globalThis.EXTERNAL_DELAY_TEST || 5007}, this._groupsFileWatcher); // 5007 is the default of Node.js
        }
    };

    stopWatching = () => {
        if (this.groupsFile && this._groupsFileWatcher) {
            fs.unwatchFile(this.groupsFile, this._groupsFileWatcher);
            this._groupsFileWatcher = null;
        }
    };
}
