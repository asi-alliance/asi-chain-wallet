import { useEffect, useRef, useState } from "react";
import { useSelector } from "react-redux";
import { skipToken } from "@reduxjs/toolkit/query/react";
import {
    DeployStatus,
    getErrorMessage,
    isIntegerInRange,
} from "@asichain/asi-wallet-sdk";
import { isUnknownSubmissionOutcome } from "sdk";
import { RootState } from "store";
import { useAppDispatch } from "store/hooks";
import {
    deployWatchCleared,
    selectAccountById,
    selectDeployWatch,
    selectSelectedAccountId,
    selectSelectedNetworkNativeTokenDecimals,
    selectSelectedNetworkRevision,
    selectPhloTermsRevision,
    selectSelectedNetwork,
    selectWalletByAccountId,
} from "store/WalletsStore";
import {
    useGetBalanceQuery,
    useGetPhloTermsQuery,
} from "store/WalletsStore/api";
import {
    deployContract,
    exploreDeploy,
    getActiveNetworkRevision,
} from "store/WalletsStore/thunks";
import { selectIsOperationSubmitting } from "store/NetworkActivity";
import { OperationKind } from "types/operations";
import { IUnlockedAccountMeta } from "types/wallet";
import {
    canCoverDeployCost,
    getDeployCostAtomic,
    getPhloSettingsError,
} from "utils/deployFees";
import { useRestoredOperation } from "./useRestoredOperation";
import {
    IPasswordPromptProps,
    useWalletSessionAction,
} from "./useWalletSessionAction";

const NETWORK_CHANGED_ERROR =
    "Network changed while the deploy was awaiting confirmation. Check the details and deploy again.";
const MIN_PHLO_LIMIT = 1;
const MAX_PHLO_LIMIT = Number.MAX_SAFE_INTEGER;

export enum DeployEventTypes {
    DEPLOY_STARTED = "deploy-started",
    DEPLOY_OUTPUT_CLEARED = "deploy-output-cleared",
    DEPLOY_SUBMITTED = "deploy-submitted",
    DEPLOY_STATUS = "deploy-status",
    DEPLOY_CONFIRMED = "deploy-confirmed",
    DEPLOY_FAILED = "deploy-failed",
    DEPLOY_UNRESOLVED = "deploy-unresolved",
    EXPLORE_STARTED = "explore-started",
    EXPLORE_COMPLETED = "explore-completed",
    EXPLORE_FAILED = "explore-failed",
}

export type TDeployEvent =
    | { type: DeployEventTypes.DEPLOY_OUTPUT_CLEARED }
    | { type: DeployEventTypes.DEPLOY_STARTED; fileName?: string }
    | { type: DeployEventTypes.DEPLOY_SUBMITTED; deployId: string }
    | { type: DeployEventTypes.DEPLOY_STATUS; status: DeployStatus }
    | { type: DeployEventTypes.DEPLOY_CONFIRMED }
    | {
          type: DeployEventTypes.DEPLOY_FAILED;
          message: string;
          deployId?: string;
      }
    | { type: DeployEventTypes.DEPLOY_UNRESOLVED; message: string }
    | { type: DeployEventTypes.EXPLORE_STARTED; fileName?: string }
    | { type: DeployEventTypes.EXPLORE_COMPLETED; result: unknown }
    | { type: DeployEventTypes.EXPLORE_FAILED; message: string };

enum DeployConfirmationMods {
    DEPLOY = "deploy",
    EXPLORE = "explore",
}

interface IPendingDeployRequest {
    mode: DeployConfirmationMods.DEPLOY;
    term: string;
    fileName?: string;
    phloLimit: number;
    nativeTokenDecimals: number;
    networkRevision: string;
    walletId: string;
    account: IUnlockedAccountMeta;
    networkName: string;
    phloPrice: string;
}

interface IPendingExploreRequest {
    mode: DeployConfirmationMods.EXPLORE;
    term: string;
    fileName?: string;
}

type TPendingRequest = IPendingDeployRequest | IPendingExploreRequest;

export interface IUseDeployContractOptions {
    phloLimit: string;
    phloPrice: string;
    onEvent: (event: TDeployEvent) => void;
}

