import { Client, NodeApiProfile } from "@asichain/asi-wallet-sdk";
import axios from "axios";
import { IDBFactory } from "fake-indexeddb";
import { deserialize, serialize } from "v8";
import { clearAsiMonitors } from "bridge/asiMonitor";
import { SdkWalletService } from "sdk/SdkWalletService";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { recordAsiOutcome, readBridgeTransfers, readPendingBridgeSource, updateBridgeTransfer, BridgeTransfer } from "bridge/activity";
import { useBridgeActivity } from "./useBridgeActivity";

jest.mock("bridge/evm", () => ({}));
jest.mock("bridge/activity", () => ({
    ...jest.requireActual("bridge/activity"),
    recordAsiOutcome: jest.fn(),
    readBridgeTransfers: jest.fn(),
    readPendingBridgeSource: jest.fn(),
    updateBridgeTransfer: jest.fn(),
    transferRoute: () => ({ environment: "public-testnet", source: { kind: "asi", networkId: "testnet" } }),
}));

const row = {
    id: "asi:deploy", txId: "deploy", owner: "owner", status: "pending",
    validatorUrl: "https://validator.invalid", observerUrl: "https://observer.invalid",
    reservationId: "reserve", reservedAmount: "10",
} as BridgeTransfer;
const originalFetch = global.fetch;
const adapter = axios.defaults.adapter;
let sdk: Client;
let walletService: SdkWalletService;
const node = jest.fn();
const watch = jest.fn();
const remove = jest.fn();
const transport = jest.fn();
beforeEach(async () => {
    Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: new IDBFactory() });
    Object.defineProperty(globalThis, "structuredClone", {
        configurable: true, value: (value: unknown) => deserialize(serialize(value)),
    });
    axios.defaults.adapter = async (config) => {
        const url = axios.getUri(config);
        const data = node(url) ?? (url.includes("validator") ? { state: "Pending" } : {});
        return { config, data, status: 200, statusText: "OK", headers: {} };
    };
    await openClient();
    (recordAsiOutcome as jest.Mock).mockImplementation(async (_, outcome) => outcome);
    jest.useFakeTimers();
    row.createdAt = Date.now();
    remove.mockResolvedValue(undefined);
    (readBridgeTransfers as jest.Mock).mockResolvedValue([row]);
    (readPendingBridgeSource as jest.Mock).mockResolvedValue([row]);
    global.fetch = transport.mockImplementation(async () => ({
        ok: true, status: 200, text: async () => JSON.stringify({ state: "Pending" }),
    }));
});
afterEach(async () => {
    jest.useRealTimers();
    await sdk?.close();
    axios.defaults.adapter = adapter;
    global.fetch = originalFetch;
});

const tick = async (ms: number) => {
    await act(async () => { jest.advanceTimersByTime(ms); });
    await act(async () => { jest.advanceTimersByTime(0); });
};

async function openClient() {
    sdk = await Client.create({ readRateLimitKey: (url) => url.origin, networksConfig: { testnet: {
        ValidatorURL: row.validatorUrl!, ReadOnlyURL: row.observerUrl!, IndexerURL: "https://indexer.invalid",
        nodeApiProfile: NodeApiProfile.RUST, nativeTokenDecimals: 18,
    } } });
    walletService = new SdkWalletService();
    walletService.attachClient(sdk);
    watch.mockImplementation(sdk.watchDeploy.bind(sdk));
    jest.spyOn(sdk, "watchDeploy").mockImplementation(watch);
    jest.spyOn(sdk, "removeTransactionReservation").mockImplementation(remove);
}

function mount() {
    const store = configureStore({
        reducer: () => ({}),
        middleware: (defaults) => defaults({ thunk: { extraArgument: { walletService } } }),
    });
    const client = new QueryClient();
    const view = renderHook(({ background, owner }) =>
        useBridgeActivity("public-testnet", owner, "wallet", owner, undefined, background), {
        initialProps: { background: false, owner: "owner" },
        wrapper: ({ children }) => <Provider store={store}><QueryClientProvider client={client}>{children}</QueryClientProvider></Provider>,
    });
    return { ...view, close: () => { view.unmount(); client.clear(); } };
}

