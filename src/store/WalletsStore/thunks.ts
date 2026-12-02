import {
    deployStatusChanged,
    deployWatchFailed,
    deployWatchUnresolved,
    IAccountDefaultUpdateFieldsPayload,
    selectIsNetworkSettingsLocked,
    selectSelectedAccountId,
    selectSelectedNetworkId,
} from ".";
import { AnyAction } from "@reduxjs/toolkit";
import {
    BRIDGE_LOCK_MAX_GAS_COST,
    BRIDGE_LOCK_PHLO_LIMIT,
    BRIDGE_LOCK_PHLO_PRICE,
    RChainService,
} from "services/rchain";
import {
    IAccountMeta,
    IUnlockedAccountMeta,
    IWalletMeta,
    Network,
    TCustomNetwork,
} from "types/wallet";
import {
    Address,
    DeployStatus,
    IDeployStatusResult,
    IDeployWatchCallbacks,
    INetworkConfig,
    INetworkUpdate,
    NetworkId,
    NetworkName,
    SignedResult,
    getErrorMessage,
    IKeyfileImportPreview,
    IWalletKeyfile,
} from "@asichain/asi-wallet-sdk";
import {
    getDeployVerdictMessage,
    IWalletActionError,
    SdkWalletService,
    toWalletActionError,
} from "sdk";
import { WalletPreferencesStorage } from "services/walletPreferences";
import { RootState } from "store";
import { createAppAsyncThunk, TAppThunk } from "store/appThunk";
import {
    operationSettled,
    operationStageChanged,
    selectHasOperationInProgress,
} from "store/NetworkActivity";
import { runRegisteredOperation } from "store/NetworkActivity/thunks";
import { OperationKind, OperationStage } from "types/operations";
import { walletsApi, WalletsApiTags } from "./api";
import {
    getNetworkRevision,
    getUnlockedAccountFromWalletsMeta,
    getUnlockedWalletAndAccountFromWalletsMeta,
} from "./helpers";

const NETWORK_SETTINGS_LOCKED_ERROR: string =
    "Network settings cannot be changed while an operation is awaiting confirmation";

const FALLBACK_SEND_TRANSACTION_UNRESOLVED_MESSAGE: string =
    "The wallet stopped tracking this transfer before it was finalized";

const FALLBACK_DEPLOY_CONTRACT_UNRESOLVED_MESSAGE: string =
    "The wallet stopped tracking this deploy before it was finalized";

interface IDeployWatchCallbacksOptions {
    deployId: string;
    operationId: string;
    dispatch: (action: AnyAction) => void;
    invalidateAccountData: () => void;
    fallbackUnresolvedMessage: string;
}

const buildDeployWatchCallbacks = ({
    deployId,
    operationId,
    dispatch,
    invalidateAccountData,
    fallbackUnresolvedMessage,
}: IDeployWatchCallbacksOptions): IDeployWatchCallbacks => ({
    onStatus: (result: IDeployStatusResult) =>
        dispatch(
            deployStatusChanged({
                deployId,
                status:
                    result.status === DeployStatus.CHECK_ERROR
                        ? DeployStatus.DEPLOYING
                        : result.status,
            }),
        ),
    onConfirmed: () => {
        dispatch(
            deployStatusChanged({ deployId, status: DeployStatus.FINALIZED }),
        );
        dispatch(operationSettled(operationId));
        invalidateAccountData();
    },
    onError: (error: Error) => {
        const verdict: string | undefined = getDeployVerdictMessage(error);

        dispatch(
            verdict
                ? deployWatchFailed({ deployId, reason: verdict })
                : deployWatchUnresolved({
                      deployId,
                      reason: getErrorMessage(error, fallbackUnresolvedMessage),
                  }),
        );
        dispatch(operationSettled(operationId));
        invalidateAccountData();
    },
});

export const loadWalletsFromStorage = createAppAsyncThunk(
    "wallets-store/loadWalletsFromStorage",
    (_, { extra: { walletService } }) => walletService.loadWallets(),
);

export interface IImportKeyfileAccountsPayload {
    keyfile: string;
    password: string;
    accountIndexes?: number[];
}

