import { IDBFactory } from "fake-indexeddb";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useBridgeActivity } from "hooks/useBridgeActivity";
import { createElement, ReactNode } from "react";
import { deserialize, serialize } from "v8";
import { newBridgeTransfer, readBridgeTransfers, readPendingBridgeSource, requireClearBridgeSource, saveBridgeTransfer, terminalTransfer, transferRoute, updateBridgeTransfer } from "./activity";
import { getEvmLockStatus } from "./evm";
import { getAsiLockStatus } from "./asi";
import { getBridgeDelivery } from "./api";
import { bridgeRouteById, withAsiShard } from "./routes";
import type { BridgeRoute } from "./routes";

jest.mock("./evm", () => ({ getEvmLockStatus: jest.fn() }));
jest.mock("./asi", () => ({ getAsiLockStatus: jest.fn() }));
jest.mock("./api", () => ({ getBridgeDelivery: jest.fn() }));
jest.mock("./routes", () => ({ ...jest.requireActual("./routes"), bridgeRouteById: jest.fn() }));
jest.mock("store/hooks", () => ({
    useAppDispatch: () => (thunk: Function) => thunk?.(undefined, undefined, {
        walletService: { getReadRateLimiter: () => ({}), matchesBridgeNetwork: () => false },
    }),
}));
jest.mock("store/WalletsStore/thunks", () => ({ releaseAsiBridgeReservation: jest.fn() }));

const route: BridgeRoute = {
    id: "asi:sepolia",
    environment: "public-testnet", apiBase: "/bridge-api",
    source: {
        key: "asi", kind: "asi", label: "ASI Testnet", routeId: 0, decimals: 18,
        networkId: "testnet", shardId: "root", minPhloPrice: 100_000_000_000n, bridgeUri: "rho:id:fixture",
    },
    destination: {
        key: "sepolia", kind: "evm", label: "Sepolia", routeId: 11155111, decimals: 18,
        chainId: 11155111, bridge: "0x1111111111111111111111111111111111111111",
        token: "0x2222222222222222222222222222222222222222",
    },
};
const sender = "1111sender";
const recipient = "0x3333333333333333333333333333333333333333";

test("restores a snapshotless transfer on root after the configured shard changes", () => {
    const legacy = newBridgeTransfer(route, sender, 1n, sender, recipient, "ab".repeat(64));
    const { routeSnapshot: _snapshot, ...transfer } = legacy;
    const current = withAsiShard(route, "named");
    (bridgeRouteById as jest.Mock).mockReturnValue(current);
    expect(transferRoute(transfer)).toEqual(route);
    (bridgeRouteById as jest.Mock).mockReturnValue({ ...current, destination: { ...current.destination, routeId: 1 } });
    expect(transferRoute(transfer)).toBeUndefined();
});

beforeEach(() => {
    Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: new IDBFactory() });
    Object.defineProperty(globalThis, "structuredClone", {
        configurable: true, value: (value: unknown) => deserialize(serialize(value)),
    });
});

test("checks for holds without creating a journal and restores a pending deploy for its signing account", async () => {
    const input = newBridgeTransfer(route, sender, 1n, sender, recipient, "ab".repeat(64));
    await expect(readPendingBridgeSource(input.sourceKey)).resolves.toEqual([]);
    await expect(indexedDB.databases()).resolves.toEqual([]);
    await saveBridgeTransfer(input, true);
    await updateBridgeTransfer(input, { status: "unknown" });

    const [stored] = await readBridgeTransfers(sender, "public-testnet");
    expect(stored).toMatchObject({ amount: "1", status: "unknown", txId: input.txId });
    for (const field of ["privateKey", "signature", "password"]) {
        expect(stored).not.toHaveProperty(field);
    }
    await expect(readBridgeTransfers("1111another", "public-testnet")).resolves.toEqual([]);
    await expect(requireClearBridgeSource(stored.sourceKey)).rejects.toThrow(/pending source/);
    await updateBridgeTransfer(stored, { status: "source-unverified" });
    const [unverified] = await readBridgeTransfers(sender, "public-testnet");
    await expect(requireClearBridgeSource(unverified.sourceKey)).rejects.toThrow(/pending source/);
    await updateBridgeTransfer(unverified, { status: "source-confirmed" });
    await expect(requireClearBridgeSource(unverified.sourceKey)).resolves.toBeUndefined();
});