test.each([0, 1, 3])("one monitor per deploy across Bridge and background with %i other SDK subscribers", async (count) => {
    const options = { startedAtMs: row.createdAt, initialIntervalMs: 5000, timeoutMs: 2700000 };
    const subscribers = Array.from({ length: count }, (_, i) =>
        sdk.watchDeploy(i ? "send-" + i : row.txId,
            {}, options));
    const operations = Math.max(1, count);
    let view = mount();
    await tick(0);
    expect(node).toHaveBeenCalledTimes(2 * operations);
    for (let i = 1; i < 60; i++) {
        const previous = node.mock.calls.length;
        await tick(1000);
        if (count && (i === 12 || i === 25)) {
            view.close();
            view = mount();
            if (i === 12) view.rerender({ background: true, owner: "owner" });
            await tick(0);
        }
        expect(node.mock.calls.length - previous).toBeLessThanOrEqual(2 * operations);
    }
    expect(watch).toHaveBeenCalledWith(row.txId, expect.anything(), expect.objectContaining({
        networkId: "testnet", startedAtMs: row.createdAt, initialIntervalMs: 5000,
    }));
    expect(updateBridgeTransfer).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
    expect(node.mock.calls.filter(([url]) => url.includes("validator"))).toHaveLength(9 * operations);
    expect(node.mock.calls.filter(([url]) => url.includes("observer"))).toHaveLength(3 * operations);
    view.close();
    clearAsiMonitors(walletService);
    subscribers.forEach((subscriber) => subscriber.cancel());
    await tick(60_000);
    expect(node).toHaveBeenCalledTimes(12 * operations);
});

test("a queue verdict releases a missing reservation only once", async () => {
    node.mockImplementation((url) => url.includes("validator") ? { state: "Rejected" } : {});
    remove.mockRejectedValue(new Error("already released"));
    (updateBridgeTransfer as jest.Mock).mockResolvedValueOnce(true).mockResolvedValue(false);
    const view = mount();
    await tick(0);
    await tick(6000);
    expect(updateBridgeTransfer).toHaveBeenCalledWith(row, expect.objectContaining({ status: "source-failed" }), false);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(transport).not.toHaveBeenCalled();
    view.close();
});

test.each(["Failed", "Finalized"])("validator %s alone cannot release a hold in either path", async (state) => {
    node.mockImplementation((url: string) => url.includes("validator") ? { state } : {});
    const view = mount();
    await tick(0);
    await tick(6000);
    expect(transport).not.toHaveBeenCalled();
    expect(updateBridgeTransfer).not.toHaveBeenCalled();
    view.close();

    // Same network id, but a different connection revision. Only use the journal URLs.
    watch.mockClear();
    (readBridgeTransfers as jest.Mock).mockResolvedValue([{ ...row, networkRevision: "previous" }]);
    transport.mockImplementation(async (url: string) => {
        if (url.includes("observer")) throw new Error("offline");
        return { ok: true, status: 200, text: async () => JSON.stringify({ state }) };
    });
    const restored = mount();
    await tick(0);
    for (let i = 1; i < 10; i++) await tick(6000);
    expect(watch).not.toHaveBeenCalled();
    expect(transport).toHaveBeenCalledTimes(6);
    expect(transport.mock.calls.filter(([url]) => url.includes("validator"))).toEqual(
        Array(2).fill([row.validatorUrl + "/api/deploy-finalization-status/deploy", expect.anything()]),
    );
    expect(updateBridgeTransfer).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    restored.close();
});