export const importKeyfileAccounts = createAppAsyncThunk<
    IWalletMeta,
    IImportKeyfileAccountsPayload
>(
    "wallets-store/importKeyfileAccounts",
    async (
        { keyfile, password, accountIndexes },
        { extra: { walletService } },
    ) => {
        const { signerId } = await walletService.importKeyfileAccounts(
            keyfile,
            password,
            accountIndexes ? { accountIndexes } : undefined,
        );

        return walletService.getWalletMetaBySignerId(signerId);
    },
);

export interface IAccountRemovePayload {
    walletId: string;
    accountId: string;
}

export interface IAccountUpdateNamePayload extends IAccountDefaultUpdateFieldsPayload {
    name: string;
}

export interface IAccountUpdateNameResponse {
    account: IAccountMeta;
    name: string;
}

export interface IAccountDefaultGetFieldsPayload {
    accountId: string;
}

export interface IAccountGetBalanceResponse extends IAccountDefaultGetFieldsPayload {
    balance: string;
}

export interface ITransferPayload {
    walletId: string;
    accountId: string;
    to: Address;
    amount: string;
    password?: string;
}

export interface IAddNetworkPayload {
    name: NetworkName;
    config: INetworkConfig;
}

export interface ICustomNetworkDefaultGetFieldsPayload {
    id: NetworkId;
}

export interface IUpdateNetworkPayload extends ICustomNetworkDefaultGetFieldsPayload {
    update: INetworkUpdate;
}

export interface IRemoveNetworkResponse extends ICustomNetworkDefaultGetFieldsPayload {
    selectedNetworkId: NetworkId;
}

export interface IInitializeNetworksResponse {
    customNetworks: TCustomNetwork[];
    selectedNetwork: TCustomNetwork | null;
}

export const selectAccount = createAppAsyncThunk<
    string,
    string,
    { rejectValue: string }
>(
    "wallets-store/selectAccount",
    (accountId: string, { getState, rejectWithValue }) => {
        const walletAndAccount = getUnlockedWalletAndAccountFromWalletsMeta(
            getState().walletsStore.wallets,
            accountId,
        );

        if (!walletAndAccount) {
            return rejectWithValue(
                "walletsStoreSlice.selectAccount: Account not found in any unlocked wallet",
            );
        }

        const { wallet, account } = walletAndAccount;

        WalletPreferencesStorage.setSelectedAccountId(
            wallet.signerId,
            account.id,
        );

        return account.id;
    },
);

export const removeWallet = createAppAsyncThunk(
    "walletsStore/removeWallet",
    async (
        { walletId }: { walletId: string },
        { rejectWithValue, extra: { walletService } },
    ) => {
        try {
            const removedWallet = await walletService.removeWallet(walletId);
            const removedSignerId = removedWallet.getSigner().getId();

            WalletPreferencesStorage.removeSigner(removedSignerId);

            return {
                removedWalletId: removedWallet.getId(),
                removedSignerId,
            };
        } catch (error) {
            return rejectWithValue(error);
        }
    },
);

export interface IAccountRemoveResponse extends IAccountRemovePayload {
    selectedAccountId: string | null;
}

export const removeAccount = createAppAsyncThunk<
    IAccountRemoveResponse,
    IAccountRemovePayload
>(
    "walletsStore/removeAccount",
    async (
        { walletId, accountId }: IAccountRemovePayload,
        { getState, rejectWithValue, extra: { walletService } },
    ) => {
        try {
            await walletService.removeAccount(walletId, accountId);

            const { wallets, selectedAccountId } = getState().walletsStore;

            const wallet: IWalletMeta | undefined = wallets.find(
                (walletMeta: IWalletMeta) => walletMeta.id === walletId,
            );

            if (!wallet) {
                return { walletId, accountId, selectedAccountId };
            }

            if (selectedAccountId !== accountId) {
                return { walletId, accountId, selectedAccountId };
            }

            const nextSelectedAccountId: string | null =
                wallet.accounts.find(
                    (accountMeta: IAccountMeta) => accountMeta.id !== accountId,
                )?.id ?? null;

            if (nextSelectedAccountId) {
                WalletPreferencesStorage.setSelectedAccountId(
                    wallet.signerId,
                    nextSelectedAccountId,
                );

                return {
                    walletId,
                    accountId,
                    selectedAccountId: nextSelectedAccountId,
                };
            }

            WalletPreferencesStorage.removeSigner(wallet.signerId);

            return {
                walletId,
                accountId,
                selectedAccountId: nextSelectedAccountId,
            };
        } catch (error) {
            return rejectWithValue(error);
        }
    },
);

