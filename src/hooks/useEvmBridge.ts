import { QueryObserver, queryOptions, skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useSyncExternalStore } from "react";
import type { Hash } from "viem";
import { useConfig } from "wagmi";
import { ApprovalBlockNotReachedError, EVM_APPROVAL_WAIT_MS, getEvmBridgeState, waitForEvmApproval } from "bridge/evm";
import { getBridgeEvmConnection, getEvmWalletSelection, subscribeEvmWalletSelection } from "bridge/evmWalletConnection";
import type { EvmBridgeChain } from "bridge/routes";

function approvalReceiptOptions(chain?: EvmBridgeChain, hash?: Hash) {
    return queryOptions({
        queryKey: ["bridge-evm-approval-receipt", chain?.chainId, hash],
        queryFn: chain && hash ? () => waitForEvmApproval(chain, hash) : skipToken,
        staleTime: Infinity,
        retry: false,
        refetchInterval: ({ state }) => state.data ? false : 3_000,
        refetchIntervalInBackground: true,
    });
}

export function useEvmBridge(chain: EvmBridgeChain | undefined, isSource: boolean) {
    const config = useConfig();
    const selection = useSyncExternalStore(subscribeEvmWalletSelection, getEvmWalletSelection);
    const subscribeToConnections = useCallback((onChange: () => void) =>
        config.subscribe((state) => state, onChange), [config]);
    const walletState = useSyncExternalStore(subscribeToConnections, () => config.state);
    const connection = getBridgeEvmConnection(walletState, selection);
    const queryClient = useQueryClient();
    const address = connection?.accounts[0];
    const approvalKey = ["bridge-evm-approval", chain?.chainId, chain?.bridge, chain?.token, address?.toLowerCase()];
    const { data: approvalHash } = useQuery<Hash | null>({ queryKey: approvalKey, queryFn: skipToken });
    const approvalReceipt = approvalReceiptOptions(chain, isSource ? approvalHash ?? undefined : undefined);
    const approval = useQuery(approvalReceipt);
    const approvalBlock = isSource && approval.data?.status === "confirmed" ? approval.data.blockNumber : undefined;
    const stateKey = ["bridge-evm", chain?.chainId, chain?.bridge, chain?.token, address,
        approvalBlock === undefined ? undefined : approvalHash];
    const state = useQuery({
        queryKey: stateKey,
        queryFn: () => {
            if (!chain || !address) throw new Error("Connect the source EVM account.");
            return getEvmBridgeState(chain, address, approvalBlock);
        },
        enabled: !!chain && !!address && isSource,
        refetchInterval: 15_000,
        retry: false,
    });
    return {
        connection, address, disconnected: selection === null,
        state,
        approvalBlock,
        approvalHash: isSource ? approvalHash : undefined,
        approvalResult: isSource ? approval.data : undefined,
        approvalLookupFailed: approval.isError,
        refreshingAllowance: approvalBlock !== undefined &&
            (state.isPending || state.error instanceof ApprovalBlockNotReachedError),
        stopTrackingApproval: () => {
            if (!approvalHash || queryClient.getQueryData(approvalReceipt.queryKey)) return;
            queryClient.setQueryData<Hash | null>(approvalKey, (current) => current === approvalHash ? null : current);
        },
        trackApproval: async (hash: Hash) => {
            queryClient.setQueryData(approvalKey, hash);
            const observer = new QueryObserver(queryClient, approvalReceiptOptions(chain, hash));
            let timeout: ReturnType<typeof setTimeout> | undefined;
            try {
                await new Promise<void>((resolve) => {
                    // Preserve the previous submission guard window while the form tracks longer waits.
                    timeout = setTimeout(resolve, EVM_APPROVAL_WAIT_MS);
                    observer.subscribe(({ data }) => { if (data) resolve(); });
                    if (observer.getCurrentResult().data) resolve();
                });
            } finally {
                clearTimeout(timeout);
                observer.destroy();
            }
        },
    };
}