test("SDK recovery stops the 30 s fallback and checks the finalized lock before release", async () => {
    watch.mockImplementationOnce(() => { throw new Error("not ready"); });
    const view = mount();
    await tick(0);
    expect(transport).toHaveBeenCalledTimes(3);
    for (let i = 0; i < 5; i++) await tick(6000);
    expect(watch).toHaveBeenCalledTimes(2);
    for (let i = 0; i < 5; i++) await tick(6000);
    expect(transport).toHaveBeenCalledTimes(3);
    expect(remove).not.toHaveBeenCalled();

    node.mockImplementation((url: string) => url.includes("validator")
        ? { state: "Finalized" } : { blockHash: "block", finalizationState: "Finalized" });
    transport.mockImplementation(async (url: string) => {
        const body = url.includes("data-at-name")
            ? { expr: [{ ExprMap: { data: { status: { ExprString: { data: "error" } } } } }] }
            : { state: "Finalized", finalizationState: "Finalized", blockHash: "block" };
        return { ok: true, status: 200, text: async () => JSON.stringify(body) };
    });
    (updateBridgeTransfer as jest.Mock).mockResolvedValueOnce(true).mockResolvedValue(false);
    for (let i = 0; i < 5; i++) await tick(6000);
    await tick(6000);
    expect(updateBridgeTransfer).toHaveBeenCalledWith(row,
        expect.objectContaining({ status: "source-failed", detail: "ASI bridge rejected the lock." }), false);
    expect(remove).toHaveBeenCalledTimes(1);
    view.close();
});

test("an expired journal reconciles once, holds funds, then rejoins at the original age", async () => {
    row.createdAt -= 2700001;
    const view = mount();
    await tick(0);
    expect(transport).toHaveBeenCalledTimes(2);
    for (let i = 0; i < 5; i++) await tick(6000);
    expect(watch).toHaveBeenCalledWith(row.txId, expect.anything(),
        expect.objectContaining({ startedAtMs: row.createdAt, initialIntervalMs: 5000 }));
    for (let i = 0; i < 5; i++) await tick(6000);
    expect(transport).toHaveBeenCalledTimes(2);
    expect(remove).not.toHaveBeenCalled();
    view.close();
});

test("switching accounts keeps the journal subscriber running until logout", async () => {
    const reservation = sdk.watchDeploy(row.txId, {},
        { startedAtMs: row.createdAt, initialIntervalMs: 5000, timeoutMs: 2700000 });
    const view = mount();
    await tick(0);
    const handle = watch.mock.results[1].value;
    (readBridgeTransfers as jest.Mock).mockResolvedValue([]);
    view.rerender({ background: false, owner: "other" });
    await tick(0);
    await tick(5000);
    expect(node).toHaveBeenCalledTimes(3);
    expect(remove).not.toHaveBeenCalled();
    view.close();
    walletService.closeSession();
    await expect(handle.done).rejects.toBeDefined();
    reservation.cancel();
});

test("a 429 on the original observer pauses SDK checks without starting fallback", async () => {
    let limited = true;
    axios.defaults.adapter = async (config) => {
        const url = axios.getUri(config);
        node(url);
        const observer = url.includes("observer");
        return { config, data: observer ? {} : { state: "Pending" }, status: observer && limited ? 429 : 200,
            statusText: "", headers: { "retry-after": "60" } };
    };
    const view = mount();
    await tick(0);
    const observerReads = () => node.mock.calls.filter(([url]) => url.includes("observer")).length;
    for (let i = 0; i < 12; i++) await tick(5000);
    expect(observerReads()).toBe(1);
    limited = false;
    await tick(1001);
    expect(observerReads()).toBe(2);
    expect(transport).not.toHaveBeenCalled();
    expect(watch).toHaveBeenCalledTimes(1);
    expect(remove).not.toHaveBeenCalled();
    view.close();
});

const httpResponse = (body: unknown) => ({
    ok: true, status: 200, text: async () => JSON.stringify(body),
});

const verifiedLock = (url: string) => {
    if (url.includes("data-at-name")) {
        return httpResponse({ expr: [{ ExprMap: { data: { status: { ExprString: { data: "ok" } } } } }] });
    }
    if (url.includes("deploy-finalization-status")) {
        return httpResponse({ state: "Finalized", latest_block_hash: "B" });
    }
    return httpResponse({ blockHash: "B", finalizationState: "Finalized", errored: false });
};

