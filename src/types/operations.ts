import type { EvmBridgeChain } from "bridge/routes";

export enum OperationKind {
    TRANSFER = "transfer",
    DEPLOY = "deploy",
    EXPLORE = "explore",
    BRIDGE_ASI_LOCK = "bridge-asi-lock",
    BRIDGE_EVM_APPROVE = "bridge-evm-approve",
    BRIDGE_EVM_LOCK = "bridge-evm-lock",
}

export enum OperationStage {
    SIGNING = "signing",
    SUBMITTING = "submitting",
    AWAITING_CONFIRMATION = "awaiting-confirmation",
    AWAITING_BRIDGE_SOURCE = "awaiting-bridge-source",
    AWAITING_EVM_APPROVAL = "awaiting-evm-approval",
}

interface IOperationBase {
    id: string;
    kind: OperationKind;
    networkId: string;
    accountId: string | null;
    walletId: string | null;
    startedAt: number;
}

export interface IPendingOperation extends IOperationBase {
    stage: OperationStage.SIGNING | OperationStage.SUBMITTING;
}

export interface ISubmittedOperation extends IOperationBase {
    stage: OperationStage.AWAITING_CONFIRMATION;
    transactionId: string;
}

export interface IBridgeSourceOperation extends IOperationBase {
    stage: OperationStage.AWAITING_BRIDGE_SOURCE;
    bridgeTransferId: string;
}

export interface IEvmApprovalTracking {
    scope: string;
    chainId: EvmBridgeChain["chainId"];
    transactionId: `0x${string}`;
    sender: `0x${string}`;
    token: `0x${string}`;
    input: `0x${string}`;
    startBlock: string;
    expiresAt: number;
}

export interface IEvmApprovalOperation extends IOperationBase, IEvmApprovalTracking {
    stage: OperationStage.AWAITING_EVM_APPROVAL;
    nonce?: number;
}

export type TEvmApprovalIssue = "failed" | "unverified";

export type TOperation =
    | IPendingOperation
    | ISubmittedOperation
    | IBridgeSourceOperation
    | IEvmApprovalOperation;

export type TOperationStart = Pick<
    IPendingOperation,
    "kind" | "networkId" | "accountId" | "walletId" | "stage"
>;

export type TOperationStageChange =
    | Pick<IPendingOperation, "id" | "stage">
    | Pick<ISubmittedOperation, "id" | "stage" | "transactionId">
    | Pick<IBridgeSourceOperation, "id" | "stage" | "bridgeTransferId">
    | (Pick<IEvmApprovalOperation, "id" | "stage"> & IEvmApprovalTracking);

export type TOperationLookup = Pick<
    TOperation,
    "kind" | "networkId" | "accountId"
>;
