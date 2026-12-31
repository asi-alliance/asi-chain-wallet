import { isAnyOf, Middleware } from "@reduxjs/toolkit";
import { WalletStoreState } from "types/wallet";
import { balanceRefreshCompleted } from ".";
import { getAccountKey, getReadTag, walletsApi, WalletsApiTags } from "./api";

const { getBalance, getTransactionHistory } = walletsApi.endpoints;
const started = isAnyOf(getBalance.matchPending, getTransactionHistory.matchPending);
const finished = isAnyOf(
    getBalance.matchFulfilled,
    getBalance.matchRejected,
    getTransactionHistory.matchFulfilled,
    getTransactionHistory.matchRejected,
);

interface ReadState {
    walletsStore: WalletStoreState;
    walletsApi: ReturnType<typeof walletsApi.reducer>;
}

interface PendingRead {
    type: WalletsApiTags;
    accountId: string;
    key: string;
    stale: boolean;
}

// RTK Query 1.9 drops refetches for pending keys. Track only in-flight
// reads, including polls and first loads that haven't provided tags yet.
export const walletReadLifecycle: Middleware<{}, ReadState> = ({ getState, dispatch }) => {
    const pending = new Map<string, PendingRead>();
    return (next) => (action) => {
        const session = getState().walletsStore.sessionRevision;
        if (walletsApi.util.resetApiState.match(action)) {
            pending.clear();
        } else if (started(action)) {
            const { arg, requestId } = action.meta;
            pending.set(requestId, {
                type: getBalance.matchPending(action) ? WalletsApiTags.BALANCE : WalletsApiTags.HISTORY,
                accountId: arg.originalArgs.accountId,
                key: getAccountKey(arg.originalArgs),
                stale: false,
            });
        } else if (walletsApi.util.invalidateTags.match(action)) {
            for (const tag of action.payload) {
                if (!tag || typeof tag !== "object") continue;
                for (const read of pending.values()) {
                    if (tag.type === read.type && (tag.id === read.accountId || tag.id === read.key)) {
                        read.stale = true;
                    }
                }
            }
        }

        const result = next(action);
        if (session !== getState().walletsStore.sessionRevision) {
            // Let the reducers lock the old wallet before dropping subscriptions.
            dispatch(walletsApi.util.resetApiState());
        } else if (finished(action)) {
            const { arg, requestId } = action.meta;
            const read = pending.get(requestId);
            pending.delete(requestId);
            const state = getState();
            const current = state.walletsApi.queries[arg.queryCacheKey];
            // A reset clears pending. Eviction can also replace the request
            // within the same session before the old response arrives.
            if (!read || current?.requestId !== requestId) return result;
            if (read.stale) {
                dispatch(walletsApi.util.invalidateTags([getReadTag(arg.originalArgs)]));
            } else if (getBalance.matchFulfilled(action) && current.status === "fulfilled") {
                const previous = state.walletsStore.balanceRefreshRequests[read.key];
                if (previous !== undefined && previous !== requestId) {
                    dispatch(balanceRefreshCompleted(read.key));
                }
            }
        }
        return result;
    };
};
