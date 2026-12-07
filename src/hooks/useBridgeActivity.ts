import { useEffect, useRef } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSelector } from "react-redux";
import {
    asiBridgeSourceKey, awaitingSource, BridgeTransfer, bridgeActivityEvent, readBridgeTransfers, readPendingBridgeSource, terminalTransfer,
    readBridgeTransfer, transferRoute, updateBridgeTransfer,
} from "bridge/activity";
import { BridgeDeliveryScan, getBridgeDelivery } from "bridge/api";
import { getAsiLockStatus } from "bridge/asi";
import { getEvmLockStatus, observeEvmApproval } from "bridge/evm";
import { BridgeEnvironment } from "bridge/routes";
import { useAppDispatch } from "store/hooks";
import {
    evmApprovalFinished,
    evmApprovalNonceObserved,
    operationSettled,
    selectBridgeSourceOperations,
    selectEvmApprovalsAwaitingReceipt,
} from "store/NetworkActivity";
import { releaseAsiBridgeReservation } from "store/WalletsStore/thunks";

const isWaitingForBridgeSource = (status: BridgeTransfer["status"]): boolean =>
    awaitingSource(status) && status !== "source-unverified";

async function observe(item: BridgeTransfer, scan: BridgeDeliveryScan) {
    if (item.status === "prepared") {
        // The submitter must claim the same row before sending. Whichever update commits first wins.
        if (Date.now() - item.createdAt < 60_000) return;
        return { status: "source-failed" as const, detail: "Source submission was interrupted before sending." };
    }
    const route = transferRoute(item);
    if (!route) throw new Error("This transfer belongs to a different bridge deployment.");
    if (awaitingSource(item.status)) {
        if (route.source.kind === "evm") return getEvmLockStatus(route.source, route.destination.routeId, item);
        let observerUnavailable = false;
        const source = item.observerUrl
            ? await getAsiLockStatus(item.observerUrl, item.txId, item.deployExpiresAfter).catch(() => {
                observerUnavailable = true;
                return undefined;
            })
            : undefined;
        if (source?.status === "source-failed" || source?.status === "source-confirmed") return source;
        const validator = item.validatorUrl && item.validatorUrl !== item.observerUrl ? item.validatorUrl : undefined;
        const [alternate, delivery] = await Promise.allSettled([
            validator ? getAsiLockStatus(validator, item.txId, item.deployExpiresAfter) : undefined,
            getBridgeDelivery(route, item.txId, undefined, scan),
        ]);
        const validatorResult = alternate.status === "fulfilled" ? alternate.value : undefined;
        if (validatorResult?.status === "source-failed" || validatorResult?.status === "source-confirmed") return validatorResult;
        // Releasing the hold without a source verdict requires a matched delivery with its destination transaction.
        const message = delivery.status === "fulfilled" ? delivery.value : undefined;
        if (message?.status === "delivered" && message.destinationTx) return message;
        if (source || validatorResult) return source ?? validatorResult;
        if (observerUnavailable || alternate.status === "rejected" || delivery.status === "rejected") {
            throw new Error("ASI bridge transfer status is temporarily unavailable.");
        }
        return;
    }
    // Older journal rows may have a source confirmation without its GUID.
    if (route.environment === "public-testnet" && !item.bridgeGuid) {
        const receipt = route.source.kind === "evm"
            ? await getEvmLockStatus(route.source, route.destination.routeId, item)
            : item.observerUrl && await getAsiLockStatus(item.observerUrl, item.txId, item.deployExpiresAfter);
        if (receipt && receipt.status === "source-confirmed" && receipt.bridgeGuid) {
            return { status: item.status, bridgeGuid: receipt.bridgeGuid };
        }
        return;
    }
    const delivery = await getBridgeDelivery(route, item.txId, item.bridgeGuid, scan);
    if (item.status !== "delivered" || delivery?.status === "delivered") return delivery;
}

