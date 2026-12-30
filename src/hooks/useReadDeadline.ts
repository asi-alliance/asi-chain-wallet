import { useEffect } from "react";
import { setLongTimeout } from "@asichain/asi-wallet-sdk";

export interface PollableRead {
    isUninitialized: boolean;
    isFetching: boolean;
    isError: boolean;
    requestId?: string;
    fulfilledTimeStamp?: number;
    startedTimeStamp?: number;
    refetch: () => unknown;
}

// RTK starts a full polling interval on resubscription. Preserve the
// previous deadline on a short tab switch, even after repeated switches.
export const useReadDeadline = (read: PollableRead, intervalMs?: number) => {
    const { isUninitialized, isFetching, requestId, refetch } = read;
    const lastRead = read.isError ? read.startedTimeStamp : read.fulfilledTimeStamp;
    useEffect(() => {
        if (!intervalMs || isUninitialized || isFetching) return;
        const delay = lastRead === undefined ? intervalMs : lastRead + intervalMs - Date.now();
        const refresh = () => {
            if (!document.hidden) refetch();
        };
        if (delay <= 0) {
            refresh();
            return;
        }
        return setLongTimeout(refresh, delay);
    }, [intervalMs, isUninitialized, isFetching, requestId, lastRead, refetch]);
};
