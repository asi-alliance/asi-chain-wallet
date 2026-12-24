import { useEffect, useMemo, useRef, useState } from "react";
import { skipToken } from "@reduxjs/toolkit/query/react";
import { HISTORY_INTERVAL_MS } from "constants/polling";
import { dedupeTransactions, IHistoryPage } from "services/indexerHistory";
import { useAppDispatch } from "store/hooks";
import {
    getReadTag,
    IHistoryQueryArgs,
    useGetTransactionHistoryQuery,
    walletsApi,
} from "store/WalletsStore/api";

// Polling can move the page boundary. Keep the displaced rows only if
// the refreshed page still overlaps the snapshot we paged from.
function joinPages(first: IHistoryPage, snapshot?: IHistoryPage): IHistoryPage {
    const cursor = first.nextCursor;
    if (cursor && snapshot) {
        const boundary = cursor.transferId === null
            ? cursor.deployId
            : `${cursor.deployId}:${cursor.transferId}`;
        const index = snapshot.transactions.findIndex((tx) => tx.id === boundary);
        if (index >= 0) {
            return {
                transactions: dedupeTransactions([
                    ...first.transactions,
                    ...snapshot.transactions.slice(index + 1),
                ]),
                nextCursor: snapshot.nextCursor,
            };
        }
    }
    return { ...first, transactions: dedupeTransactions(first.transactions) };
}

export function useHistoryPages(args: IHistoryQueryArgs | typeof skipToken) {
    const dispatch = useAppDispatch();
    const key = args === skipToken ? undefined : getReadTag(args).id;
    const { currentData, isFetching, isError, fulfilledTimeStamp } =
        useGetTransactionHistoryQuery(args, { pollingInterval: HISTORY_INTERVAL_MS });
    const [snapshot, setSnapshot] = useState<(IHistoryPage & { key: string })>();
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState(false);
    const pending = useRef<{ abort: () => void }>();

    useEffect(() => {
        setSnapshot(undefined);
        setLoading(false);
        setError(false);
        return () => {
            pending.current?.abort();
            pending.current = undefined;
        };
    }, [key]);

    const page = useMemo(() =>
        currentData && joinPages(currentData, snapshot?.key === key ? snapshot : undefined),
    [currentData, key, snapshot]);

    const loadMore = async () => {
        if (!key || args === skipToken || !page?.nextCursor || pending.current) return;
        setError(false);
        setLoading(true);
        const request = dispatch(walletsApi.endpoints.getTransactionHistory.initiate(
            { ...args, cursor: page.nextCursor }, { forceRefetch: true },
        ));
        pending.current = request;
        try {
            const older = await request.unwrap();
            if (pending.current !== request) return;
            setSnapshot({
                key,
                // Pending reservations come from the latest first page only.
                transactions: [
                    ...page.transactions.filter((tx) => tx.status !== "pending"),
                    ...older.transactions,
                ],
                nextCursor: older.nextCursor,
            });
        } catch {
            if (pending.current === request) setError(true);
        } finally {
            request.unsubscribe();
            if (pending.current === request) {
                pending.current = undefined;
                setLoading(false);
            }
        }
    };

    return {
        page, isFetching, isError, fulfilledTimeStamp,
        loadMore, isLoadingMore: loading, loadMoreError: error,
    };
}
