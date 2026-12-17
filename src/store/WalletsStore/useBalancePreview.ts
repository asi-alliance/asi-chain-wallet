import { useEffect, useState } from "react";
import { useStore } from "react-redux";
import { useAppDispatch, useAppSelector } from "store/hooks";
import { selectActiveWallet, selectSelectedNetworkRevision } from ".";
import {
    getAccountKey,
    IAccountQueryArgs,
    retryInterruptedRead,
    useGetBalanceQuery,
    walletsApi,
} from "./api";
import { retainBalance } from "./balanceReads";
import type { RootState } from "store";

interface Snapshot {
    version: number;
    balance?: string;
    updatedAt?: number;
}

// Accounts keys each card by session, wallet, network revision and account.
// Remember a completed attempt for that visit, without pinning an RTK entry.
export const useBalancePreview = (
    { accountId, networkRevision }: IAccountQueryArgs,
    visible: boolean,
) => {
    const read = useGetBalanceQuery({ accountId, networkRevision }, { cacheOnly: true });
    const dispatch = useAppDispatch();
    const store = useStore<RootState>();
    const key = getAccountKey({ accountId, networkRevision });
    const session = useAppSelector((state) => state.walletsStore.sessionRevision);
    const version = useAppSelector((state) => {
        // Legacy Bridge entries invalidate the account across all revisions.
        const versions = state.walletsStore.balanceInvalidations;
        return (versions[key] ?? 0) + (versions[accountId] ?? 0);
    });
    const [snapshot, setSnapshot] = useState<Snapshot>();
    const { currentData, fulfilledTimeStamp, isFetching, isError } = read;
    const completed = !isFetching && (currentData !== undefined ||
        (isError && !retryInterruptedRead({ endpointState: read })));
    useEffect(() => {
        if (!completed) return;
        setSnapshot((previous) => {
            // A failed manual refresh may have recreated an evicted entry.
            if (currentData === undefined && previous?.version === version) return previous;
            return { version, balance: currentData, updatedAt: fulfilledTimeStamp };
        });
    }, [completed, currentData, fulfilledTimeStamp, version]);

    const needed = visible && !completed && snapshot?.version !== version;
    useEffect(() => {
        if (!needed || document.hidden) return;
        const state = store.getState();
        if (
            state.walletsStore.sessionRevision !== session ||
            state.walletsStore.selectedAccountId === accountId ||
            selectSelectedNetworkRevision(state) !== networkRevision ||
            !selectActiveWallet(state)?.accounts.some((account) => account.id === accountId)
        ) return;

        const args = { accountId, networkRevision };
        const endpoint = walletsApi.endpoints.getBalance;
        const cached = endpoint.select(args)(state);
        if (cached.data !== undefined || (cached.isError && !retryInterruptedRead({ endpointState: cached }))) return;

        const release = retainBalance(store.getState, key);
        const request = dispatch(endpoint.initiate(args));
        return () => {
            request.unsubscribe();
            release();
        };
    }, [needed, store, dispatch, session, accountId, networkRevision, key]);

    const saved = snapshot?.version === version ? snapshot : undefined;
    return {
        balance: currentData ?? saved?.balance,
        updatedAt: fulfilledTimeStamp ?? saved?.updatedAt,
        loading: isFetching,
    };
};
