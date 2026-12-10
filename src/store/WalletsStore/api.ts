import { createApi, fakeBaseQuery } from "@reduxjs/toolkit/query/react";
import {
    ITransactionsHistoryOptions,
    THistorySource,
} from "@asichain/asi-wallet-sdk";
import { ACCOUNT_DATA_POLLING_INTERVAL_SECONDS } from "constants/polling";
import { Transaction } from "types/transactions";
import { IPhloTerms, WalletStoreState } from "types/wallet";
import { RootState } from "store";
import { IThunkExtraArgument } from "store/appThunk";
import { selectIsNetworkOperationPending } from "store/NetworkActivity";
import {
    getNetworkRevision,
    getUnlockedWalletAndAccountFromWalletsMeta,
    IUnlockedWalletAndAccountPathFromMeta,
} from "./helpers";

export const HISTORY_LIMIT = 50;

export enum WalletsApiTags {
    BALANCE = "Balance",
    HISTORY = "History",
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

export interface IHistoryQueryArgs extends IAccountQueryArgs {
    source: THistorySourceFilter;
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
        getTransactionHistory: build.query<Transaction[], IHistoryQueryArgs>({
            queryFn: async (
                { accountId, source, networkRevision },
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
} = walletsApi;