export const updateAccountName = createAppAsyncThunk<
    Omit<IAccountUpdateNamePayload, "walletId">,
    IAccountUpdateNamePayload
>(
    "walletsStore/updateAccountName",
    async (
        payload: IAccountUpdateNamePayload,
        { rejectWithValue, getState, extra: { walletService } },
    ) => {
        try {
            const { walletId, accountId, name } = payload;

            const targetAccount: IAccountMeta | null =
                getUnlockedAccountFromWalletsMeta(
                    getState().walletsStore.wallets,
                    accountId,
                );

            if (!targetAccount) {
                return rejectWithValue(
                    "walletsStoreSlice.updateAccountName: Incorrect account id",
                );
            }

            await walletService.renameAccount(walletId, accountId, name);

            return {
                accountId,
                name,
            };
        } catch (error: unknown) {
            return rejectWithValue(error);
        }
    },
);

export const initializeNetworks = createAppAsyncThunk<IInitializeNetworksResponse>(
    "walletsStore/initializeNetworks",
    (_, { extra: { walletService } }) => {
        const customNetworks: TCustomNetwork[] =
            walletService.getCustomNetworks();

        const persistedNetworkId =
            WalletPreferencesStorage.getSelectedNetworkId();

        const persistedCustomNetwork =
            customNetworks.find(
                (network: TCustomNetwork) => network.id === persistedNetworkId,
            ) ?? null;

        if (!persistedCustomNetwork) {
            return {
                customNetworks,
                selectedNetwork: null,
            };
        }

        try {
            walletService.setNetwork(persistedCustomNetwork.id);
        } catch (error) {
            console.error("Failed to restore selected network:", error);

            return {
                customNetworks,
                selectedNetwork: null,
            };
        }

        return {
            customNetworks,
            selectedNetwork: persistedCustomNetwork,
        };
    },
);

export const selectNetwork = createAppAsyncThunk<
    Network,
    ICustomNetworkDefaultGetFieldsPayload,
    { rejectValue: string }
>(
    "walletsStore/selectNetwork",
    (
        { id }: ICustomNetworkDefaultGetFieldsPayload,
        { getState, rejectWithValue, extra: { walletService } },
    ) => {
        const state: RootState = getState();

        if (selectHasOperationInProgress(state)) {
            return rejectWithValue(
                "Network cannot be changed while an operation is in progress",
            );
        }

        const { networks, selectedNetwork } = state.walletsStore;

        const network = networks.find(
            (networkMeta: Network) => networkMeta.id === id,
        );

        if (!network) {
            return rejectWithValue(`Unknown network "${id}"`);
        }

        if (selectedNetwork.id === network.id) {
            return network;
        }

        try {
            walletService.setNetwork(network.id);
        } catch (error) {
            return rejectWithValue(
                getErrorMessage(error, `Failed to switch to "${network.name}"`),
            );
        }

        WalletPreferencesStorage.setSelectedNetworkId(network.id);

        return network;
    },
);

export const addCustomNetwork = createAppAsyncThunk<
    TCustomNetwork,
    IAddNetworkPayload,
    { rejectValue: string }
>(
    "walletsStore/addCustomNetwork",
    async (
        { name, config }: IAddNetworkPayload,
        { rejectWithValue, extra: { walletService } },
    ) => {
        try {
            return await walletService.addCustomNetwork(name, config);
        } catch (error) {
            return rejectWithValue(
                getErrorMessage(error, "Failed to create custom network"),
            );
        }
    },
);

export const updateCustomNetwork = createAppAsyncThunk<
    TCustomNetwork,
    IUpdateNetworkPayload,
    { rejectValue: string }