test("admits only one concurrent ASI lock and preserves the newer source status", async () => {
    const first = newBridgeTransfer(route, sender, 1n, sender, recipient, "12".repeat(64));
    const second = newBridgeTransfer(route, sender, 2n, sender, recipient, "34".repeat(64));
    const results = await Promise.allSettled([saveBridgeTransfer(first, true), saveBridgeTransfer(second, true)]);
    expect(results.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
    const [pending] = await readBridgeTransfers(sender, "public-testnet");
    await updateBridgeTransfer(pending, { status: "source-confirmed" });
    await updateBridgeTransfer(pending, { status: "unknown" });
    const [confirmed] = await readBridgeTransfers(sender, "public-testnet");
    expect(confirmed.status).toBe("source-confirmed");
    await expect(requireClearBridgeSource(first.sourceKey)).resolves.toBeUndefined();
});

test("a recovered prepared record cannot be sent after it has been marked interrupted", async () => {
    const prepared = {
        ...newBridgeTransfer(route, sender, 1n, sender, recipient, "ab".repeat(64)),
        status: "prepared" as const,
    };
    await saveBridgeTransfer(prepared, true);
    const [restored] = await readBridgeTransfers(sender, "public-testnet");
    await expect(updateBridgeTransfer(restored, { status: "source-failed" })).resolves.toBe(true);
    await expect(updateBridgeTransfer(prepared, { status: "unknown" })).resolves.toBe(false);
    await expect(requireClearBridgeSource(prepared.sourceKey)).resolves.toBeUndefined();
});

test("restores the original deployment and updates a delivered row when the destination hash becomes available", async () => {
    const configured = { ...route, source: { ...route.source, txUrl: (id: string) => `https://old.example/transaction/${id}` } };
    const transfer = {
        ...newBridgeTransfer(configured, sender, 1n, sender, recipient, "ab".repeat(64)),
        status: "delivered" as const,
    };
    await saveBridgeTransfer(transfer);
    const [restored] = await readBridgeTransfers(sender, "public-testnet");
    const savedRoute = transferRoute(restored);
    expect(savedRoute?.apiBase).toBe(route.apiBase);
    expect(savedRoute?.source.txUrl?.(transfer.txId)).toBe(configured.source.txUrl(transfer.txId));
    expect(terminalTransfer(restored)).toBe(false);
    await updateBridgeTransfer(restored, { status: "delivered", destinationTx: "12".repeat(32) });
    const [updated] = await readBridgeTransfers(sender, "public-testnet");
    expect(terminalTransfer(updated)).toBe(true);
});


test("scopes history by environment and protects the EVM sender's shared nonce", async () => {
    const fromEvm = { ...route, id: "sepolia:asi", source: route.destination, destination: route.source };
    const txId = "ab".repeat(32);
    const { environment: _environment, ...legacy } = newBridgeTransfer(fromEvm, sender, 1n, recipient, sender, txId);
    const internal = newBridgeTransfer(
        { ...fromEvm, environment: "internal-dev" }, sender, 1n, recipient, sender, txId,
    );
    await saveBridgeTransfer(internal, true);
    await expect(saveBridgeTransfer(legacy, true)).rejects.toThrow(/pending source/);
    await expect(readBridgeTransfers(sender, "public-testnet")).resolves.toEqual([]);
    await expect(readBridgeTransfers(sender, "internal-dev")).resolves.toEqual([internal]);
    await updateBridgeTransfer(internal, { status: "source-failed" });
    await saveBridgeTransfer(legacy, true);
    await expect(readBridgeTransfers(sender, "public-testnet")).resolves.toEqual([legacy]);
});

test("recovers a blocking EVM lock from another account and environment without exposing its history", async () => {
    const fromEvm = { ...route, environment: "internal-dev" as const, id: "sepolia:asi", source: route.destination, destination: route.source };
    const original = newBridgeTransfer(fromEvm, sender, 1n, recipient, sender, "ab".repeat(32));
    await saveBridgeTransfer({ ...original, sourceKey: `internal-dev:${original.sourceKey}` }, true);
    let finish!: (result: { status: "source-failed" }) => void;
    (getEvmLockStatus as jest.Mock).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const client = new QueryClient();
    const { result, unmount } = renderHook(
        () => useBridgeActivity("public-testnet", "1111another", "wallet", "account", original.sourceKey),
        { wrapper: ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children) },
    );
    try {
        await waitFor(() => expect(result.current.hasPendingEvmSource).toBe(true));
        expect(result.current.transfers).toEqual([]);
        await expect(requireClearBridgeSource(original.sourceKey)).rejects.toThrow(/pending source/);
        await act(async () => { finish({ status: "source-failed" }); });
        await waitFor(() => expect(result.current.hasPendingEvmSource).toBe(false));
        expect(result.current.transfers).toEqual([]);
        await expect(requireClearBridgeSource(original.sourceKey)).resolves.toBeUndefined();
    } finally {
        unmount();
        client.clear();
    }
});

