import { createApi, fakeBaseQuery } from "@reduxjs/toolkit/query/react";
import { ITransactionsHistoryOptions } from "@asichain/asi-wallet-sdk";
import { ACCOUNT_DATA_POLLING_INTERVAL_SECONDS } from "constants/polling";
import { Transaction } from "types/transactions";
import { IPhloTerms, WalletStoreState } from "types/wallet";
import { RootState } from "store";
import { IThunkExtraArgument } from "store/appThunk";
import { selectIsNetworkOperationPending } from "store/NetworkActivity";
import {
    buildTransactionHistoryRequest,
    dedupeTransactions,
    HISTORY_PAGE_SIZE,
    HISTORY_VIEW,
    historyEndpoint,
    IHistoryCursor,
    IHistoryPage,
    IHistoryRow,
    mapHistoryRows,
    parseHistoryCursor,
    parseHistoryRows,
} from "services/indexerHistory";
import {
    getNetworkRevision,
    getUnlockedWalletAndAccountFromWalletsMeta,
    IUnlockedWalletAndAccountPathFromMeta,
} from "./helpers";

export const HISTORY_LIMIT = HISTORY_PAGE_SIZE;

export enum WalletsApiTags {
    BALANCE = "Balance",
    HISTORY = "History",
}

export interface IAccountQueryArgs {
    accountId: string;
    networkRevision: string;
}

export interface IHistoryQueryArgs extends IAccountQueryArgs {
    /** Omit for the first page; pass a page cursor to load older rows. */
    cursor?: IHistoryCursor | null;
}

const NETWORK_CONFIGURATION_CHANGED_ERROR =
    "The network configuration changed while the request was running";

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

const readHistoryRows = async (
    indexerUrl: string,
    address: string,
    limit: number,
    cursor: IHistoryCursor | null | undefined,
    signal: AbortSignal,
): Promise<IHistoryRow[]> => {
    const { query, variables } = buildTransactionHistoryRequest(
        address,
        limit,
        cursor,
    );
    const response = await fetch(
        historyEndpoint(indexerUrl),
        {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ query, variables }),
            signal,
        },
    );

    if (!response.ok) {
        throw new Error(
            `Indexer history query failed: HTTP ${response.status}`,
        );
    }

    const payload = await response.json();

    if (Array.isArray(payload?.errors) && payload.errors.length > 0) {
        throw new Error(
            typeof payload.errors[0]?.message === "string"
                ? payload.errors[0].message
                : "Indexer history query failed",
        );
    }

    return parseHistoryRows(payload?.data?.[HISTORY_VIEW]);
};