>(
    "walletsStore/updateCustomNetwork",
    async (
        { id, update }: IUpdateNetworkPayload,
        { dispatch, getState, rejectWithValue, extra: { walletService } },
    ) => {
        if (selectIsNetworkSettingsLocked(getState(), id)) {
            return rejectWithValue(NETWORK_SETTINGS_LOCKED_ERROR);
        }

        try {
            const updatedNetwork = await walletService.updateCustomNetwork(
                id,
                update,
            );

            if (
                update.config &&
                getState().walletsStore.selectedNetwork.id === id
            ) {
                dispatch(
                    walletsApi.util.invalidateTags([
                        WalletsApiTags.BALANCE,
                        WalletsApiTags.HISTORY,
                    ]),
                );
            }

            return updatedNetwork;
        } catch (error) {
            return rejectWithValue(
                getErrorMessage(error, "Failed to update custom network"),
            );
        }
    },
);

export const removeCustomNetwork = createAppAsyncThunk<
    IRemoveNetworkResponse,
    ICustomNetworkDefaultGetFieldsPayload,
    { rejectValue: string }
>(
    "walletsStore/removeCustomNetwork",
    async (
        { id }: ICustomNetworkDefaultGetFieldsPayload,
        { getState, rejectWithValue, extra: { walletService } },
    ) => {
        if (selectIsNetworkSettingsLocked(getState(), id)) {
            return rejectWithValue(NETWORK_SETTINGS_LOCKED_ERROR);
        }

        try {
            await walletService.removeCustomNetwork(id);

            const selectedNetworkId: NetworkId =
                walletService.getActiveNetworkId();

            WalletPreferencesStorage.setSelectedNetworkId(selectedNetworkId);

            return {
                id,
                selectedNetworkId,
            };
        } catch (error) {
            return rejectWithValue(
                getErrorMessage(error, "Failed to remove custom network"),
            );
        }
    },
);

export const sendTransaction = createAppAsyncThunk<
    { deployId: string },
    ITransferPayload,
    { rejectValue: IWalletActionError }
>(
    "wallets-store/sendTransaction",
    async (
        { walletId, accountId, to, amount, password }: ITransferPayload,
        { getState, dispatch, rejectWithValue, extra: { walletService } },
    ) => {
        if (to.trim().toLowerCase().startsWith("0x")) {
            throw new Error("Sending to Ethereum addresses is not supported");
        }

        const fromAccount: IUnlockedAccountMeta | null =
            getUnlockedAccountFromWalletsMeta(
                getState().walletsStore.wallets,
                accountId,
            );

        if (!fromAccount) {
            throw new Error(
                "walletsStoreSlice.sendTransaction: Incorrect account id",
            );
        }

        try {
            return await dispatch(
                runRegisteredOperation(
                    {
                        kind: OperationKind.TRANSFER,
                        walletId,
                        networkId: getState().walletsStore.selectedNetwork.id,
                        accountId,
                        stage: OperationStage.SUBMITTING,
                    },
                    async (operationId: string) => {
                        const { deployId, subscribe } =
                            await walletService.transfer(
                                {
                                    walletId,
                                    accountId,
                                    to,
                                    amount,
                                },
                                password,
                            );

                        dispatch(
                            operationStageChanged({
                                id: operationId,
                                stage: OperationStage.AWAITING_CONFIRMATION,
                                transactionId: deployId,
                            }),
                        );

                        const invalidateAccountData = (): void => {
                            dispatch(
                                walletsApi.util.invalidateTags([
                                    {
                                        type: WalletsApiTags.BALANCE,
                                        id: accountId,
                                    },
                                    {
                                        type: WalletsApiTags.HISTORY,
                                        id: accountId,
                                    },
                                ]),
                            );
                        };

                        subscribe(
                            buildDeployWatchCallbacks({
                                deployId,
                                operationId,
                                dispatch,
                                invalidateAccountData,
                                fallbackUnresolvedMessage:
                                    FALLBACK_SEND_TRANSACTION_UNRESOLVED_MESSAGE,
                            }),
                        );

                        invalidateAccountData();

                        return { deployId };
                    },
                ),
            );
        } catch (error) {
            return rejectWithValue(toWalletActionError(error));
        }
    },
);

