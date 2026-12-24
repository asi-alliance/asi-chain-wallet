import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAppDispatch } from "store/hooks";
import { usePageVisible } from "hooks/usePageVisible";
import { type PollableRead, useReadDeadline } from "hooks/useReadDeadline";
import { createApi, fakeBaseQuery, skipToken } from "@reduxjs/toolkit/query/react";
import {
    ITransactionsHistoryOptions,
    isRecord,
    THistorySource,
} from "@asichain/asi-wallet-sdk";
import {
    ACCOUNT_REFETCH_SECONDS,
    NETWORK_STATUS_INTERVAL_MS,
    UNUSED_CACHE_SECONDS,
} from "constants/polling";
import { NETWORK_CONFIGURATION_CHANGED_ERROR } from "utils/networkRevision";
import {
    HISTORY_PAGE_SIZE,
    IHistoryCursor,
    IHistoryPage,
    readIndexedHistory,
} from "services/indexerHistory";
import { IPhloTerms, WalletStoreState } from "types/wallet";
import type { NodeStatus } from "sdk/SdkWalletService";
import { RootState } from "store";
import { IThunkExtraArgument } from "store/appThunk";
import { selectIsNetworkOperationPending } from "store/NetworkActivity";
import { getBalanceSchedule, hasBalanceOwner, retainBalance, withBalanceSlot } from "./balanceReads";
import {
    getNetworkRevision,
    getUnlockedWalletAndAccountFromWalletsMeta,
    IUnlockedWalletAndAccountPathFromMeta,
} from "./helpers";

