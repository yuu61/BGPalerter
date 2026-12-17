import type {NonEmptyArray} from "../shared/collections";
import type {BgpMessage} from "../bgp/messages";
import type {Alert, AlertGroup} from "./alert";

// The alerts not sent yet and the notifications already sent, by group. The monitors implement it directly: the dictionaries are
// replaced when the stored status is loaded, hence they must be always read from the state
export interface AlertGroupsState<M, E> {
    alerts: Record<string, Alert<M, E>[]>;
    sent: Record<string, number>;
    truncated: Record<string, number>;
    fadeOff: Record<string, number>;
}

export interface RepetitionPolicy {
    alertOnlyOnce: boolean | undefined;
    notificationInterval: number;
}

export const countPeers = (alerts: Alert<BgpMessage>[]): number =>
    new Set(alerts.map(({matchedMessage: {path, peer}}) => path?.getFirst() ?? peer)).size;

export const canNotify = (
    lastSent: number | undefined,
    {alertOnlyOnce, notificationInterval}: RepetitionPolicy,
    now: number
): boolean => !lastSent || (!alertOnlyOnce && now > lastSent + notificationInterval);

export const addAlert = <M, E>(
    state: AlertGroupsState<M, E>,
    id: string | number,
    alert: Alert<M, E>,
    maxDataSamples: number
) => {
    const alerts = state.alerts[id] || [];
    alerts.push(alert);
    const [firstAlert = alert] = alerts;

    // Check if for each alert group the maxDataSamples parameter is respected
    if (alerts.length > maxDataSamples) {
        if (!state.truncated[id]) {
            state.truncated[id] = firstAlert.timestamp; // Mark as truncated
        }
        state.alerts[id] = alerts.slice(-maxDataSamples); // Truncate
    } else {
        state.alerts[id] = alerts;
    }
};

export const createAlertGroup = <M, E>(
    {id, truncated, origin, message}: Pick<AlertGroup, "id" | "truncated" | "origin" | "message">,
    alerts: NonEmptyArray<Alert<M, E>>
): AlertGroup => {
    let earliest = Number.POSITIVE_INFINITY;
    let latest = Number.NEGATIVE_INFINITY;

    for (const alert of alerts) {
        const timestamp = (alert.matchedMessage as {timestamp?: number} | undefined)?.timestamp ?? alert.timestamp;
        earliest = Math.min(timestamp, earliest);
        latest = Math.max(timestamp, latest);
    }

    const [{affected}] = alerts;

    return {id, truncated, origin, earliest, latest, affected, message, data: alerts};
};

export const markAsSent = <M, E>(state: AlertGroupsState<M, E>, id: string, now: number) => {
    state.sent[id] = now;

    delete state.alerts[id];
    delete state.fadeOff[id];
    delete state.truncated[id];
};

// The alerts not ready to be sent (e.g., thresholdMinPeers not reached) are dropped after the fade-off period
export const keepPending = <M, E>(state: AlertGroupsState<M, E>, id: string, fadeOffPeriod: number, now: number) => {
    const pendingSince = state.fadeOff[id];

    if (!pendingSince) {
        state.fadeOff[id] = now;
    } else if (now > pendingSince + fadeOffPeriod) {
        delete state.fadeOff[id];
        delete state.alerts[id];
        delete state.truncated[id];
    }
};

export const forgetOldNotifications = <M, E>(
    state: AlertGroupsState<M, E>,
    {alertOnlyOnce, notificationInterval}: RepetitionPolicy,
    now: number
) => {
    if (!alertOnlyOnce) {
        for (const id of Object.keys(state.alerts)) {
            const sent = state.sent[id];
            if (sent !== undefined && now > sent + notificationInterval) {
                delete state.sent[id];
            }
        }
    }
};
