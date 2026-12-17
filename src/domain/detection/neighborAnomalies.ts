import type {Path} from "../bgp/asPath";
import type {MonitoredAS} from "../monitoring/monitoredResources";

export interface NewNeighbor {
    side: "upstream" | "downstream";
    neighbor: number | string;
}

// If both the neighbors are new, only the downstream is returned. An undefined list is not monitored, with null any neighbor is new
export const findNewNeighbor = ({asn, upstreams, downstreams}: MonitoredAS, path: Path): NewNeighbor | null => {
    if (upstreams === undefined && downstreams === undefined) {
        return null;
    }

    const [left, right] = path.getNeighbors(asn);

    if (right && downstreams !== undefined && !downstreams?.includes(right)) {
        return {side: "downstream", neighbor: right.getId()};
    }

    if (left && upstreams !== undefined && !upstreams?.includes(left)) {
        return {side: "upstream", neighbor: left.getId()};
    }

    return null;
};
