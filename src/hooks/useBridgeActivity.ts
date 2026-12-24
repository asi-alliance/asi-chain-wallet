import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import {
    asiBridgeSourceKey, awaitingSource, BridgeTransfer, bridgeActivityEvent, readBridgeTransfers, readPendingBridgeSource, terminalTransfer,
    transferRoute, updateBridgeTransfer,
} from "bridge/activity";
import { BridgeDeliveryScan, getBridgeDelivery } from "bridge/api";
import { AsiLockMonitor, monitorAsiLock, stopAsiLock } from "bridge/asiMonitor";
import type { BridgeEnvironment, EvmBridgeChain } from "bridge/routes";
import { useAppDispatch } from "store/hooks";
import { releaseAsiBridgeReservation } from "store/WalletsStore/thunks";

// ASI source recovery runs outside the Bridge page and does not need wagmi.
async function getEvmLockStatus(chain: EvmBridgeChain, destination: number, item: BridgeTransfer) {
    const evm = await import("bridge/evm");
    return evm.getEvmLockStatus(chain, destination, item);
}

async function observe(item: BridgeTransfer, scan: BridgeDeliveryScan, monitor: (networkId: string) => AsiLockMonitor) {
    if (item.status === "prepared") {
        // The submitter must claim the same row before sending. Whichever update commits first wins.
        if (Date.now() - item.createdAt < 60_000) return;
        return { status: "source-failed" as const, detail: "Source submission was interrupted before sending." };
    }
    const route = transferRoute(item);
    if (!route) throw new Error("This transfer belongs to a different bridge deployment.");
    if (awaitingSource(item.status)) {
        if (route.source.kind === "evm") return getEvmLockStatus(route.source, route.destination.routeId, item);
        let unavailable = false;
        const lock = await monitor(route.source.networkId).check(item).catch(() => {
            unavailable = true;
            return undefined;
        });
        if (lock?.status === "source-failed" || lock?.status === "source-confirmed") return lock;
        // Only a matched delivery with its destination transaction can replace a source verdict.
        const message = await getBridgeDelivery(route, item.txId, undefined, scan).catch(() => {
            unavailable = true;
            return undefined;
        });
        if (message?.status === "delivered" && message.destinationTx) return message;
        if (lock) return lock;
        if (unavailable) {
            throw new Error("ASI bridge transfer status is temporarily unavailable.");
        }
        return;
    }
    // Older journal rows may have a source confirmation without its GUID.
    if (route.environment === "public-testnet" && !item.bridgeGuid) {
        const receipt = route.source.kind === "evm"
            ? await getEvmLockStatus(route.source, route.destination.routeId, item)
            : await monitor(route.source.networkId).check(item);
        if (receipt && receipt.status === "source-confirmed" && receipt.bridgeGuid) {
            return { status: item.status, bridgeGuid: receipt.bridgeGuid };
        }
        return;
    }
    const delivery = await getBridgeDelivery(route, item.txId, item.bridgeGuid, scan);
    if (item.status !== "delivered" || delivery?.status === "delivered") return delivery;
}