test("releases a stale EVM hold on a manual check after the journal changes in another tab", async () => {
    const fromEvm = { ...route, id: "sepolia:asi", source: route.destination, destination: route.source };
    const transfer = newBridgeTransfer(fromEvm, sender, 1n, recipient, sender, "ab".repeat(32));
    await saveBridgeTransfer(transfer, true);
    const observe = getEvmLockStatus as jest.Mock;
    observe.mockResolvedValue(undefined);
    const client = new QueryClient();
    const { result, unmount } = renderHook(
        () => useBridgeActivity("public-testnet", sender, "wallet", "account", transfer.sourceKey),
        { wrapper: ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children) },
    );
    try {
        await waitFor(() => expect(result.current.hasPendingEvmSource).toBe(true));
        await waitFor(() => expect(result.current.isFetching).toBe(false));
        observe.mockClear();
        await updateBridgeTransfer(transfer, { status: "source-failed" }, false);
        expect(result.current.hasPendingEvmSource).toBe(true);

        await act(async () => { await result.current.refetch(); });

        await waitFor(() => expect(result.current.hasPendingEvmSource).toBe(false));
        expect(observe).not.toHaveBeenCalled();
    } finally {
        unmount();
        client.clear();
    }
});

test("keeps the ASI hold during incomplete observations and recovers an Internal Dev transfer from relay history", async () => {
    const original = {
        ...newBridgeTransfer({ ...route, environment: "internal-dev", apiBase: "/internal-bridge-api" }, sender, 1n, sender, recipient, "ab".repeat(64)),
        status: "unknown" as const, observerUrl: "https://observer.example",
    };
    await saveBridgeTransfer(original, true);
    const observer = getAsiLockStatus as jest.Mock;
    const delivery = getBridgeDelivery as jest.Mock;
    observer.mockResolvedValue(undefined);
    delivery.mockResolvedValue({ status: "processing" });
    const client = new QueryClient();
    const { result, unmount } = renderHook(
        () => useBridgeActivity("internal-dev", sender),
        { wrapper: ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children) },
    );
    try {
        await waitFor(() => expect(delivery).toHaveBeenCalledWith(expect.anything(), original.txId, undefined, expect.anything()));
        await expect(requireClearBridgeSource(original.sourceKey)).rejects.toThrow(/pending source/);
        observer.mockRejectedValue(new Error("Observer unavailable"));
        const destinationTx = `0x${"12".repeat(32)}`;
        delivery.mockResolvedValue({ status: "delivered", destinationTx });
        await act(async () => { await result.current.refetch(); });
        await waitFor(() => expect(result.current.transfers?.[0]).toMatchObject({ status: "delivered", destinationTx }));
        await expect(requireClearBridgeSource(original.sourceKey)).resolves.toBeUndefined();
    } finally {
        unmount();
        client.clear();
    }
});