test("a late queue rejection cannot replace an already verified lock", async () => {
    (readBridgeTransfers as jest.Mock).mockResolvedValue([{ ...row, networkRevision: "previous" }]);
    let rejectFromQueue!: () => void;
    const delayed = new Promise((resolve) => {
        rejectFromQueue = () => resolve(httpResponse({ state: "Rejected" }));
    });
    transport.mockImplementation(async (url: string) => url.includes("validator") ? delayed : verifiedLock(url));
    const view = mount();
    await tick(0);
    await tick(1000);
    expect(transport).toHaveBeenCalledTimes(4);
    expect(updateBridgeTransfer).toHaveBeenCalledTimes(1);
    rejectFromQueue();
    await tick(0);
    view.close();
    expect(updateBridgeTransfer).toHaveBeenCalledWith(
        expect.objectContaining({ txId: row.txId }), expect.objectContaining({ status: "source-confirmed" }), false,
    );
});

test("a known final block A must not be replaced by B when the journal reopens after expiry", async () => {
    node.mockImplementation((url) => url.includes("validator")
        ? { state: "Pending" } : { finalizationState: "Finalized", blockHash: "A" });
    const first = mount();
    await tick(0);
    const prior = watch.mock.results[0].value;
    first.close();
    await expect(prior.done).resolves.toMatchObject({ blockHash: "A" });
    jest.setSystemTime(row.createdAt + 2_700_001);
    transport.mockImplementation(async (url: string) => verifiedLock(url));
    (updateBridgeTransfer as jest.Mock).mockResolvedValue(true);
    const view = mount();
    await tick(0);
    view.close();
    expect(updateBridgeTransfer).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
});

test("preserve a queue verdict while the UI is detached even if the node forgets it", async () => {
    const first = mount();
    await tick(0);
    const prior = watch.mock.results[0].value;
    first.close();
    node.mockImplementation((url) => url.includes("validator") ? { state: "Rejected" } : {});
    await tick(5000);
    await expect(prior.done).rejects.toMatchObject({ state: "Rejected" });
    const calls = node.mock.calls.length;
    node.mockImplementation((url) => url.includes("validator") ? { state: "Pending" } : {});
    const view = mount();
    await tick(0);
    await tick(6000);
    view.close();
    expect(node).toHaveBeenCalledTimes(calls);
    expect(updateBridgeTransfer).toHaveBeenCalledWith(row, expect.objectContaining({ status: "source-failed" }), false);
});

test("the 30 s fallback interval survives Bridge to background to Bridge", async () => {
    const mismatch = { ...row, networkRevision: "old" };
    (readBridgeTransfers as jest.Mock).mockResolvedValue([mismatch]);
    (readPendingBridgeSource as jest.Mock).mockResolvedValue([mismatch]);
    for (const background of [false, true, false]) {
        const view = mount();
        if (background) view.rerender({ background: true, owner: "owner" });
        await tick(0);
        await tick(1000);
        view.close();
    }
    expect(transport).toHaveBeenCalledTimes(3);
    await tick(27_000);
    const next = mount();
    await tick(0);
    expect(transport).toHaveBeenCalledTimes(6);
    next.close();
});

test("a fresh SDK client uses the original finalized block from IndexedDB before reading a receipt", async () => {
    jest.useRealTimers();
    const db = jest.requireActual<typeof import("bridge/activity")>("bridge/activity");
    const original = { ...row, sourceKey: "testnet:owner" };
    await db.saveBridgeTransfer(original);
    (recordAsiOutcome as jest.Mock).mockImplementation(db.recordAsiOutcome);
    (readBridgeTransfers as jest.Mock).mockImplementation(db.readBridgeTransfers);
    node.mockImplementation((url: string) => url.includes("validator")
        ? { state: "Pending" } : { finalizationState: "Finalized", blockHash: "A" });
    const first = mount();
    await waitFor(async () => {
        const [entry] = await db.readBridgeTransfers("owner", "public-testnet");
        expect(entry.asiOutcome).toEqual({ status: "Finalized", blockHash: "A" });
    });
    first.close();
    await sdk.close();
    await openClient();
    node.mockClear();
    transport.mockImplementation(async (url: string) => verifiedLock(url));
    const view = mount();
    await waitFor(() => expect(transport).toHaveBeenCalledTimes(2));
    expect(node).not.toHaveBeenCalled();
    expect(updateBridgeTransfer).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    view.close();
});

