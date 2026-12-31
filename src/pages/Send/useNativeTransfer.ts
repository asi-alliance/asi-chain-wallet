import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Protocol7Result } from "@asichain/asi-wallet-sdk";
import {
    checkNativeTransfer,
    pendingTransferKey,
    readPendingTransfer,
    subscribeTransfers,
} from "sdk/protocol7";
import { useAppDispatch } from "store/hooks";
import { refreshBalanceOnce } from "store/WalletsStore/thunks";
import type { IUnlockedAccountMeta, Network } from "types/wallet";
import { getNetworkRevision } from "utils/networkRevision";

export function useNativeTransfer(network: Network, account: IUnlockedAccountMeta | null) {
    const dispatch = useAppDispatch();
    const key = network.protocol7 && account ? pendingTransferKey(network, account.address) : "";
    const pending = useSyncExternalStore(subscribeTransfers, () => readPendingTransfer(key));
    const [last, setLast] = useState<{ key: string; result: Protocol7Result }>();
    const [checking, setChecking] = useState(false);
    const active = useRef("");
    const accountId = account?.id;
    const check = useCallback(async () => {
        if (!pending || !accountId || active.current === pending || readPendingTransfer(key) !== pending) return;
        active.current = pending;
        setChecking(true);
        try {
            const result = await checkNativeTransfer(network, key, pending);
            setLast({ key, result });
            if (result.status === "confirmed" || result.status === "failed") {
                void dispatch(refreshBalanceOnce({ accountId, networkRevision: getNetworkRevision(network) }));
            }
        } catch {
            setLast({ key, result: { deployId: pending, status: "unknown" } });
        } finally {
            if (active.current === pending) {
                active.current = "";
                setChecking(false);
            }
        }
    }, [accountId, dispatch, key, network, pending]);

    // Resume by reading the original ID. No signed payload is stored or replayed.
    useEffect(() => {
        if (!pending) return;
        const timer = window.setTimeout(() => void check(), 5_000);
        return () => window.clearTimeout(timer);
    }, [check, pending]);

    const previous = last?.key === key ? last.result : undefined;
    const result = pending
        ? pending === previous?.deployId ? previous : { deployId: pending, status: "pending" as const }
        : previous?.status === "confirmed" || previous?.status === "failed" ? previous : undefined;
    return {
        result, check, checking,
        submitted: (outcome: Protocol7Result) => {
            if (readPendingTransfer(key) === outcome.deployId) {
                setLast({ key, result: outcome });
            }
        },
        pending: !!pending,
        unavailable: !!key && (!navigator.locks || pending === null),
    };
}