export interface IUseDeployContractResponse {
    account: IUnlockedAccountMeta | null;
    networkName: string;
    nativeTokenDecimals: number;
    pendingPhloLimit: string;
    pendingPhloPrice: string;
    isBalanceReady: boolean;
    isPhloSettingsValid: boolean;
    isBlockedByAnotherChainOperation: boolean;
    submittedDeployId: string;
    submittedDeployStatus: string;
    unresolvedReason: string;
    failedReason: string;
    pendingTerm: string;
    pendingFileName?: string;
    isProcessing: boolean;
    isWaitingForConfirmation: boolean;
    isDeployConfirmed: boolean;
    isDeployConfirmationOpen: boolean;
    isExploreConfirmationOpen: boolean;
    passwordPrompt: IPasswordPromptProps;
    requestDeploy: (term: string, fileName?: string) => void;
    requestExplore: (term: string, fileName?: string) => void;
    confirmDeploy: () => void;
    confirmExplore: () => void;
    cancel: () => void;
}

const parsePhloLimit = (value: string): number | null => {
    const parsed = Number(value.trim());

    return isIntegerInRange(parsed, MIN_PHLO_LIMIT, MAX_PHLO_LIMIT)
        ? parsed
        : null;
};

export const useDeployContract = ({
    phloLimit,
    phloPrice,
    onEvent,
}: IUseDeployContractOptions): IUseDeployContractResponse => {
    const dispatch = useAppDispatch();
    const selectedAccountId = useSelector(selectSelectedAccountId);
    const account = useSelector((state: RootState) =>
        selectedAccountId ? selectAccountById(state, selectedAccountId) : null,
    );
    const wallet = useSelector((state: RootState) =>
        selectedAccountId
            ? selectWalletByAccountId(state, selectedAccountId)
            : null,
    );
    const { name: networkName, nodeApiProfile } = useSelector(
        selectSelectedNetwork,
    );
    const nativeTokenDecimals = useSelector(
        selectSelectedNetworkNativeTokenDecimals,
    );
    const networkRevision = useSelector(selectSelectedNetworkRevision);
    const phloTermsRevision = useSelector(selectPhloTermsRevision);
    const isOperationSubmitting = useSelector(selectIsOperationSubmitting);
    const { currentData: balance, isError: isBalanceError } =
        useGetBalanceQuery(
            selectedAccountId
                ? { accountId: selectedAccountId, networkRevision }
                : skipToken,
        );

    const isBalanceReady = balance !== undefined && !isBalanceError;

    const {
        currentData: phloTerms,
        isError: isPhloTermsError,
        isFetching: isPhloTermsFetching,
    } = useGetPhloTermsQuery(phloTermsRevision);
    const phloSettingsError = isPhloTermsError
        ? "The network phlo terms are unavailable"
        : phloTerms && !isPhloTermsFetching
          ? getPhloSettingsError(phloLimit, phloPrice, phloTerms, nodeApiProfile)
          : "The network phlo terms are still loading";

    const [pendingRequest, setPendingRequest] =
        useState<TPendingRequest | null>(null);
    const [isConfirmationOpen, setIsConfirmationOpen] = useState(false);
    const [isExploring, setIsExploring] = useState(false);
    const [submittedDeployId, setSubmittedDeployId] = useState("");
    const confirmationSubmittedRef = useRef(false);

    const pendingDeploy: IPendingDeployRequest | null =
        pendingRequest?.mode === DeployConfirmationMods.DEPLOY
            ? pendingRequest
            : null;
    const isDeployPending = pendingDeploy !== null;

    const deployWatch = useSelector((state: RootState) =>
        submittedDeployId ? selectDeployWatch(state, submittedDeployId) : null,
    );

    const isDeployConfirmed = deployWatch?.status === DeployStatus.FINALIZED;
    const isWaitingForConfirmation =
        !!deployWatch &&
        !isDeployConfirmed &&
        !deployWatch.unresolvedReason &&
        !deployWatch.failedReason;

    const onEventRef = useRef(onEvent);

    useEffect(() => {
        onEventRef.current = onEvent;
    });

    const emit = (event: TDeployEvent): void => {
        onEventRef.current(event);
    };

    const isDeploySubmitting = useRestoredOperation(
        OperationKind.DEPLOY,
        {
            onRestore: (deployId: string): void => {
                setSubmittedDeployId(deployId);
                emit({ type: DeployEventTypes.DEPLOY_SUBMITTED, deployId });
            },
            onScopeChange: (): void => {
                setPendingRequest(null);
                confirmationSubmittedRef.current = false;
                setSubmittedDeployId("");

                emit({ type: DeployEventTypes.DEPLOY_OUTPUT_CLEARED });
            },
            onFailure: (message: string, error: unknown): void => {
                if (isUnknownSubmissionOutcome(error)) {
                    emit({ type: DeployEventTypes.DEPLOY_UNRESOLVED, message });

                    return;
                }

                emit({ type: DeployEventTypes.DEPLOY_FAILED, message });
            },
        },
    );

    useEffect(() => {
        if (!deployWatch) {
            return;
        }

        if (deployWatch.failedReason) {
            emit({
                type: DeployEventTypes.DEPLOY_FAILED,
                message: deployWatch.failedReason,
                deployId: submittedDeployId,
            });

            return;
        }

        if (deployWatch.unresolvedReason) {
            emit({
                type: DeployEventTypes.DEPLOY_UNRESOLVED,
                message: deployWatch.unresolvedReason,
            });

            return;
        }

        emit({
            type: DeployEventTypes.DEPLOY_STATUS,
            status: deployWatch.status,
        });

        if (deployWatch.status === DeployStatus.FINALIZED) {
            emit({ type: DeployEventTypes.DEPLOY_CONFIRMED });
        }
    }, [deployWatch]);

    const walletId = wallet?.id;

    const clearDeployWatch = (): void => {
        if (!submittedDeployId) {
            return;
        }

        dispatch(deployWatchCleared(submittedDeployId));
        setSubmittedDeployId("");
    };

    const deployAction = useWalletSessionAction({
        walletId: pendingDeploy?.walletId ?? walletId,
        action: (password?: string) => {
            if (
                pendingRequest?.mode !== DeployConfirmationMods.DEPLOY ||
                !pendingRequest.walletId
            ) {
                throw new Error("Deploy details are missing. Please retry.");
            }

            if (
                pendingRequest.networkRevision !==
                dispatch(getActiveNetworkRevision())
            ) {
                throw new Error(NETWORK_CHANGED_ERROR);
            }

            clearDeployWatch();
            emit({
                type: DeployEventTypes.DEPLOY_STARTED,
                fileName: pendingRequest.fileName,
            });

            return dispatch(
                deployContract({
                    walletId: pendingRequest.walletId,
                    accountId: pendingRequest.account.id,
                    term: pendingRequest.term,
                    phloLimit: pendingRequest.phloLimit,
                    phloPrice: pendingRequest.phloPrice,
                    password,
                }),
            ).unwrap();
        },
        onSuccess: ({ deployId }) => {
            confirmationSubmittedRef.current = false;
            setPendingRequest(null);
            setSubmittedDeployId(deployId);
            emit({ type: DeployEventTypes.DEPLOY_SUBMITTED, deployId });
        },
        onError: (message: string, error?: unknown) => {
            confirmationSubmittedRef.current = false;
            setPendingRequest(null);

            if (isUnknownSubmissionOutcome(error)) {
                emit({ type: DeployEventTypes.DEPLOY_UNRESOLVED, message });

                return;
            }

            emit({ type: DeployEventTypes.DEPLOY_FAILED, message });
        },
        errorFallback: "Deploy failed",
    });

    const isProcessing =
        deployAction.isRunning || isExploring || isDeploySubmitting;

    const cancel = (): void => {
        confirmationSubmittedRef.current = false;
        setIsConfirmationOpen(false);
        deployAction.passwordPrompt.onClose();
        setPendingRequest(null);
    };

    const requestDeploy = (term: string, fileName?: string): void => {
        if (isOperationSubmitting || confirmationSubmittedRef.current || isConfirmationOpen || deployAction.isRunning || isExploring) {
            return;
        }
        if (!walletId || !selectedAccountId || !account) {
            emit({
                type: DeployEventTypes.DEPLOY_FAILED,
                message: "Session expired. Please login again.",
            });

            return;
        }

        if (!isBalanceReady) {
            emit({
                type: DeployEventTypes.DEPLOY_FAILED,
                message: "Deploy aborted: account balance is unavailable",
            });

            return;
        }

        if (phloSettingsError) {
            emit({
                type: DeployEventTypes.DEPLOY_FAILED,
                message: `Deploy aborted: ${phloSettingsError}`,
            });

            return;
        }

        const phloLimitValue = parsePhloLimit(phloLimit);
        const phloPriceValue = phloPrice.trim();
        const minGasCost = phloLimitValue === null
            ? null
            : getDeployCostAtomic(phloLimitValue, phloPriceValue);

        if (phloLimitValue === null || minGasCost === null) {
            emit({
                type: DeployEventTypes.DEPLOY_FAILED,
                message: "Deploy aborted: invalid phlo settings",
            });

            return;
        }

        if (!canCoverDeployCost(balance!, minGasCost, nativeTokenDecimals)) {
            emit({
                type: DeployEventTypes.DEPLOY_FAILED,
                message: "Deploy aborted: insufficient balance",
            });

            return;
        }

        setPendingRequest({
            mode: DeployConfirmationMods.DEPLOY,
            term,
            fileName,
            phloLimit: phloLimitValue,
            phloPrice: phloPriceValue,
            nativeTokenDecimals,
            networkRevision,
            walletId,
            account,
            networkName,
        });
        setIsConfirmationOpen(true);
    };

    const requestExplore = (term: string, fileName?: string): void => {
        if (isOperationSubmitting || confirmationSubmittedRef.current || isConfirmationOpen || deployAction.isRunning || isExploring) {
            return;
        }
        setPendingRequest({
            mode: DeployConfirmationMods.EXPLORE,
            term,
            fileName,
        });
        setIsConfirmationOpen(true);
    };

    const executeExplore = async (): Promise<void> => {
        if (pendingRequest?.mode !== DeployConfirmationMods.EXPLORE) {
            return;
        }

        const { term, fileName } = pendingRequest;

        setPendingRequest(null);
        setIsExploring(true);
        emit({ type: DeployEventTypes.EXPLORE_STARTED, fileName });

        try {
            const result: unknown = await dispatch(exploreDeploy(term));

            emit({ type: DeployEventTypes.EXPLORE_COMPLETED, result });
        } catch (exploreError: unknown) {
            emit({
                type: DeployEventTypes.EXPLORE_FAILED,
                message: getErrorMessage(exploreError, "Explore failed"),
            });
        } finally {
            setIsExploring(false);
            confirmationSubmittedRef.current = false;
        }
    };

    const confirmDeploy = (): void => {
        if (!isConfirmationOpen || confirmationSubmittedRef.current || !isDeployPending) {
            return;
        }
        confirmationSubmittedRef.current = true;
        setIsConfirmationOpen(false);

        void deployAction.run();
    };

    const confirmExplore = (): void => {
        if (!isConfirmationOpen || confirmationSubmittedRef.current || pendingRequest?.mode !== DeployConfirmationMods.EXPLORE) {
            return;
        }
        confirmationSubmittedRef.current = true;
        setIsConfirmationOpen(false);

        void executeExplore();
    };

    return {
        account: pendingDeploy?.account ?? account,
        networkName: pendingDeploy?.networkName ?? networkName,
        nativeTokenDecimals:
            pendingDeploy?.nativeTokenDecimals ?? nativeTokenDecimals,
        pendingPhloLimit: pendingDeploy
            ? String(pendingDeploy.phloLimit)
            : phloLimit,
        pendingPhloPrice: pendingDeploy?.phloPrice ?? phloPrice,
        isBalanceReady,
        isPhloSettingsValid: !phloSettingsError,
        isBlockedByAnotherChainOperation: isOperationSubmitting && !isProcessing,
        submittedDeployId,
        submittedDeployStatus: deployWatch?.status ?? "",
        unresolvedReason: deployWatch?.unresolvedReason ?? "",
        failedReason: deployWatch?.failedReason ?? "",
        pendingTerm: pendingRequest?.term ?? "",
        pendingFileName: pendingRequest?.fileName,
        isProcessing,
        isWaitingForConfirmation,
        isDeployConfirmed,
        isDeployConfirmationOpen: isConfirmationOpen && isDeployPending,
        isExploreConfirmationOpen:
            isConfirmationOpen &&
            pendingRequest?.mode === DeployConfirmationMods.EXPLORE,
        passwordPrompt: deployAction.passwordPrompt,
        requestDeploy,
        requestExplore,
        confirmDeploy,
        confirmExplore,
        cancel,
    };
};
