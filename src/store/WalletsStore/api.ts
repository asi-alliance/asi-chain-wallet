import { useCallback, useEffect, useRef, useState } from "react";
import { useStore } from "react-redux";
import { usePageVisible, useVisibleSubscription } from "hooks/usePageVisible";
import { createApi, fakeBaseQuery, skipToken } from "@reduxjs/toolkit/query/react";
import {
    ITransactionsHistoryOptions,
    THistorySource,
} from "@asichain/asi-wallet-sdk";
import {
    ACCOUNT_REFETCH_SECONDS,
    NETWORK_STATUS_INTERVAL_SECONDS,
    UNUSED_CACHE_SECONDS,
} from "constants/polling";
import { NETWORK_CONFIGURATION_CHANGED_ERROR } from "utils/networkRevision";
import { Transaction } from "types/transactions";
import { IPhloTerms, WalletStoreState } from "types/wallet";
import { RootState } from "store";
import { IThunkExtraArgument } from "store/appThunk";
import { selectIsNetworkOperationPending } from "store/NetworkActivity";
import { hasBalanceOwner, retainBalance, withBalanceSlot } from "./balanceReads";
import {
    getNetworkRevision,
    getUnlockedWalletAndAccountFromWalletsMeta,
    IUnlockedWalletAndAccountPathFromMeta,
} from "./helpers";

export const HISTORY_LIMIT = 50;

export enum WalletsApiTags {
    BALANCE = "Balance",
    HISTORY = "History",
    READ = "Read",
}

export type THistorySourceFilter = "all" | THistorySource;

const HISTORY_SOURCES: Record<
    THistorySourceFilter,
    THistorySource[] | undefined
> = {
    all: undefined,
    pending: ["pending"],
    executed: ["executed"],
};

export interface IAccountQueryArgs {
    accountId: string;
    networkRevision: string;
}

export const getAccountKey = ({
    accountId,
    networkRevision,
}: IAccountQueryArgs): string => JSON.stringify([accountId, networkRevision]);

export interface IHistoryQueryArgs extends IAccountQueryArgs {
    source: THistorySourceFilter;
}

// A deferred retry targets one cache entry, even when several history
// filters share the same account-level invalidation tags.
export const getReadTag = (args: IAccountQueryArgs | IHistoryQueryArgs) => ({
    type: WalletsApiTags.READ,
    id: JSON.stringify([args.accountId, args.networkRevision, "source" in args ? args.source : null]),
});

const READ_INTERRUPTED = "The wallet read was interrupted";

// Only local context changes bypass the mount threshold, never transport errors.
const retryInterruptedRead = ({ endpointState }: { endpointState?: { error?: unknown } }) =>
    endpointState?.error === NETWORK_CONFIGURATION_CHANGED_ERROR ||
    endpointState?.error === READ_INTERRUPTED;

const toErrorMessage = (error: unknown, fallback: string): string =>
    error instanceof Error ? error.message : fallback;

const getWalletService = (extra: unknown) =>
    (extra as IThunkExtraArgument).walletService;

const isSelectedNetworkRevision = (
    getState: () => unknown,
    networkRevision: string,
): boolean => {
    const { selectedNetwork } = (getState() as RootState).walletsStore;

    return getNetworkRevision(selectedNetwork) === networkRevision;
};

export const serializeHistoryTimestamp = (timestamp: Date | string): string => {
    if (timestamp instanceof Date) {
        return Number.isNaN(timestamp.getTime()) ? "" : timestamp.toISOString();
    }

    const parsed = new Date(timestamp);

    return Number.isNaN(parsed.getTime()) ? "" : parsed.toISOString();
};

