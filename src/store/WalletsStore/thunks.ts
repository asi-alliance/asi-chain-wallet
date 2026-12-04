import {
    deployStatusChanged,
    deployWatchFailed,
    deployWatchUnresolved,
    IAccountDefaultUpdateFieldsPayload,
    selectActiveWallet,
    selectIsNetworkSettingsLocked,
    selectSelectedAccountId,
    selectSelectedAccount,
    selectSelectedNetworkRevision,
} from ".";
import { AnyAction } from "@reduxjs/toolkit";
import { normalizeTxId, validateBridgeQuote } from "bridge/api";
import { buildAsiBridgeLock, getAsiDeployTerms, submitAsiBridgeLock, AsiDeployTerms } from "bridge/asi";
import {
    BridgeTransfer,
    bridgeSourceKey,
    newBridgeTransfer,
    requireClearBridgeSource,
    saveBridgeTransfer,
    updateBridgeTransfer,
} from "bridge/activity";
import { asiNetworkMatches, BridgeEnvironment, bridgeRouteById, bridgeWritesEnabled, withAsiShard } from "bridge/routes";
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
    toExactAtomicAmount,
    getErrorMessage,
    IKeyfileImportPreview,
    IWalletKeyfile,
} from "@asichain/asi-wallet-sdk";
import {
    getDeployVerdictMessage,
    IWalletActionError,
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
    phloPrice: string;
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
            phloPrice,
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
                                { walletId, accountId, term, phloLimit, phloPrice },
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
    routeId: string;
    environment: BridgeEnvironment;
    recipient: string;
    atomicAmount: bigint;
    terms: AsiDeployTerms;
    networkRevision: string;
    password?: string;
    assertSelection: () => void;
}

