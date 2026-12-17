import type {BgpMessage} from "../domain/bgp/messages";

export interface SoftwareUpdate {
    type: "software-update";
    currentVersion: string;
    newVersion: string;
    repo: string;
}

export type Message = BgpMessage | SoftwareUpdate;