export interface IDeployContractPayload {
    walletId: string;
    accountId: string;
    term: string;
    phloLimit: number;
    password?: string;
}

export const deployContract = createAppAsyncThunk<
    { deployId: string },
    IDeployContractPayload,
    { rejectValue: IWalletActionError }
>(
    "wallets-store/deployContract",
    async (
        {
            walletId,
            accountId,
            term,
            phloLimit,
            password,
        }: IDeployContractPayload,
        { getState, dispatch, rejectWithValue, extra: { walletService } },
    ) => {
        const deployerAccount: IUnlockedAccountMeta | null =
            getUnlockedAccountFromWalletsMeta(
                getState().walletsStore.wallets,
                accountId,
            );

        if (!deployerAccount) {
            throw new Error(
                "walletsStoreSlice.deployContract: Incorrect account id",
            );
        }

        try {
            return await dispatch(
                runRegisteredOperation(
                    {
                        kind: OperationKind.DEPLOY,
                        walletId,
                        networkId: getState().walletsStore.selectedNetwork.id,
                        accountId,
                        stage: OperationStage.SUBMITTING,
                    },
                    async (operationId: string) => {
                        const { deployId, subscribe } =
                            await walletService.deploy(
                                { walletId, accountId, term, phloLimit },
                                password,
                            );

                        dispatch(
                            operationStageChanged({
                                id: operationId,
                                stage: OperationStage.AWAITING_CONFIRMATION,
                                transactionId: deployId,
                            }),
                        );

                        const invalidateAccountData = (): void => {
                            dispatch(
                                walletsApi.util.invalidateTags([
                                    {
                                        type: WalletsApiTags.BALANCE,
                                        id: accountId,
                                    },
                                    {
                                        type: WalletsApiTags.HISTORY,
                                        id: accountId,
                                    },
                                ]),
                            );
                        };

                        subscribe(
                            buildDeployWatchCallbacks({
                                deployId,
                                operationId,
                                dispatch,
                                invalidateAccountData,
                                fallbackUnresolvedMessage:
                                    FALLBACK_DEPLOY_CONTRACT_UNRESOLVED_MESSAGE,
                            }),
                        );

                        invalidateAccountData();

                        return { deployId };
                    },
                ),
            );
        } catch (error) {
            return rejectWithValue(toWalletActionError(error));
        }
    },
);

export interface IBridgeLockPayload {
    walletId: string;
    accountId: string;
    recipient: string;
    amount: string;
    destChainId: number;
    bridgeUri: string;
    password?: string;
    network: Network;
}

export const bridgeLock = createAppAsyncThunk<
    { deployId: string },
    IBridgeLockPayload
