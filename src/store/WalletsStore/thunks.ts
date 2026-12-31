import {
    balanceRefreshRequired,
    deployWatchStarted,
    deployStatusChanged,
    deployWatchFailed,
    deployWatchUnresolved,
    IAccountDefaultUpdateFieldsPayload,
    networkSettingsWarningChanged,
    networksStateChanged,
    selectAccounts,
    selectActiveWallet,
    selectIsNetworkSettingsLocked,
    selectSelectedAccount,
    selectSelectedNetwork,
    selectSelectedNetworkRevision,
} from ".";
import { AnyAction } from "@reduxjs/toolkit";
import { monitorAsiLock, stopAsiLock } from "bridge/asiMonitor";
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
import { asiNetworkMatches, AsiBridgeChain, BridgeEnvironment, bridgeRouteById, bridgeWritesEnabled, withAsiShard } from "bridge/routes";
import {
    IAccountMeta,
    INetworksStateMeta,
    IUnlockedAccountMeta,
    IWalletMeta,
    Network,
    TCustomNetwork,
} from "types/wallet";
import {
    Address,
    DeployStatus,
    IReservedOperationResult,
    INetworkConfig,
    INetworkUpdate,
    NetworkId,
    NetworkName,
    Protocol7Result,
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
import { selectIsNetworkOperationPending } from "store/NetworkActivity";
import { selectIsSdkClientReady } from "store/SdkClient";
import { MAX_BALANCE_READS, retainBalance } from "./balanceReads";
import { getAccountKey, IAccountQueryArgs, invalidateAccountReads, walletsApi, WalletsApiTags } from "./api";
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

function trackSubmission(
    { deployId, subscribe }: IReservedOperationResult,
    dispatch: (action: AnyAction) => void,
    invalidate: () => void,
    fallback: string,
) {
    dispatch(deployWatchStarted(deployId));
    // A completed reservation replays its result inside subscribe, before it returns.
    let finished = false;
    let unsubscribe: (() => void) | undefined;
    const finish = (action: AnyAction) => {
        if (finished) return;
        finished = true;
        dispatch(action);
        invalidate();
        unsubscribe?.();
    };
    const fail = (error: Error) => {
        const verdict = getDeployVerdictMessage(error);
        finish(verdict
            ? deployWatchFailed({ deployId, reason: verdict })
            : deployWatchUnresolved({ deployId, reason: getErrorMessage(error, fallback) }));
    };
    unsubscribe = subscribe({
        onStatus: ({ status }) => {
            if (!finished && status !== DeployStatus.FINALIZED) {
                dispatch(deployStatusChanged({
                    deployId, status: status === DeployStatus.CHECK_ERROR ? DeployStatus.DEPLOYING : status,
                }));
            }
        },
        onConfirmed: () => finish(deployStatusChanged({ deployId, status: DeployStatus.FINALIZED })),
        onVerdict: fail,
        onError: fail,
    });
    if (finished) unsubscribe();
    else invalidate();
    return { deployId };
}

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
    {
        condition: (accountId, { getState }) =>
            getState().walletsStore.selectedAccountId !== accountId,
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

export const syncNetworksState =
    (networksState: INetworksStateMeta): TAppThunk =>
    (dispatch, getState) => {
        const previousSelectedNetwork: Network = selectSelectedNetwork(
            getState(),
        );

        dispatch(networksStateChanged(networksState));

        const selectedNetwork: Network = selectSelectedNetwork(getState());

        if (selectedNetwork.id !== previousSelectedNetwork.id) {
            // Keep the stored selection available until startup restoration finishes.
            if (selectIsSdkClientReady(getState())) {
                WalletPreferencesStorage.setSelectedNetworkId(selectedNetwork.id);
            }
            return;
        }

        if (
            getNetworkRevision(selectedNetwork) ===
            getNetworkRevision(previousSelectedNetwork)
        ) {
            return;
        }

        dispatch(
            walletsApi.util.invalidateTags([
                WalletsApiTags.BALANCE,
                WalletsApiTags.HISTORY,
            ]),
        );
    };

export const initializeNetworks =
    (): TAppThunk =>
    (_dispatch, _getState, { walletService }) => {
        const persistedNetworkId =
            WalletPreferencesStorage.getSelectedNetworkId();

        const persistedCustomNetwork = walletService
            .getCustomNetworks()
            .find(
                (network: TCustomNetwork) => network.id === persistedNetworkId,
            );

        if (!persistedCustomNetwork) {
            return;
        }

        try {
            walletService.setNetwork(persistedCustomNetwork.id);
        } catch (error) {
            console.error("Failed to restore selected network:", error);
        }
    };

export const selectNetwork = createAppAsyncThunk<
    void,
    ICustomNetworkDefaultGetFieldsPayload,
    { rejectValue: string }
>(
    "walletsStore/selectNetwork",
    (
        { id }: ICustomNetworkDefaultGetFieldsPayload,
        { getState, rejectWithValue, extra: { walletService } },
    ) => {
        const state: RootState = getState();

        if (selectIsNetworkOperationPending(state)) {
            return rejectWithValue(
                "Network cannot be changed while an operation is awaiting confirmation",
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
            return;
        }

        try {
            walletService.setNetwork(network.id);
        } catch (error) {
            return rejectWithValue(
                getErrorMessage(error, `Failed to switch to "${network.name}"`),
            );
        }
    },
);

export const addCustomNetwork = createAppAsyncThunk<
    void,
    IAddNetworkPayload,
    { rejectValue: string }
>(
    "walletsStore/addCustomNetwork",
    async (
        { name, config }: IAddNetworkPayload,
        { rejectWithValue, extra: { walletService } },
    ) => {
        try {
            await walletService.addCustomNetwork(name, config);
        } catch (error) {
            return rejectWithValue(
                getErrorMessage(error, "Failed to create custom network"),
            );
        }
    },
);

export const updateCustomNetwork = createAppAsyncThunk<
    void,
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

        const previousNetwork = getState().walletsStore.networks.find(
            (network) => network.id === id,
        );

        try {
            await walletService.updateCustomNetwork(id, update);
        } catch (error) {
            const message = getErrorMessage(
                error,
                "Failed to update custom network",
            );
            const savedNetwork = getState().walletsStore.networks.find(
                (network) => network.id === id,
            );

            // The SDK publishes committed changes before cleaning up reservations.
            if (
                previousNetwork &&
                savedNetwork &&
                getNetworkRevision(previousNetwork) !==
                    getNetworkRevision(savedNetwork)
            ) {
                dispatch(
                    networkSettingsWarningChanged(
                        `Changes to "${savedNetwork.name}" were saved, but transaction reservations could not be cleared. ${message}`,
                    ),
                );
                return;
            }

            return rejectWithValue(message);
        }
    },
);

export const removeCustomNetwork = createAppAsyncThunk<
    void,
    ICustomNetworkDefaultGetFieldsPayload,
    { rejectValue: string }
>(
    "walletsStore/removeCustomNetwork",
    async (
        { id }: ICustomNetworkDefaultGetFieldsPayload,
        { dispatch, getState, rejectWithValue, extra: { walletService } },
    ) => {
        if (selectIsNetworkSettingsLocked(getState(), id)) {
            return rejectWithValue(NETWORK_SETTINGS_LOCKED_ERROR);
        }

        const network = getState().walletsStore.networks.find(
            (network) => network.id === id,
        );

        try {
            await walletService.removeCustomNetwork(id);
        } catch (error) {
            const message = getErrorMessage(
                error,
                "Failed to remove custom network",
            );
            if (
                network &&
                !getState().walletsStore.networks.some((item) => item.id === id)
            ) {
                dispatch(
                    networkSettingsWarningChanged(
                        `"${network.name}" was removed, but transaction reservations could not be cleared. ${message}`,
                    ),
                );
                return;
            }

            return rejectWithValue(message);
        }
    },
);

export const sendTransaction = createAppAsyncThunk<
    { deployId: string; native?: Protocol7Result },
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

        const balanceArgs = {
            accountId,
            networkRevision: selectSelectedNetworkRevision(getState()),
        };
        let submission: IReservedOperationResult | Protocol7Result;

        try {
            submission = await walletService.transfer(
                {
                    walletId,
                    accountId,
                    to,
                    amount,
                },
                password,
            );
        } catch (error) {
            return rejectWithValue(toWalletActionError(error));
        }

        // Native transfers have a durable ID and use read-only reconciliation on the Send page.
        if (!("subscribe" in submission)) {
            return { deployId: submission.deployId, native: submission };
        }

        const { requestId } = walletsApi.endpoints.getBalance.select(balanceArgs)(getState());
        dispatch(
            balanceRefreshRequired({ ...balanceArgs, requestId: requestId ?? null }),
        );

        return trackSubmission(
            submission, dispatch,
            () => dispatch(invalidateAccountReads(accountId, balanceArgs.networkRevision)),
            FALLBACK_SEND_TRANSACTION_UNRESOLVED_MESSAGE,
        );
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

        const networkRevision = selectSelectedNetworkRevision(getState());
        let submission: IReservedOperationResult;

        try {
            submission = await walletService.deploy(
                { walletId, accountId, term, phloLimit, phloPrice },
                password,
            );
        } catch (error) {
            return rejectWithValue(toWalletActionError(error));
        }

        return trackSubmission(
            submission, dispatch,
            () => dispatch(invalidateAccountReads(accountId, networkRevision)),
            FALLBACK_DEPLOY_CONTRACT_UNRESOLVED_MESSAGE,
        );
    },
);

