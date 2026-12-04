import { createSelector, createSlice, PayloadAction } from "@reduxjs/toolkit";
import { generateRandomId, NetworkId } from "@asichain/asi-wallet-sdk";
import { RootState } from "store";
import { loginWithPassword, logout } from "store/Auth/thunks";
import {
    IBridgeSourceOperation,
    IEvmApprovalOperation,
    IPendingOperation,
    OperationKind,
    OperationStage,
    TEvmApprovalIssue,
    TOperation,
    TOperationLookup,
    TOperationStageChange,
    TOperationStart,
} from "types/operations";

interface NetworkActivityState {
    busyNetworkIds: NetworkId[];
    operations: Record<string, TOperation>;
    evmApprovalIssues: Partial<Record<string, TEvmApprovalIssue>>;
}

interface INetworkBusyChangedPayload {
    networkId: NetworkId;
    busy: boolean;
}

const initialState: NetworkActivityState = {
    busyNetworkIds: [],
    operations: {},
    evmApprovalIssues: {},
};

const isBridgeOperation = (operation: TOperation): boolean =>
    operation.kind === OperationKind.BRIDGE_ASI_LOCK ||
    operation.kind === OperationKind.BRIDGE_EVM_APPROVE ||
    operation.kind === OperationKind.BRIDGE_EVM_LOCK;

const networkActivitySlice = createSlice({
    name: "network-activity",
    initialState,
    reducers: {
        busyNetworksSynced: (state, action: PayloadAction<NetworkId[]>) => {
            state.busyNetworkIds = action.payload;
        },
        networkBusyChanged: (
            state,
            action: PayloadAction<INetworkBusyChangedPayload>,
        ) => {
            const { networkId, busy } = action.payload;
            const isAlreadyBusy = state.busyNetworkIds.includes(networkId);

            if (busy && !isAlreadyBusy) {
                state.busyNetworkIds.push(networkId);
            }

            if (!busy && isAlreadyBusy) {
                state.busyNetworkIds = state.busyNetworkIds.filter(
                    (busyNetworkId: NetworkId) => busyNetworkId !== networkId,
                );
            }
        },
        operationStarted: {
            reducer: (state, action: PayloadAction<IPendingOperation>) => {
                state.operations[action.payload.id] = action.payload;
            },
            prepare: (operation: TOperationStart) => ({
                payload: {
                    ...operation,
                    id: generateRandomId(),
                    startedAt: Date.now(),
                },
            }),
        },
        operationStageChanged: (
            state,
            action: PayloadAction<TOperationStageChange>,
        ) => {
            const operation = state.operations[action.payload.id];

            if (!operation) {
                return;
            }

            state.operations[action.payload.id] = {
                ...operation,
                ...action.payload,
            };
        },
        operationSettled: (state, action: PayloadAction<string>) => {
            delete state.operations[action.payload];
        },
        evmApprovalNonceObserved: (
            state,
            action: PayloadAction<{ id: string; nonce: number }>,
        ) => {
            const { id, nonce } = action.payload;
            const operation = state.operations[id];

            if (operation?.stage === OperationStage.AWAITING_EVM_APPROVAL) {
                operation.nonce = nonce;
            }
        },
        evmApprovalFinished: (
            state,
            action: PayloadAction<{ id: string; issue?: TEvmApprovalIssue }>,
        ) => {
            const { id, issue } = action.payload;
            const operation = state.operations[id];

            if (operation?.stage !== OperationStage.AWAITING_EVM_APPROVAL) {
                return;
            }

            if (issue) {
                state.evmApprovalIssues[operation.scope] = issue;
            }

            delete state.operations[id];
        },
        evmApprovalIssueCleared: (state, action: PayloadAction<string>) => {
            delete state.evmApprovalIssues[action.payload];
        },
    },
    extraReducers: (builder) => {
        builder.addCase(loginWithPassword.fulfilled, (state, action) => {
            for (const operation of Object.values(state.operations)) {
                if (
                    !isBridgeOperation(operation) &&
                    operation.walletId !== null &&
                    operation.walletId !== action.payload.wallet.id
                ) {
                    delete state.operations[operation.id];
                }
            }
        });
        builder.addCase(logout.fulfilled, (state) => {
            for (const operation of Object.values(state.operations)) {
                if (!isBridgeOperation(operation)) {
                    delete state.operations[operation.id];
                }
            }
        });
    },
});