>(
    "wallets-store/bridgeLock",
    async (
        {
            walletId,
            accountId,
            recipient,
            amount,
            destChainId,
            bridgeUri,
            password,
            network,
        }: IBridgeLockPayload,
        { dispatch, extra: { walletService } },
    ) => {
        const rchain = new RChainService(
            network.validatorUrl,
            network.observerUrl,
            undefined,
            undefined,
            network.indexerUrl,
        );

        const atomicAmount: bigint = SdkWalletService.toAtomicAmount(amount);

        const lockTerm: string = rchain.buildBridgeLockTerm(
            atomicAmount.toString(),
            recipient,
            destChainId,
            bridgeUri,
        );

        return dispatch(
            runRegisteredOperation(
                {
                    kind: OperationKind.BRIDGE_ASI_LOCK,
                    walletId,
                    networkId: network.id,
                    accountId,
                    stage: OperationStage.SIGNING,
                },
                async (operationId: string) => {
                    const signedLock: SignedResult =
                        await walletService.signDeploy(
                            {
                                walletId,
                                accountId,
                                term: lockTerm,
                                phloLimit: BRIDGE_LOCK_PHLO_LIMIT,
                                phloPrice: BRIDGE_LOCK_PHLO_PRICE,
                            },
                            password,
                        );

                    const deployId: string = signedLock.signature;

                    dispatch(
                        operationStageChanged({
                            id: operationId,
                            stage: OperationStage.SUBMITTING,
                        }),
                    );

                    const reservation =
                        await walletService.addTransactionReservation(
                            {
                                walletId,
                                accountId,
                                kind: "deploy",
                                deployId,
                                term: lockTerm,
                                pendingAmount:
                                    atomicAmount + BRIDGE_LOCK_MAX_GAS_COST,
                                gasCost: BRIDGE_LOCK_MAX_GAS_COST,
                            },
                            password,
                        );

                    try {
                        await rchain.submitDeploy(signedLock);
                    } catch (error: unknown) {
                        await walletService
                            .removeTransactionReservation(
                                walletId,
                                reservation.id,
                            )
                            .catch((releaseError: unknown) =>
                                console.error(
                                    "bridgeLock: failed to release the reservation of the rejected deploy:",
                                    releaseError,
                                ),
                            );

                        throw error;
                    }

                    dispatch(
                        operationStageChanged({
                            id: operationId,
                            stage: OperationStage.AWAITING_CONFIRMATION,
                            transactionId: deployId,
                        }),
                    );

                    const invalidateAccountData = (): void => {
                        dispatch(
                            walletsApi.util.invalidateTags([
                                { type: WalletsApiTags.BALANCE, id: accountId },
                                { type: WalletsApiTags.HISTORY, id: accountId },
                            ]),
                        );
                    };

                    const settleLock = (): void => {
                        dispatch(operationSettled(operationId));
                        invalidateAccountData();
                    };

                    walletService.watchDeploy(deployId, {
                        onConfirmed: settleLock,
                        onError: settleLock,
                    });

                    invalidateAccountData();

                    return { deployId };
                },
            ),
        );
    },
);

export interface IExportWalletKeyfilePayload {
    walletId: string;
    password: string;
}

export const exportWalletKeyfile =
    ({
        walletId,
        password,
    }: IExportWalletKeyfilePayload): TAppThunk<Promise<IWalletKeyfile>> =>
    (_dispatch, _getState, { walletService }) =>
        walletService.exportWalletKeyfile(walletId, password);

export interface IPreviewKeyfileImportPayload {
    keyfile: string;
    password: string;
}

export const previewKeyfileImport =
    ({
        keyfile,
        password,
    }: IPreviewKeyfileImportPayload): TAppThunk<
        Promise<IKeyfileImportPreview>
    > =>
    (_dispatch, _getState, { walletService }) =>
        walletService.previewWalletKeyfileImport(keyfile, password);

export const exploreDeploy =
    (term: string): TAppThunk<Promise<unknown>> =>
    (dispatch, getState, { walletService }) => {
        const { auth, walletsStore } = getState();

        return dispatch(
            runRegisteredOperation(
                {
                    kind: OperationKind.EXPLORE,
                    networkId: walletsStore.selectedNetwork.id,
                    accountId: walletsStore.selectedAccountId,
                    walletId: auth.activeWalletId,
                    stage: OperationStage.SUBMITTING,
                },
                async (operationId) => {
                    const result = await walletService.exploreDeploy(term);
                    dispatch(operationSettled(operationId));

                    return result;
                },
            ),
        );
    };

export const getTransferGasReserve =
    (): TAppThunk<bigint> =>
    (_dispatch, _getState, { walletService }) =>
        walletService.getTransferGasReserve();

export const getActiveNetworkRevision =
    (): TAppThunk<string> =>
    (_dispatch, _getState, { walletService }) =>
        getNetworkRevision(walletService.getActiveNetwork());

export const checkWalletUnlocked =
    (walletId: string): TAppThunk<boolean> =>
    (_dispatch, _getState, { walletService }) =>
        walletService.isWalletUnlocked(walletId);

export const captureWalletSelectionGuard =
    (): TAppThunk<() => boolean> =>
    (_dispatch, getState) => {
        const state: RootState = getState();
        const accountId = selectSelectedAccountId(state);
        const networkId = selectSelectedNetworkId(state);

        return (): boolean => {
            const currentState: RootState = getState();

            return (
                selectSelectedAccountId(currentState) === accountId &&
                selectSelectedNetworkId(currentState) === networkId
            );
        };
    };