export enum WalletsApiTags {
    BALANCE = "Balance",
    HISTORY = "History",
    READ = "Read",
    PHLO_TERMS = "PhloTerms",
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
    cursor?: IHistoryCursor;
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
    baseQuery: fakeBaseQuery<string | { message: string; retryAtMs: number; resumeAtMs: number }>(),
    tagTypes: Object.values(WalletsApiTags),
    keepUnusedDataFor: UNUSED_CACHE_SECONDS,
    endpoints: (build) => ({
        getNodeStatus: build.query<NodeStatus, string>({
            keepUnusedDataFor: NETWORK_STATUS_INTERVAL_MS / 1000,
            queryFn: async (url, { extra }) => ({
                data: await getWalletService(extra).getNodeStatus(url),
            }),
            merge: (previous, next) => next.connected ? next : {
                ...next, body: previous.body, lastSuccessAt: previous.lastSuccessAt,
            },
        }),
        getPhloTerms: build.query<IPhloTerms, number>({
            providesTags: (_result, _error, revision) => [{ type: WalletsApiTags.PHLO_TERMS, id: String(revision) }],
            queryFn: async (phloTermsRevision, { getState, extra }) => {
                try {
                    const { walletsStore } = getState() as {
                        walletsStore: WalletStoreState;
                    };
                    const walletService = getWalletService(extra);

                    if (
                        walletsStore.networkGeneration !== phloTermsRevision ||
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

                    return currentState.walletsStore.networkGeneration === phloTermsRevision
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
                const { wallets, sessionRevision, selectedNetwork } = (getState() as { walletsStore: WalletStoreState }).walletsStore;
                const rust = selectedNetwork.nodeApiProfile === "rust";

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
                const owned = hasBalanceOwner(key);
                const isCurrent = (): boolean => {
                    const state = (getState() as RootState).walletsStore;
                    return state.sessionRevision === sessionRevision &&
                        getNetworkRevision(state.selectedNetwork) === networkRevision &&
                        getNetworkRevision(service.getActiveNetwork()) === networkRevision;
                };
                const assertReadable = (sdkRevision = networkRevision): void => {
                    if (
                        signal.aborted ||
                        (owned && !hasBalanceOwner(key)) ||
                        (typeof document !== "undefined" && document.hidden) ||
                        !isCurrent() ||
                        sdkRevision !== networkRevision
                    ) {
                        throw new Error(READ_INTERRUPTED);
                    }
                };

                try {
                    const balance = await withBalanceSlot(() => {
                        assertReadable();
                        const schedule = rust ? getBalanceSchedule(key) : undefined;
                        return service.getAvailableBalance(wallet.id, accountId, assertReadable, schedule);
                    });
                    return isCurrent() ? { data: balance } : { error: READ_INTERRUPTED };
                } catch (error: unknown) {
                    const message = toErrorMessage(error, "Failed to fetch balance");
                    if (rust && isRecord(error) && typeof error.retryAtMs === "number" && typeof error.resumeAtMs === "number") {
                        const { retryAtMs, resumeAtMs } = error;
                        return { error: { message, retryAtMs, resumeAtMs } };
                    }
                    return { error: message };
                }
            },
            providesTags: (_result, _error, args) => [
                getReadTag(args),
                { type: WalletsApiTags.BALANCE, id: getAccountKey(args) },
                { type: WalletsApiTags.BALANCE, id: args.accountId },
            ],
        }),
        getTransactionHistory: build.query<IHistoryPage, IHistoryQueryArgs>({
            forceRefetch: retryInterruptedRead,
            queryFn: async (
                { accountId, source, networkRevision, cursor },
                { getState, extra, signal },
            ) => {
                if (!isSelectedNetworkRevision(getState, networkRevision)) {
                    return { error: NETWORK_CONFIGURATION_CHANGED_ERROR };
                }
                const { wallets, sessionRevision, selectedNetwork } =
                    (getState() as { walletsStore: WalletStoreState }).walletsStore;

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

                const { wallet, account } = walletAndAccount;
                const walletService = getWalletService(extra);
                const isCurrent = () =>
                    !signal.aborted &&
                    (getState() as RootState).walletsStore.sessionRevision === sessionRevision &&
                    isSelectedNetworkRevision(getState, networkRevision) &&
                    getNetworkRevision(walletService.getActiveNetwork()) === networkRevision;

                try {
                    if (!isCurrent()) {
                        return { error: NETWORK_CONFIGURATION_CHANGED_ERROR };
                    }

                    const { indexerUrl, nativeTokenDecimals } = selectedNetwork;
                    const page: IHistoryPage | null = source !== "pending" && indexerUrl
                        ? await readIndexedHistory(indexerUrl, account.address, nativeTokenDecimals, cursor, signal)
                        : null;

                    if (!isCurrent()) {
                        return { error: NETWORK_CONFIGURATION_CHANGED_ERROR };
                    }
                    if (page && (cursor || source === "executed")) return { data: page };

                    // Pending reservations are local to the SDK. Only read them
                    // alongside the first page, never for a cursor request.
                    const historyOptions: ITransactionsHistoryOptions = page
                        ? { sources: ["pending"] }
                        : { pagination: { limit: HISTORY_PAGE_SIZE }, sources: HISTORY_SOURCES[source] };
                    const history = await walletService.getTransactionsHistory(
                        wallet.id,
                        accountId,
                        historyOptions,
                    );

                    if (!isCurrent()) {
                        return { error: NETWORK_CONFIGURATION_CHANGED_ERROR };
                    }

                    const transactions = history.map((tx) => ({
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
                    }));
                    return {
                        data: page
                            ? { ...page, transactions: [...transactions, ...page.transactions] }
                            : { transactions, nextCursor: null, limited: source !== "pending" },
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
            // Older pages are snapshots. Only the first page is polled or invalidated.
            providesTags: (_result, _error, args) => args.cursor ? [] : [
                getReadTag(args),
                { type: WalletsApiTags.HISTORY, id: getAccountKey(args) },
                { type: WalletsApiTags.HISTORY, id: args.accountId },
            ],
        }),
    }),
});

export const useNodeStatus = (url?: string) => {
    const visible = usePageVisible();
    const status = walletsApi.useGetNodeStatusQuery(visible && url ? url : skipToken);
    const resume = status.currentData?.limit?.resumeAtMs;
    // A gateway can repeatedly return Retry-After: 0. Keep background probes sparse.
    const interval = resume && status.fulfilledTimeStamp
        ? Math.max(30_000, resume - status.fulfilledTimeStamp) : NETWORK_STATUS_INTERVAL_MS;
    useReadDeadline(status, visible ? interval : undefined);
    return status;
};

export const useGetPhloTermsQuery = (revision: number | typeof skipToken) => {
    const visible = usePageVisible();
    const endpoint = walletsApi.endpoints.getPhloTerms;
    const dispatch = useAppDispatch();
    const read = endpoint.useQueryState(revision, { skip: !visible });
    // RTK retries failed queries on resubscription. Leave retries to the button.
    endpoint.useQuerySubscription(revision, { skip: !visible || read.isError });
    const refetch = () => {
        if (visible && revision !== skipToken) {
            return dispatch(endpoint.initiate(revision, { forceRefetch: true, subscribe: false }));
        }
    };
    return { ...read, refetch };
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

const useAccountQueryResult = <
    T extends Omit<PollableRead, "refetch">,
    TRefetch extends PollableRead["refetch"],
>(
    read: T,
    subscription: ReturnType<typeof useAccountSubscription>,
    refetch: TRefetch,
) => {
    const result = { ...read, refetch: subscription.resume ?? refetch };
    useReadDeadline(result, subscription.poll);
    return result;
};

export interface IQueryOptions {
    pollingInterval?: number;
    // Read cached data without subscribing, even when a polling interval is set.
    cacheOnly?: boolean;
}

// Keep the normal cadence for short 429s. A local rejection can add SDK
// jitter to the same pause without restarting a full polling interval.
function useBalancePollInterval(
    read: { isError: boolean; error?: unknown; startedTimeStamp?: number },
    schedule?: object,
    interval?: number,
) {
    const pause = useRef<{ schedule: object; retryAtMs: number; earliest: number }>();
    const limit = read.isError && isRecord(read.error) ? read.error : undefined;
    const retryAtMs = limit?.retryAtMs;
    const started = read.startedTimeStamp ?? 0;
    const previous = pause.current;
    // A pause that already expired before this request can only delay it locally.
    const samePause = previous && previous.schedule === schedule && previous.retryAtMs === retryAtMs;
    const earliest = samePause ? previous.earliest
        : typeof retryAtMs === "number" && retryAtMs < started ? started : started + (interval ?? 0);
    useEffect(() => {
        if (schedule && typeof retryAtMs === "number") pause.current = { schedule, retryAtMs, earliest };
    }, [schedule, retryAtMs, earliest]);

    if (!interval || typeof limit?.resumeAtMs !== "number") return interval;
    return Math.max(1, earliest - started, limit.resumeAtMs - started);
}

export const useGetBalanceQuery = (
    args: IAccountQueryArgs | typeof skipToken,
    options?: IQueryOptions & { previewVisible?: boolean },
) => {
    const endpoint = walletsApi.endpoints.getBalance;
    const visible = usePageVisible();
    const preview = options?.previewVisible !== undefined;
    const cacheOnly = options?.cacheOnly || options?.previewVisible === false;
    const read = endpoint.useQueryState(args, { skip: !visible && !cacheOnly });
    // Cards reuse cached attempts until eviction, invalidation or manual refresh.
    const failedPreview = preview && read.isError && !retryInterruptedRead({ endpointState: read });
    const accountKey = args === skipToken || cacheOnly || failedPreview ? undefined : getAccountKey(args);
    const key = visible ? accountKey : undefined;
    const interval = preview ? undefined : options?.pollingInterval;
    const schedule = useMemo(() => interval && accountKey ? {} : undefined, [interval, accountKey]);
    const poll = useBalancePollInterval(read, schedule, interval);
    const subscription = useAccountSubscription(key, read, poll);
    const activeKey = subscription.options.skip ? undefined : key;
    useEffect(() => {
        if (activeKey) return retainBalance(activeKey, { schedule });
    }, [activeKey, schedule]);
    const { refetch } = endpoint.useQuerySubscription(args, preview ? { skip: !activeKey } : subscription.options);
    const result = useAccountQueryResult(read, subscription, refetch);
    const refreshPreview = activeKey && preview ? () => {
        // A manual refresh owns the read even if the card scrolls away.
        const release = retainBalance(activeKey, { manual: true });
        void refetch().finally(release);
    } : undefined;
    return { ...result, refreshPreview };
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
    return useAccountQueryResult(read, subscription, refetch);
};

// Older Bridge journal entries only identify the account.
export const invalidateAccountReads = (accountId: string, networkRevision?: string) => {
    const id = networkRevision ? getAccountKey({ accountId, networkRevision }) : accountId;
    return walletsApi.util.invalidateTags([
        { type: WalletsApiTags.BALANCE, id },
        { type: WalletsApiTags.HISTORY, id },
    ]);
};