export const selectBusyNetworkIds = (state: RootState): NetworkId[] =>
    state.networkActivity.busyNetworkIds;

export const selectIsNetworkBusy = (
    state: RootState,
    networkId: NetworkId,
): boolean => state.networkActivity.busyNetworkIds.includes(networkId);

const selectOperationsById = (state: RootState): Record<string, TOperation> =>
    state.networkActivity.operations;

export const selectActiveOperations = createSelector(
    [selectOperationsById],
    (operations: Record<string, TOperation>): TOperation[] =>
        Object.values(operations),
);

export const selectBridgeSourceOperations = createSelector(
    [selectActiveOperations],
    (operations: TOperation[]): IBridgeSourceOperation[] =>
        operations.filter(
            (operation: TOperation): operation is IBridgeSourceOperation =>
                operation.stage === OperationStage.AWAITING_BRIDGE_SOURCE,
        ),
);

export const selectEvmApprovalsAwaitingReceipt = createSelector(
    [selectActiveOperations],
    (operations: TOperation[]): IEvmApprovalOperation[] =>
        operations.filter(
            (operation: TOperation): operation is IEvmApprovalOperation =>
                operation.stage === OperationStage.AWAITING_EVM_APPROVAL,
        ),
);

export const selectHasEvmApprovalInProgress = (
    state: RootState,
    networkId: string,
    accountId: string,
): boolean =>
    selectActiveOperations(state).some(
        (operation: TOperation) =>
            operation.kind === OperationKind.BRIDGE_EVM_APPROVE &&
            operation.networkId === networkId &&
            operation.accountId?.toLowerCase() === accountId.toLowerCase(),
    );

export const selectEvmApprovalIssue = (
    state: RootState,
    scope: string,
): TEvmApprovalIssue | undefined => state.networkActivity.evmApprovalIssues[scope];

const selectHasRegisteredOperations = (state: RootState): boolean =>
    Object.keys(state.networkActivity.operations).length > 0;

const selectHasSubmittingOperations = (state: RootState): boolean =>
    selectActiveOperations(state).some(
        (operation: TOperation) =>
            operation.stage === OperationStage.SIGNING ||
            operation.stage === OperationStage.SUBMITTING,
    );

const selectIsSelectedNetworkBusy = (state: RootState): boolean =>
    selectIsNetworkBusy(state, state.walletsStore.selectedNetwork.id);

export const selectHasOperationInProgress = (state: RootState): boolean =>
    selectHasRegisteredOperations(state) || selectIsSelectedNetworkBusy(state);

export const selectIsOperationSubmitting = (state: RootState): boolean =>
    selectHasSubmittingOperations(state) || selectIsSelectedNetworkBusy(state);

export const selectOperationById = (
    state: RootState,
    id: string,
): TOperation | null => state.networkActivity.operations[id] ?? null;

export const selectLatestAccountOperation = (
    state: RootState,
    { kind, networkId, accountId }: TOperationLookup,
): TOperation | null =>
    selectActiveOperations(state)
        .filter(
            (operation: TOperation) =>
                operation.kind === kind &&
                operation.networkId === networkId &&
                operation.accountId === accountId,
        )
        .reduce<TOperation | null>(
            (latest: TOperation | null, operation: TOperation) =>
                !latest || operation.startedAt > latest.startedAt
                    ? operation
                    : latest,
            null,
        );

export const {
    busyNetworksSynced,
    networkBusyChanged,
    operationStarted,
    operationStageChanged,
    operationSettled,
    evmApprovalNonceObserved,
    evmApprovalFinished,
    evmApprovalIssueCleared,
} = networkActivitySlice.actions;

export default networkActivitySlice.reducer;