export const useBridgeOperationTracking = (): void => {
    const dispatch = useAppDispatch();
    const operations = useSelector(selectBridgeSourceOperations);
    const approvals = useSelector(selectEvmApprovalsAwaitingReceipt);
    const queryClient = useQueryClient();
    const scans = useRef(new Map<string, BridgeDeliveryScan>());

    useEffect(() => {
        const timers = approvals.map(({ id, expiresAt }) =>
            window.setTimeout(() => {
                dispatch(evmApprovalFinished({ id, issue: "unverified" }));
            }, Math.max(0, expiresAt - Date.now())),
        );

        return () => {
            timers.forEach((timer) => window.clearTimeout(timer));
        };
    }, [approvals, dispatch]);

    useQueries({
        queries: approvals.map((operation) => ({
            queryKey: ["bridge-approval-tracking", operation.id],
            queryFn: async () => {
                const { id, chainId, expiresAt } = operation;

                if (Date.now() >= expiresAt) {
                    dispatch(evmApprovalFinished({ id, issue: "unverified" }));

                    return null;
                }

                const result = await observeEvmApproval(operation, (nonce) => {
                    dispatch(evmApprovalNonceObserved({ id, nonce }));
                });

                if (Date.now() >= expiresAt) {
                    dispatch(evmApprovalFinished({ id, issue: "unverified" }));
                } else if (result === "failed") {
                    dispatch(evmApprovalFinished({ id, issue: result }));
                } else if (result === "confirmed") {
                    dispatch(evmApprovalFinished({ id }));

                    void queryClient.invalidateQueries({
                        queryKey: ["bridge-evm", chainId],
                    });
                }

                return result ?? null;
            },
            refetchInterval: 6_000,
            refetchIntervalInBackground: true,
            notifyOnChangeProps: [],
            retry: false,
        })),
    });

    useQuery({
        queryKey: ["bridge-operation-tracking", operations.map(({ id }) => id)],
        queryFn: async () => {
            const activeIds = new Set(operations.map(({ id }) => id));

            for (const id of scans.current.keys()) {
                if (!activeIds.has(id)) {
                    scans.current.delete(id);
                }
            }

            await Promise.allSettled(operations.map(async (operation) => {
                const transfer = await readBridgeTransfer(
                    operation.bridgeTransferId,
                );

                if (!transfer) {
                    return;
                }

                if (!isWaitingForBridgeSource(transfer.status)) {
                    dispatch(operationSettled(operation.id));

                    return;
                }

                const scan = scans.current.get(operation.id) ?? {};
                scans.current.set(operation.id, scan);

                const observation = await observe(transfer, scan);

                if (!observation) {
                    return;
                }

                const updated = await updateBridgeTransfer(transfer, {
                    detail: undefined,
                    ...observation,
                });

                if (!updated || isWaitingForBridgeSource(observation.status)) {
                    return;
                }

                dispatch(operationSettled(operation.id));

                if (
                    !awaitingSource(observation.status) &&
                    transfer.reservationId &&
                    operation.walletId &&
                    operation.accountId
                ) {
                    await dispatch(
                        releaseAsiBridgeReservation(
                            operation.walletId,
                            operation.accountId,
                            transfer.reservationId,
                        ),
                    );
                }
            }));

            return null;
        },
        enabled: operations.length > 0,
        refetchInterval: 6_000,
        refetchIntervalInBackground: true,
        notifyOnChangeProps: [],
        retry: false,
    });
};

export function useBridgeActivity(
    bridgeEnvironment?: BridgeEnvironment, owner?: string, walletId?: string, accountId?: string, evmSourceKey?: string,
    asiSourceOnly = false,
) {
    const dispatch = useAppDispatch();
    const scans = useRef(new Map<string, { txId: string; guid?: string; pages: BridgeDeliveryScan }>());
    const storage = useQuery({
        queryKey: ["bridge-activity", bridgeEnvironment, owner, evmSourceKey, asiSourceOnly],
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
    const visible = storage.data?.transfers ?? [];
    const active = visible.filter((item) => !terminalTransfer(item));
    for (const pending of storage.data?.evmPending ?? []) {
        if (!visible.some((item) => item.id === pending.id)) active.push(pending);
    }
    const status = useQuery({
        queryKey: ["bridge-activity-status", bridgeEnvironment, owner, walletId, accountId, evmSourceKey, asiSourceOnly],
        queryFn: async () => {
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
                    const observation = await observe(item, scan.pages);
                    if (!observation ||
                        Object.entries(observation).every(([key, value]) => item[key as keyof BridgeTransfer] === value)) return;
                    if (!await updateBridgeTransfer(item, { detail: undefined, ...observation }, false)) return;
                    changed = true;
                    if (awaitingSource(item.status) && !awaitingSource(observation.status) &&
                        (item.reservedAmount || item.reservationId) && walletId && accountId) {
                        await dispatch(releaseAsiBridgeReservation(walletId, accountId, item.reservationId));
                    }
                } catch {
                    unavailable = true;
                }
            }));
            if (changed) await refreshStorage({ cancelRefetch: false });
            return { unavailable };
        },
        enabled: active.length > 0,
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
        refetch: status.refetch,
    };
}