export const readAsiTerms = (network: Network, chain: AsiBridgeChain): TAppThunk<Promise<AsiDeployTerms>> =>
    (_dispatch, _state, { walletService }) => getAsiDeployTerms(network, chain, walletService.getReadRateLimiter());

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
    if (!bridgeWritesEnabled || route?.source.kind !== "asi" || !account ||
        !asiNetworkMatches(route.source, network)) {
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
    assertCurrent();
    await requireClearBridgeSource(bridgeSourceKey(route, account.address));
    const [balance, updatedTerms] = await Promise.all([
        walletService.getAvailableBalance(walletId, accountId),
        dispatch(readAsiTerms(network, route.source)),
        validateBridgeQuote(route, atomicAmount),
    ]);
    assertCurrent();
    if (terms.shardId !== updatedTerms.shardId) {
        throw new Error("The ASI shard changed. Review the transfer before signing.");
    }
    if (terms.limit !== updatedTerms.limit || terms.price !== updatedTerms.price) {
        throw new Error("The ASI fee changed. Review the updated transfer fee before signing.");
    }
    if (toExactAtomicAmount(balance, route.source.decimals) < atomicAmount + terms.fee) {
        throw new Error("Insufficient ASI balance including the maximum fee.");
    }

    const term = buildAsiBridgeLock(route.source, atomicAmount, recipient, route.destination.routeId);
    const revision = getState().walletsStore.networkGeneration;
    const signed = await walletService.signBridgeDeploy(network.id, {
        walletId, accountId, term, phloLimit: terms.limit, phloPrice: terms.price, shardId: updatedTerms.shardId,
    }, password).finally(() => {
        // Signing can replace the SDK session even on the same network or on failure.
        dispatch(walletsApi.util.invalidateTags([{ type: WalletsApiTags.PHLO_TERMS, id: String(revision) }]));
    });
    assertCurrent();
    const deployId = normalizeTxId("asi", signed.signature);
    if (!deployId || signed.data.phloPrice !== terms.price.toString() || signed.data.phloLimit !== terms.limit ||
        signed.data.shardId !== updatedTerms.shardId) {
        throw new Error("The SDK returned an incompatible ASI deploy. Check the Native18 SDK version.");
    }
    const invalidate = () => dispatch(invalidateAccountReads(accountId, networkRevision));
    const pendingAmount = atomicAmount + terms.fee;
    const transfer = {
        ...newBridgeTransfer(withAsiShard(route, updatedTerms.shardId), account.address, atomicAmount, account.address, recipient, deployId),
        status: "prepared" as const,
        networkRevision,
        observerUrl: network.observerUrl,
        validatorUrl: network.validatorUrl,
        reservedAmount: pendingAmount.toString(),
        deployExpiresAfter: updatedTerms.deployLifespan === undefined ? undefined
            : signed.data.validAfterBlockNumber + updatedTerms.deployLifespan,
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
        // Notify the activity reader after the POST. A restart can still recover this claim.
        if (!await updateBridgeTransfer(transfer, submitting, false)) {
            throw new Error("This bridge submission was interrupted before sending.");
        }
        current = { ...current, ...submitting };
        assertCurrent();
    } catch (error) {
        await updateBridgeTransfer(current, { status: "source-failed", detail: "ASI lock was not submitted." })
            .finally(() => dispatch(releaseAsiBridgeReservation(walletId, accountId, reservationId, networkRevision)));
        throw error;
    }

    const { rateLimit, ...outcome } = await submitAsiBridgeLock(network.validatorUrl, signed, deployId, walletService.getReadRateLimiter());
    if (outcome.status === "source-failed") {
        // The journal may already have seen execution while the POST was in flight.
        if (!await updateBridgeTransfer(current, outcome, true, (row) => !row.asiOutcome)) return;
        dispatch(stopAsiLock(current, network.id));
        await dispatch(releaseAsiBridgeReservation(walletId, accountId, current.reservationId, networkRevision));
        throw new Error(outcome.detail);
    }
    // An ambiguous POST may already be in the queue. Never submit it a second time.
    if (!await updateBridgeTransfer(current, outcome)) return;
    walletService.startReservationMonitoring(walletId, reservationId);
    dispatch(monitorAsiLock(current, network.id)).start(rateLimit);
    invalidate();
};