test("a deferred reservation shares the journal watch and preserves its verdict on reopen", async () => {
    jest.useRealTimers();
    const originalCrypto = window.crypto.subtle;
    Object.assign(window.crypto, { subtle: jest.requireActual("crypto").webcrypto.subtle });
    try {
        const wallet = await sdk.createPrivateKeyWallet({
            privateKey: new Uint8Array(32).fill(1), accountName: "test",
        }, "test-only-password");
        const walletId = wallet.getId();
        node.mockReturnValueOnce({ expr: [{ ExprInt: { data: 1000 } }] });
        const reservation = await walletService.addTransactionReservation({
            walletId, accountId: wallet.getAccounts()[0].getId(), kind: "deploy",
            deployId: row.txId, gasCost: 1n, pendingAmount: 10n, term: "Nil",
        }, "test-only-password");
        expect(node.mock.calls).toEqual([[row.observerUrl + "/api/explore-deploy"]]);
        node.mockClear();
        walletService.startReservationMonitoring(walletId, reservation.id);
        const view = mount();
        await waitFor(() => expect(watch).toHaveBeenCalledTimes(1));
        expect(node).toHaveBeenCalledTimes(2);
        expect(transport).not.toHaveBeenCalled();
        expect(await sdk.getReservations(walletId)).toHaveLength(1);
        view.close();

        const db = jest.requireActual<typeof import("bridge/activity")>("bridge/activity");
        const owner = wallet.getAccounts()[0].getAddress();
        const signerId = wallet.getSigner().getId();
        await db.saveBridgeTransfer({ ...row, owner, sourceKey: db.asiBridgeSourceKey("testnet", owner), reservationId: reservation.id });
        (recordAsiOutcome as jest.Mock).mockImplementation(db.recordAsiOutcome);
        await sdk.close();
        await openClient();
        node.mockImplementation((url) => url.includes("validator") ? { state: "Rejected" } : {});
        await walletService.openWallet(signerId, "test-only-password");
        await waitFor(async () => {
            const [entry] = await db.readBridgeTransfers(owner, "public-testnet");
            expect(entry.asiOutcome).toEqual({ status: "Rejected" });
        });
    } finally {
        Object.assign(window.crypto, { subtle: originalCrypto });
    }
});

test("returning to cached Bridge data after background settlement does not restart polling", async () => {
    const view = mount();
    await tick(0);
    view.rerender({ background: true, owner: "owner" });
    await tick(0);
    node.mockImplementation((url) => url.includes("validator") ? { state: "Rejected" } : {});
    (updateBridgeTransfer as jest.Mock).mockResolvedValueOnce(true);
    await tick(5000);
    await tick(10_000);
    expect(remove).toHaveBeenCalledTimes(1);
    (readBridgeTransfers as jest.Mock).mockResolvedValue([{ ...row, status: "source-failed" }]);
    node.mockClear();
    view.rerender({ background: false, owner: "owner" });
    await tick(0);
    await tick(6000);
    view.close();
    expect(node).not.toHaveBeenCalled();
});

test("R4 SDK observer failure must not settle against a conflicting observer lifecycle", async () => {
    node.mockImplementation((url: string) => url.includes("validator") ? { state: "Pending" } :
        url.includes("deploy-finalization-status") ? { state: "Finalized", latest_block_hash: "B" } :
            { finalizationState: "Failed", blockHash: "A" });
    transport.mockImplementation(async (url: string) => ({
        ok: true, status: 200, text: async () => JSON.stringify(url.includes("deploy-finalization-status")
            ? { state: "Finalized", latest_block_hash: "B" } : { finalizationState: "Failed", blockHash: "A" }),
    }));
    (updateBridgeTransfer as jest.Mock).mockResolvedValue(true);
    const view = mount();
    await tick(0);
    await tick(6000);
    expect(remove).not.toHaveBeenCalled();
    view.close();
});