export const walletsApi = createApi({
    reducerPath: "walletsApi",
    baseQuery: fakeBaseQuery<string>(),
    tagTypes: [WalletsApiTags.BALANCE, WalletsApiTags.HISTORY],
    refetchOnMountOrArgChange: true,
    keepUnusedDataFor: ACCOUNT_DATA_POLLING_INTERVAL_SECONDS,
    endpoints: (build) => ({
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
            queryFn: async (
                { accountId, networkRevision },
                { getState, extra },
            ) => {
                const { wallets } = (getState() as RootState).walletsStore;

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

                try {
                    const balance = await getWalletService(extra).getAvailableBalance(
                        wallet.id,
                        accountId,
                    );

                    return isSelectedNetworkRevision(getState, networkRevision)
                        ? { data: balance }
                        : { error: NETWORK_CONFIGURATION_CHANGED_ERROR };
                } catch (error: unknown) {
                    return {
                        error: toErrorMessage(error, "Failed to fetch balance"),
                    };
                }
            },
            providesTags: (_result, _error, { accountId }) => [
                { type: WalletsApiTags.BALANCE, id: accountId },
            ],
        }),
        getTransactionHistory: build.query<IHistoryPage, IHistoryQueryArgs>({
            queryFn: async (
                { accountId, cursor, networkRevision },
                { getState, extra, signal },
            ) => {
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
                const walletService = getWalletService(extra);

                const mapSdkTransaction = (tx: {
                    id: string;
                    deployId?: string;
                    from: string;
                    to?: string;
                    amount?: string;
                    nativeTokenDecimals?: number;
                    networkId?: string;
                    timestamp: Date | string;
                    status: Transaction["status"];
                    type: Transaction["type"];
                }): Transaction => ({
                    id: tx.id,
                    deployId: tx.deployId ?? tx.id,
                    from: tx.from,
                    to: tx.to ?? "",
                    amount: tx.amount ?? "",
                    nativeTokenDecimals:
                        tx.nativeTokenDecimals ??
                        (tx.networkId
                            ? walletService.getNetworkNativeTokenDecimals(
                                  tx.networkId,
                              )
                            : walletService.getNetworkNativeTokenDecimals(
                                  walletService.getActiveNetworkId(),
                              )),
                    // Prefer ISO so client-side Date filters parse reliably.
                    timestamp: serializeHistoryTimestamp(tx.timestamp),
                    status: tx.status,
                    type: tx.type,
                });

                const readPending = async (): Promise<Transaction[]> => {
                    if (cursor) {
                        return [];
                    }

                    const pendingOptions: ITransactionsHistoryOptions = {
                        sources: ["pending"],
                    };

                    const pending = await walletService.getTransactionsHistory(
                        wallet.id,
                        accountId,
                        pendingOptions,
                    );

                    return pending.map(mapSdkTransaction);
                };

                try {
                    const network = walletService.getActiveNetwork();
                    const rows = await readHistoryRows(
                        network.indexerUrl,
                        walletAndAccount.account.address,
                        HISTORY_LIMIT,
                        cursor,
                        signal,
                    );

                    if (!isSelectedNetworkRevision(getState, networkRevision)) {
                        return { error: NETWORK_CONFIGURATION_CHANGED_ERROR };
                    }

                    const executed = mapHistoryRows(
                        rows,
                        walletAndAccount.account.address,
                        walletService.getNetworkNativeTokenDecimals(
                            network.id,
                        ),
                    );
                    const pending = await readPending();
                    // Pending reservations are newer than every executed page.
                    const transactions = dedupeTransactions([
                        ...pending,
                        ...executed,
                    ]).sort(
                        (left, right) =>
                            Date.parse(right.timestamp) -
                            Date.parse(left.timestamp),
                    );

                    return {
                        data: {
                            transactions,
                            nextCursor: parseHistoryCursor(rows, HISTORY_LIMIT),
                        },
                    };
                } catch (error: unknown) {
                    if (cursor) {
                        return {
                            error: toErrorMessage(
                                error,
                                "Failed to load older transactions",
                            ),
                        };
                    }

                    // Indexers without the merged view (older custom networks)
                    // keep the previous single-window SDK history.
                    try {
                        const fallback =
                            await walletService.getTransactionsHistory(
                                wallet.id,
                                accountId,
                                { pagination: { limit: HISTORY_LIMIT } },
                            );

                        if (
                            !isSelectedNetworkRevision(
                                getState,
                                networkRevision,
                            )
                        ) {
                            return {
                                error: NETWORK_CONFIGURATION_CHANGED_ERROR,
                            };
                        }

                        return {
                            data: {
                                transactions:
                                    fallback.map(mapSdkTransaction),
                                nextCursor: null,
                            },
                        };
                    } catch (fallbackError: unknown) {
                        return {
                            error: toErrorMessage(
                                fallbackError,
                                "Failed to fetch transaction history",
                            ),
                        };
                    }
                }
            },
            providesTags: (_result, _error, { accountId }) => [
                { type: WalletsApiTags.HISTORY, id: accountId },
            ],
        }),
    }),
});

export const {
    useGetPhloTermsQuery,
    useGetBalanceQuery,
    useLazyGetBalanceQuery,
    useGetTransactionHistoryQuery,
    useLazyGetTransactionHistoryQuery,
} = walletsApi;