export const releaseAsiBridgeReservation = (walletId: string, accountId: string, reservationId?: string, networkRevision?: string):
    TAppThunk<Promise<void>> => async (dispatch, _getState, { walletService }) => {
    // The SDK may have already settled this reservation.
    if (reservationId) await walletService.removeTransactionReservation(walletId, reservationId).catch(() => undefined);
    dispatch(invalidateAccountReads(accountId, networkRevision));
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
    (_dispatch, _getState, { walletService }) =>
        walletService.exploreDeploy(term);

export const getActiveNetworkRevision =
    (): TAppThunk<string> =>
    (_dispatch, _getState, { walletService }) =>
        getNetworkRevision(walletService.getActiveNetwork());

export const checkWalletUnlocked =
    (walletId: string): TAppThunk<boolean> =>
    (_dispatch, _getState, { walletService }) =>
        walletService.isWalletUnlocked(walletId);

export const refreshBalanceOnce = (args: IAccountQueryArgs): TAppThunk<Promise<void>> =>
    async (dispatch) => {
        const release = retainBalance(getAccountKey(args), { manual: true });
        try {
            // Create missing entries, then detach so invalidation only
            // refetches for mounted views.
            const request = dispatch(walletsApi.endpoints.getBalance.initiate(args, { forceRefetch: true }));
            request.unsubscribe();
            await request;
        } finally {
            release();
        }
    };

export const refreshAccountBalances = (): TAppThunk<Promise<void>> =>
    async (dispatch, getState) => {
        const state = getState();
        const networkRevision = selectSelectedNetworkRevision(state);
        const wallet = selectActiveWallet(state);
        if (!wallet) return;
        const accounts = wallet.accounts;
        let next = 0;
        const worker = async () => {
            while (next < accounts.length) {
                const current = getState();
                if (
                    document.hidden ||
                    current.walletsStore.sessionRevision !== state.walletsStore.sessionRevision ||
                    selectActiveWallet(current)?.id !== wallet.id ||
                    current.walletsStore.networkGeneration !== state.walletsStore.networkGeneration
                ) {
                    return;
                }

                const accountId = accounts[next++].id;
                if (!selectAccounts(current).some((account) => account.id === accountId)) continue;
                const args = { accountId, networkRevision };
                const selectRead = walletsApi.endpoints.getBalance.select(args);
                const read = selectRead(current);
                // Compare request IDs instead of timestamps: a selection and a
                // batch can refresh the same account within one millisecond.
                const initial = selectRead(state);
                if (read.isLoading) {
                    await dispatch(walletsApi.util.getRunningQueryThunk("getBalance", args));
                    continue;
                }
                if (read.requestId && (initial.isLoading || read.requestId !== initial.requestId)) continue;
                await dispatch(refreshBalanceOnce(args));
            }
        };
        // A selection can start a row's read before a worker reaches it.
        // Keep that read alive for the batch even if the view then unmounts.
        const releases = accounts.map(({ id }) =>
            retainBalance(getAccountKey({ accountId: id, networkRevision })),
        );
        try {
            await Promise.all(Array.from({ length: MAX_BALANCE_READS }, worker));
        } finally {
            releases.forEach((release) => release());
        }
    };