export function useBridgeActivity(
    bridgeEnvironment?: BridgeEnvironment, owner?: string, walletId?: string, accountId?: string, evmSourceKey?: string,
    asiSourceOnly = false,
) {
    const dispatch = useAppDispatch();
    const scans = useRef(new Map<string, { txId: string; guid?: string; pages: BridgeDeliveryScan }>());
    const storageKey = ["bridge-activity", bridgeEnvironment, owner, evmSourceKey, asiSourceOnly];
    const storage = useQuery({
        queryKey: storageKey,
        queryFn: async () => {
            if (asiSourceOnly && owner && bridgeEnvironment) {
                const networkId = bridgeEnvironment === "internal-dev" ? "internal-dev" : "testnet";
                return { transfers: await readPendingBridgeSource(asiBridgeSourceKey(networkId, owner)), evmPending: [] };
            }
            const [transfers, evmPending] = await Promise.all([
                owner && bridgeEnvironment ? readBridgeTransfers(owner, bridgeEnvironment) : [],
                evmSourceKey ? readPendingBridgeSource(evmSourceKey) : [],
            ]);
            return { transfers, evmPending };
        },
        enabled: !!owner && !!bridgeEnvironment,
        refetchInterval: asiSourceOnly ? 15_000 : 6_000,
        retry: false,
    });
    const refreshStorage = storage.refetch;
    useEffect(() => {
        for (const item of storage.data?.transfers ?? []) {
            if (!item.observerUrl || !terminalTransfer(item)) continue;
            const source = transferRoute(item)?.source;
            if (source?.kind === "asi") dispatch(stopAsiLock(item, source.networkId));
        }
    }, [dispatch, storage.data]);
    const visible = storage.data?.transfers ?? [];
    const status = useQuery({
        queryKey: ["bridge-activity-status", bridgeEnvironment, owner, walletId, accountId, evmSourceKey, asiSourceOnly],
        queryFn: async ({ client }) => {
            const journal = client.getQueryData<typeof storage.data>(storageKey);
            const transfers = journal?.transfers ?? [];
            const active = transfers.filter((item) => !terminalTransfer(item));
            for (const pending of journal?.evmPending ?? []) {
                if (!transfers.some((item) => item.id === pending.id)) active.push(pending);
            }
            let unavailable = false;
            let changed = false;
            const activeIds = new Set(active.map(({ id }) => id));
            for (const id of scans.current.keys()) {
                if (!activeIds.has(id)) scans.current.delete(id);
            }
            await Promise.all(active.map(async (item) => {
                try {
                    let scan = scans.current.get(item.id);
                    if (!scan || scan.txId !== item.txId || scan.guid !== item.bridgeGuid) {
                        scan = { txId: item.txId, guid: item.bridgeGuid, pages: {} };
                        scans.current.set(item.id, scan);
                    }
                    let monitor: AsiLockMonitor | undefined;
                    const observation = await observe(item, scan.pages, (networkId) => {
                        monitor = dispatch(monitorAsiLock(item, networkId));
                        return monitor;
                    });
                    if (!observation ||
                        Object.entries(observation).every(([key, value]) => item[key as keyof BridgeTransfer] === value)) return;
                    if (!await updateBridgeTransfer(item, { detail: undefined, ...observation }, false)) return;
                    changed = true;
                    if (!awaitingSource(observation.status)) monitor?.dispose();
                    if (awaitingSource(item.status) && !awaitingSource(observation.status) &&
                        (item.reservedAmount || item.reservationId) && walletId && accountId) {
                        await dispatch(releaseAsiBridgeReservation(walletId, accountId, item.reservationId, item.networkRevision));
                    }
                } catch {
                    unavailable = true;
                }
            }));
            if (changed) await refreshStorage({ cancelRefetch: false });
            return { unavailable };
        },
        // The cached page can still show pending after background settlement.
        enabled: storage.isFetchedAfterMount && !storage.isError &&
            (visible.some((item) => !terminalTransfer(item)) || !!storage.data?.evmPending.length),
        refetchInterval: asiSourceOnly ? 15_000 : 6_000,
        retry: false,
    });
    useEffect(() => {
        if (!owner || !bridgeEnvironment) return;
        const refresh = () => { void refreshStorage({ cancelRefetch: false }); };
        window.addEventListener(bridgeActivityEvent, refresh);
        return () => window.removeEventListener(bridgeActivityEvent, refresh);
    }, [bridgeEnvironment, owner, refreshStorage]);
    return {
        transfers: storage.data?.transfers,
        pendingEvm: storage.data?.evmPending ?? [],
        hasPendingEvmSource: !!storage.data?.evmPending.length,
        isPending: storage.isPending,
        isError: storage.isError,
        isFetching: storage.isFetching || status.isFetching,
        unavailable: status.data?.unavailable,
        refetch: async () => {
            const journal = await refreshStorage({ cancelRefetch: false });
            if (!journal.isError) await status.refetch();
        },
    };
}