export const walletsApi = createApi({
    reducerPath: "walletsApi",
    baseQuery: fakeBaseQuery<string>(),
    tagTypes: Object.values(WalletsApiTags),
    keepUnusedDataFor: UNUSED_CACHE_SECONDS,
    endpoints: (build) => ({
        getObserverStatus: build.query<boolean, { observerUrl: string; networkRevision: string }>({
            queryFn: async ({ observerUrl }) => {
                if (!observerUrl) return { data: false };
                try {
                    const response = await fetch(observerUrl + "/api/status", {
                        method: "GET",
                        headers: { Accept: "application/json" },
                        signal: AbortSignal.timeout(5000),
                    });
                    return { data: response.ok };
                } catch {
                    return { data: false };
                }
            },
        }),
        getPhloTerms: build.query<IPhloTerms, number>({
            queryFn: async (phloTermsRevision, { getState, extra }) => {
                try {
                    const { walletsStore } = getState() as {
                        walletsStore: WalletStoreState;
                    };
                    const walletService = getWalletService(extra);

                    if (
                        walletsStore.phloTermsRevision !== phloTermsRevision ||
                        getNetworkRevision(walletsStore.selectedNetwork) !==
                            getNetworkRevision(walletService.getActiveNetwork())
                    ) {
                        return { error: NETWORK_CONFIGURATION_CHANGED_ERROR };
                    }

                    const phloTerms = await walletService.getPhloTerms(
                        () => !selectIsNetworkOperationPending(getState() as RootState),
                    );
                    const currentState = getState() as {
                        walletsStore: WalletStoreState;
                    };

                    return currentState.walletsStore.phloTermsRevision ===
                        phloTermsRevision
                        ? { data: phloTerms }
                        : { error: NETWORK_CONFIGURATION_CHANGED_ERROR };
                } catch (error: unknown) {
                    return {
                        error: toErrorMessage(
                            error,
                            "Failed to fetch the network phlo terms",
                        ),
                    };
                }
            },
        }),
        getBalance: build.query<string, IAccountQueryArgs>({
            forceRefetch: retryInterruptedRead,
            queryFn: async (
                { accountId, networkRevision },
                { getState, extra, signal },
            ) => {
                if (!isSelectedNetworkRevision(getState, networkRevision)) {
                    return { error: NETWORK_CONFIGURATION_CHANGED_ERROR };
                }
                const { wallets, sessionRevision } = (getState() as RootState).walletsStore;

                const walletAndAccount: IUnlockedWalletAndAccountPathFromMeta | null =
                    getUnlockedWalletAndAccountFromWalletsMeta(
                        wallets,
                        accountId,
                    );

                if (!walletAndAccount) {
                    return {
                        error: "walletsApi.getBalance: Incorrect account id",
                    };
                }

                const { wallet } = walletAndAccount;
                const service = getWalletService(extra);
                const key = getAccountKey({ accountId, networkRevision });
                const owned = hasBalanceOwner(getState, key);
                const isCurrent = (): boolean => {
                    const state = (getState() as RootState).walletsStore;
                    return state.sessionRevision === sessionRevision &&
                        getNetworkRevision(state.selectedNetwork) === networkRevision;
                };
                const assertReadable = (sdkRevision = networkRevision): void => {
                    if (
                        signal.aborted ||
                        (owned && !hasBalanceOwner(getState, key)) ||
                        (typeof document !== "undefined" && document.hidden) ||
                        !isCurrent() ||
                        sdkRevision !== networkRevision
                    ) {
                        throw new Error(READ_INTERRUPTED);
                    }
                };

                try {
                    const balance = await withBalanceSlot(service, () => {
                        assertReadable();
                        return service.getAvailableBalance(wallet.id, accountId, assertReadable);
                    });
                    return isCurrent() ? { data: balance } : { error: READ_INTERRUPTED };
                } catch (error: unknown) {
                    return {
                        error: toErrorMessage(error, "Failed to fetch balance"),
                    };
                }
            },
            providesTags: (_result, _error, args) => [
                getReadTag(args),
                { type: WalletsApiTags.BALANCE, id: getAccountKey(args) },
                { type: WalletsApiTags.BALANCE, id: args.accountId },
            ],
        }),
        getTransactionHistory: build.query<Transaction[], IHistoryQueryArgs>({
            forceRefetch: retryInterruptedRead,
            queryFn: async (
                { accountId, source, networkRevision },
                { getState, extra },
            ) => {
                if (!isSelectedNetworkRevision(getState, networkRevision)) {
                    return { error: NETWORK_CONFIGURATION_CHANGED_ERROR };
                }
                const { wallets } = (getState() as RootState).walletsStore;

                const walletAndAccount: IUnlockedWalletAndAccountPathFromMeta | null =
                    getUnlockedWalletAndAccountFromWalletsMeta(
                        wallets,
                        accountId,
                    );

                if (!walletAndAccount) {
                    return {
                        error: "walletsApi.getTransactionHistory: Incorrect account id",
                    };
                }

                const { wallet } = walletAndAccount;

                try {
                    const historyOptions: ITransactionsHistoryOptions = {
                        pagination: { limit: HISTORY_LIMIT },
                    };

                    if (!!HISTORY_SOURCES[source]) {
                        historyOptions.sources = HISTORY_SOURCES[source];
                    }

                    const walletService = getWalletService(extra);
                    const history = await walletService.getTransactionsHistory(
                        wallet.id,
                        accountId,
                        historyOptions,
                    );

                    if (!isSelectedNetworkRevision(getState, networkRevision)) {
                        return { error: NETWORK_CONFIGURATION_CHANGED_ERROR };
                    }

                    return {
                        data: history.map((tx) => ({
                            id: tx.id,
                            deployId: tx.deployId ?? tx.id,
                            from: tx.from,
                            to: tx.to ?? "",
                            amount: tx.amount ?? "",
                            nativeTokenDecimals:
                                tx.nativeTokenDecimals ??
                                walletService.getNetworkNativeTokenDecimals(
                                    tx.networkId,
                                ),
                            // Prefer ISO so client-side Date filters parse reliably.
                            timestamp: serializeHistoryTimestamp(tx.timestamp),
                            status: tx.status,
                            type: tx.type,
                        })),
                    };
                } catch (error: unknown) {
                    return {
                        error: toErrorMessage(
                            error,
                            "Failed to fetch transaction history",
                        ),
                    };
                }
            },
            providesTags: (_result, _error, args) => [
                getReadTag(args),
                { type: WalletsApiTags.HISTORY, id: getAccountKey(args) },
                { type: WalletsApiTags.HISTORY, id: args.accountId },
            ],
        }),
    }),
});