test("resolves an ASI hold in the background from the original validator", async () => {
    const original = {
        ...newBridgeTransfer(route, sender, 1n, sender, recipient, "cd".repeat(64)),
        status: "unknown" as const,
        observerUrl: "https://observer.example",
        validatorUrl: "https://validator.example",
    };
    await saveBridgeTransfer(original, true);
    (getAsiLockStatus as jest.Mock).mockResolvedValue({ status: "source-failed", detail: "ASI deploy status: Expired." });
    (getBridgeDelivery as jest.Mock).mockResolvedValue(undefined);
    const client = new QueryClient();
    const { unmount } = renderHook(
        () => useBridgeActivity("public-testnet", sender, "wallet", "account", undefined, true),
        { wrapper: ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children) },
    );
    try {
        await waitFor(async () => expect((await readBridgeTransfers(sender, "public-testnet"))[0]).toMatchObject({
            status: "source-failed",
        }));
        expect(getAsiLockStatus).toHaveBeenCalledWith(expect.anything(), original.observerUrl, original.txId,
            undefined, undefined, original.validatorUrl);
        await expect(requireClearBridgeSource(original.sourceKey)).resolves.toBeUndefined();
    } finally {
        unmount();
        client.clear();
    }
});

test("restores a public transfer's missing GUID from its source receipt before checking delivery", async () => {
    const original = {
        ...newBridgeTransfer(route, sender, 5n, sender, recipient, "ab".repeat(64)),
        status: "processing" as const, observerUrl: "https://observer.example",
    };
    await saveBridgeTransfer(original);
    const bridgeGuid = `0x${"34".repeat(32)}`;
    const destinationTx = `0x${"12".repeat(32)}`;
    (getAsiLockStatus as jest.Mock).mockResolvedValue({ status: "source-confirmed", bridgeGuid });
    (getBridgeDelivery as jest.Mock).mockResolvedValue({ status: "delivered", destinationTx });
    const client = new QueryClient();
    const { result, unmount } = renderHook(() => useBridgeActivity("public-testnet", sender), {
        wrapper: ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children),
    });
    try {
        await waitFor(() => expect(result.current.transfers?.[0]?.bridgeGuid).toBe(bridgeGuid));
        await act(async () => { await result.current.refetch(); });
        await waitFor(() => expect(result.current.transfers?.[0]).toMatchObject({ status: "delivered", destinationTx }));
        expect(getBridgeDelivery).toHaveBeenCalledWith(expect.anything(), original.txId, bridgeGuid, expect.anything());
    } finally {
        unmount();
        client.clear();
    }
});

test("the first outcome survives a late acknowledgement, competing verdict and journal reopen", async () => {
    const { recordAsiOutcome } = jest.requireActual<typeof import("./activity")>("./activity");
    const original = {
        ...newBridgeTransfer(route, sender, 1n, sender, recipient, "ab".repeat(64)),
        status: "unknown" as const, networkRevision: "first", observerUrl: "https://observer.example",
    };
    await saveBridgeTransfer(original, true);
    const block = { status: "Finalized" as const, blockHash: "A" };
    await expect(recordAsiOutcome({ ...original, networkRevision: "other" }, block)).resolves.toBeUndefined();
    await expect(recordAsiOutcome({ ...original, txId: "other" }, block)).resolves.toBeUndefined();
    await expect(recordAsiOutcome(original, block)).resolves.toEqual(block);
    await updateBridgeTransfer(original, { status: "pending" });
    await expect(recordAsiOutcome(original, { status: "Rejected" })).resolves.toEqual(block);
    await expect(readPendingBridgeSource(original.sourceKey)).resolves.toEqual([
        expect.objectContaining({ status: "pending", asiOutcome: block }),
    ]);
    await expect(requireClearBridgeSource(original.sourceKey)).rejects.toThrow(/pending source/);
});