export const bridgeLock = ({
    walletId, accountId, routeId, environment, recipient, atomicAmount, terms, networkRevision, password, assertSelection,
}: IBridgeLockPayload): TAppThunk<Promise<void>> => async (dispatch, getState, { walletService }) => {
    const route = bridgeRouteById(environment, routeId);
    const network = getState().walletsStore.selectedNetwork;
    const account = selectSelectedAccount(getState());
    const source = route?.source;

    if (
        !bridgeWritesEnabled ||
        !route ||
        source?.kind !== "asi" ||
        !account ||
        !asiNetworkMatches(source, network)
    ) {
        throw new Error("The selected ASI network does not match this bridge deployment.");
    }
    const assertCurrent = () => {
        const state = getState();
        if (selectSelectedNetworkRevision(state) !== networkRevision ||
            selectActiveWallet(state)?.id !== walletId || selectSelectedAccount(state)?.id !== accountId) {
            throw new Error("The ASI account or network changed. Review the transfer and try again.");
        }
        assertSelection();
    };
    await dispatch(
        runRegisteredOperation(
            {
                kind: OperationKind.BRIDGE_ASI_LOCK,
                networkId: network.id,
                accountId,
                walletId,
                stage: OperationStage.SIGNING,
            },
            async (operationId: string): Promise<void> => {
                assertCurrent();
                await requireClearBridgeSource(
                    bridgeSourceKey(route, account.address),
                );

                const [balance, updatedTerms] = await Promise.all([
                    walletService.getAvailableBalance(walletId, accountId),
                    getAsiDeployTerms(network, source),
                    validateBridgeQuote(route, atomicAmount),
                ]);

                assertCurrent();

                if (terms.shardId !== updatedTerms.shardId) {
                    throw new Error(
                        "The ASI shard changed. Review the transfer before signing.",
                    );
                }

                if (
                    terms.limit !== updatedTerms.limit ||
                    terms.price !== updatedTerms.price
                ) {
                    throw new Error(
                        "The ASI fee changed. Review the updated transfer fee before signing.",
                    );
                }

                if (
                    toExactAtomicAmount(balance, source.decimals) <
                    atomicAmount + terms.fee
                ) {
                    throw new Error(
                        "Insufficient ASI balance including the maximum fee.",
                    );
                }

                const term = buildAsiBridgeLock(
                    source,
                    atomicAmount,
                    recipient,
                    route.destination.routeId,
                );
                const signed = await walletService.signBridgeDeploy(
                    network.id,
                    {
                        walletId,
                        accountId,
                        term,
                        phloLimit: terms.limit,
                        phloPrice: terms.price,
                        shardId: updatedTerms.shardId,
                    },
                    password,
                );

                assertCurrent();

                const deployId = normalizeTxId("asi", signed.signature);

                if (
                    !deployId ||
                    signed.data.phloPrice !== terms.price.toString() ||
                    signed.data.phloLimit !== terms.limit ||
                    signed.data.shardId !== updatedTerms.shardId
                ) {
                    throw new Error(
                        "The SDK returned an incompatible ASI deploy. Check the Native18 SDK version.",
                    );
                }

                const invalidate = () => dispatch(walletsApi.util.invalidateTags([
                    { type: WalletsApiTags.BALANCE, id: accountId },
                    { type: WalletsApiTags.HISTORY, id: accountId },
                ]));
                const pendingAmount = atomicAmount + terms.fee;
                const transfer = {
                    ...newBridgeTransfer(
                        withAsiShard(route, updatedTerms.shardId),
                        account.address,
                        atomicAmount,
                        account.address,
                        recipient,
                        deployId,
                    ),
                    status: "prepared" as const,
                    observerUrl: network.observerUrl,
                    validatorUrl: network.validatorUrl,
                    reservedAmount: pendingAmount.toString(),
                    deployExpiresAfter:
                        updatedTerms.deployLifespan === undefined
                            ? undefined
                            : signed.data.validAfterBlockNumber +
                              updatedTerms.deployLifespan,
                };

                await saveBridgeTransfer(transfer, true);
                invalidate();
                let current: BridgeTransfer = transfer;
                let reservationId: string | undefined;
                try {
                    assertCurrent();
                    const reservation = await walletService.addTransactionReservation({
                        walletId, accountId, kind: "deploy", deployId, term,
                        pendingAmount, gasCost: terms.fee,
                    }, password);
                    reservationId = reservation.id;
                    const submitting = { status: "unknown" as const, reservationId };
                    if (!await updateBridgeTransfer(transfer, submitting)) {
                        throw new Error("This bridge submission was interrupted before sending.");
                    }
                    current = { ...current, ...submitting };
                    assertCurrent();
                } catch (error) {
                    await updateBridgeTransfer(current, { status: "source-failed", detail: "ASI lock was not submitted." })
                        .finally(() => dispatch(releaseAsiBridgeReservation(walletId, accountId, reservationId)));
                    throw error;
                }

                dispatch(
                    operationStageChanged({
                        id: operationId,
                        stage: OperationStage.SUBMITTING,
                    }),
                );

                const outcome = await submitAsiBridgeLock(network.validatorUrl, signed, deployId);
                try {
                    await updateBridgeTransfer(current, outcome);
                } finally {
                    if (outcome.status !== "source-failed") {
                        dispatch(
                            operationStageChanged({
                                id: operationId,
                                stage: OperationStage.AWAITING_BRIDGE_SOURCE,
                                bridgeTransferId: transfer.id,
                            }),
                        );
                    }
                }

                if (outcome.status === "source-failed" && current.reservationId) {
                    await dispatch(releaseAsiBridgeReservation(walletId, accountId, current.reservationId));
                }
                invalidate();
                if (outcome.status === "source-failed") throw new Error(outcome.detail);
            },
        ),
    );
};

export const releaseAsiBridgeReservation = (walletId: string, accountId: string, reservationId?: string):
    TAppThunk<Promise<void>> => async (dispatch, _getState, { walletService }) => {
    // The SDK may have already settled this reservation.
    if (reservationId) await walletService.removeTransactionReservation(walletId, reservationId).catch(() => undefined);
    dispatch(walletsApi.util.invalidateTags([
        { type: WalletsApiTags.BALANCE, id: accountId },
        { type: WalletsApiTags.HISTORY, id: accountId },
    ]));
};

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
        const walletId = selectActiveWallet(state)?.id;
        const networkRevision = selectSelectedNetworkRevision(state);

        return (): boolean => {
            const currentState: RootState = getState();

            return (
                selectSelectedAccountId(currentState) === accountId &&
                selectActiveWallet(currentState)?.id === walletId &&
                selectSelectedNetworkRevision(currentState) === networkRevision
            );
        };
    };