export const { useLazyGetBalanceQuery } = walletsApi;

interface PollableRead {
    isUninitialized: boolean;
    isFetching: boolean;
    isError: boolean;
    requestId?: string;
    fulfilledTimeStamp?: number;
    startedTimeStamp?: number;
    refetch: () => unknown;
}

// RTK starts a full polling interval on resubscription. Preserve the
// previous deadline on a short tab switch, even after repeated switches.
const useReadDeadline = (read: PollableRead, intervalMs?: number) => {
    const { isUninitialized, isFetching, requestId, refetch } = read;
    const lastRead = read.isError ? read.startedTimeStamp : read.fulfilledTimeStamp;
    useEffect(() => {
        if (!intervalMs || isUninitialized || isFetching) return;
        const delay = lastRead === undefined ? intervalMs : lastRead + intervalMs - Date.now();
        const refresh = () => {
            if (!document.hidden) refetch();
        };
        if (delay <= 0) {
            refresh();
            return;
        }
        const timer = window.setTimeout(refresh, delay);
        return () => window.clearTimeout(timer);
    }, [intervalMs, isUninitialized, isFetching, requestId, lastRead, refetch]);
};

export const useGetObserverStatusQuery = (args: { observerUrl: string; networkRevision: string }) => {
    const { visible, skip } = useVisibleSubscription(args.networkRevision);
    const status = walletsApi.useGetObserverStatusQuery(args, { skip });
    useReadDeadline(status, visible ? NETWORK_STATUS_INTERVAL_SECONDS * 1000 : undefined);
    return status;
};

export const useGetPhloTermsQuery = (revision: number | typeof skipToken) => {
    const { skip } = useVisibleSubscription(revision);
    return walletsApi.useGetPhloTermsQuery(revision, {
        skip,
        refetchOnMountOrArgChange: true,
    });
};

// A failed read may have no successful timestamp, or a stale one. RTK
// would retry it immediately when the view resubscribes. Keep the error
// visible until the existing deadline or an explicit refresh.
const useAccountSubscription = (
    key: string | undefined,
    read: Omit<PollableRead, "refetch"> & { error?: unknown },
    intervalMs?: number,
) => {
    const subscribed = useRef<string>();
    const [retry, setRetry] = useState<string>();
    const retryInterval = intervalMs ?? ACCOUNT_REFETCH_SECONDS * 1000;
    const paused = read.isError && !retryInterruptedRead({ endpointState: read }) &&
        subscribed.current !== key && retry !== read.requestId &&
        Date.now() - (read.startedTimeStamp ?? 0) < retryInterval;
    const skip = !key || paused;
    useEffect(() => {
        subscribed.current = skip ? undefined : key;
    }, [key, skip]);
    const resume = useCallback(() => setRetry(read.requestId), [read.requestId]);
    return {
        options: { skip, refetchOnMountOrArgChange: read.isError || ACCOUNT_REFETCH_SECONDS },
        resume: paused ? resume : undefined,
        poll: key ? (paused ? retryInterval : intervalMs) : undefined,
    };
};

export const useGetBalanceQuery = (
    args: IAccountQueryArgs | typeof skipToken,
    options?: { pollingInterval?: number; cacheOnly?: boolean },
) => {
    const store = useStore();
    const endpoint = walletsApi.endpoints.getBalance;
    const visible = usePageVisible();
    const read = endpoint.useQueryState(args, { skip: !visible && !options?.cacheOnly });
    const key = !visible || args === skipToken || options?.cacheOnly ? undefined : getAccountKey(args);
    const subscription = useAccountSubscription(key, read, options?.pollingInterval);
    const activeKey = subscription.options.skip ? undefined : key;
    useEffect(() => {
        if (activeKey) return retainBalance(store.getState, activeKey);
    }, [store, activeKey]);
    const { refetch } = endpoint.useQuerySubscription(args, subscription.options);
    const result = { ...read, refetch: subscription.resume ?? refetch };
    useReadDeadline(result, subscription.poll);
    return result;
};

export const useGetTransactionHistoryQuery = (
    args: IHistoryQueryArgs | typeof skipToken,
    options: { pollingInterval: number },
) => {
    const endpoint = walletsApi.endpoints.getTransactionHistory;
    const visible = usePageVisible();
    const read = endpoint.useQueryState(args, { skip: !visible });
    const key = !visible || args === skipToken ? undefined : getReadTag(args).id;
    const subscription = useAccountSubscription(key, read, options.pollingInterval);
    const { refetch } = endpoint.useQuerySubscription(args, subscription.options);
    const result = { ...read, refetch: subscription.resume ?? refetch };
    useReadDeadline(result, subscription.poll);
    return result;
};

// Older Bridge journal entries only identify the account.
export const invalidateAccountReads = (accountId: string, networkRevision?: string) => {
    const id = networkRevision ? getAccountKey({ accountId, networkRevision }) : accountId;
    return walletsApi.util.invalidateTags([
        { type: WalletsApiTags.BALANCE, id },
        { type: WalletsApiTags.HISTORY, id },
    ]);
};
