import { useEffect, useRef, useState } from "react";

export type TCopyStatus = "copied" | "failed";

export interface ICopyResult {
    value: string;
    status: TCopyStatus;
}

export interface IUseCopyToClipboard {
    result: ICopyResult | null;
    isCopying: boolean;
    copy: (value: string) => void;
}

interface ICopyStore {
    result: ICopyResult | null;
    listeners: Set<() => void>;
    timerId: number | undefined;
    pending: number;
}

const DEFAULT_COPIED_STATUS_DURATION_MS: number = 2000;
const FAILED_STATUS_DURATION_MS: number = 4000;

const channelStores = new Map<string, ICopyStore>();
let writeQueue: Promise<void> = Promise.resolve();
let latestRequestId = 0;

const noop = (): void => undefined;

const CLIPBOARD_WRITE_TIMEOUT_MS: number = 3000;

const writeToClipboard = (value: string): Promise<void> =>
    new Promise<void>((resolve, reject) => {
        const timerId = window.setTimeout(
            () => reject(new Error("Clipboard write timed out")),
            CLIPBOARD_WRITE_TIMEOUT_MS,
        );

        navigator.clipboard
            .writeText(value)
            .then(resolve, reject)
            .finally(() => window.clearTimeout(timerId));
    });

const createStore = (): ICopyStore => ({
    result: null,
    listeners: new Set(),
    timerId: undefined,
    pending: 0,
});

const getStore = (channel?: string): ICopyStore => {
    if (!channel) {
        return createStore();
    }

    let store = channelStores.get(channel);

    if (!store) {
        store = createStore();
        channelStores.set(channel, store);
    }

    return store;
};

const adjustPending = (store: ICopyStore, delta: number): void => {
    store.pending += delta;
    store.listeners.forEach((listener) => listener());
};

const publish = (
    store: ICopyStore,
    result: ICopyResult | null,
    clearAfterMs: number = DEFAULT_COPIED_STATUS_DURATION_MS,
    failedClearMs?: number,
): void => {
    window.clearTimeout(store.timerId);
    store.timerId = undefined;
    store.result = result;
    store.listeners.forEach((listener) => listener());

    if (result?.status === "copied") {
        store.timerId = window.setTimeout(
            () => publish(store, null),
            clearAfterMs,
        );
    } else if (
        result?.status === "failed" &&
        failedClearMs !== undefined
    ) {
        store.timerId = window.setTimeout(
            () => publish(store, null),
            failedClearMs,
        );
    }
};

export const useCopyToClipboard = (
    copiedStatusDurationMs: number = DEFAULT_COPIED_STATUS_DURATION_MS,
    channel?: string,
): IUseCopyToClipboard => {
    const storeRef = useRef<ICopyStore | null>(null);

    if (!storeRef.current) {
        storeRef.current = getStore(channel);
    }

    const store = storeRef.current;
    const [, rerender] = useState(0);
    const [pendingCount, setPendingCount] = useState(0);
    const isCopyingRef = useRef(false);

    useEffect(() => {
        const listener = (): void => rerender((count) => count + 1);

        store.listeners.add(listener);

        return () => {
            store.listeners.delete(listener);
        };
    }, [store]);

    const copyDirect = (value: string): void => {
        if (isCopyingRef.current) {
            return;
        }

        isCopyingRef.current = true;
        setPendingCount((count) => count + 1);
        publish(store, null);

        navigator.clipboard
            .writeText(value)
            .then(
                () =>
                    publish(
                        store,
                        { value, status: "copied" },
                        copiedStatusDurationMs,
                    ),
                () => publish(store, { value, status: "failed" }),
            )
            .finally(() => {
                isCopyingRef.current = false;
                setPendingCount((count) => count - 1);
            });
    };

    const copyQueued = (value: string): void => {
        const requestId = ++latestRequestId;

        adjustPending(store, 1);
        publish(store, null);

        const task = writeQueue.then(() => writeToClipboard(value));

        writeQueue = task.then(noop, noop);

        task.then(
            () => {
                if (requestId === latestRequestId) {
                    publish(
                        store,
                        { value, status: "copied" },
                        copiedStatusDurationMs,
                    );
                }
            },
            () => {
                if (requestId === latestRequestId) {
                    publish(
                        store,
                        { value, status: "failed" },
                        undefined,
                        FAILED_STATUS_DURATION_MS,
                    );
                }
            },
        ).finally(() => adjustPending(store, -1));
    };

    const copy = (value: string): void =>
        channel ? copyQueued(value) : copyDirect(value);

    return { result: store.result, isCopying: pendingCount > 0 || store.pending > 0, copy };
};
