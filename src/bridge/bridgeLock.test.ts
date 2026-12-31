import { configureStore, Middleware } from "@reduxjs/toolkit";
import { DeployStatus, ReadRateLimitError, ReadRateLimiter, SignerService, WalletTypes } from "@asichain/asi-wallet-sdk";
import walletsStore, { selectSelectedNetworkRevision } from "store/WalletsStore";
import { invalidateAccountReads, walletsApi, WalletsApiTags } from "store/WalletsStore/api";
import { getAsiDeployTerms, submitAsiBridgeLock } from "./asi";
import { IDBFactory } from "fake-indexeddb";
import { deserialize, serialize } from "v8";
import { recordAsiOutcome, saveBridgeTransfer, updateBridgeTransfer } from "./activity";
import { bridgeLock } from "store/WalletsStore/thunks";

jest.mock("./routes", () => ({
    ...jest.requireActual("./routes"),
    bridgeWritesEnabled: true,
    asiNetworkMatches: () => true,
    bridgeRouteById: () => ({ source: { kind: "asi", decimals: 8 }, destination: { routeId: 2 } }),
    withAsiShard: () => ({}),
}));
jest.mock("./asi", () => ({
    getAsiDeployTerms: jest.fn(),
    buildAsiBridgeLock: () => "mock",
    submitAsiBridgeLock: jest.fn(),
}));
jest.mock("./api", () => ({ validateBridgeQuote: async () => undefined, normalizeTxId: () => "mock" }));
jest.mock("./activity", () => ({
    bridgeSourceKey: () => "mock",
    requireClearBridgeSource: async () => undefined,
    newBridgeTransfer: () => ({ id: "entry", txId: "mock", owner: "sender", sourceKey: "mock", environment: "internal-dev", createdAt: Date.now() }),
    recordAsiOutcome: jest.fn(),
    saveBridgeTransfer: jest.fn().mockResolvedValue(undefined),
    updateBridgeTransfer: jest.fn(),
}));

const setup = (rustCanary = false) => {
    (updateBridgeTransfer as jest.Mock).mockResolvedValue(true);
    const initial = walletsStore(undefined, { type: "init" });
    const limiter = new ReadRateLimiter();
    const walletService = {
        getActiveNetwork: () => initial.selectedNetwork,
        getPhloTerms: async () => ({ minPhloPrice: "1", maxPhloLimit: null, transferGasReserve: "1" }),
        getReadRateLimiter: () => limiter,
        matchesBridgeNetwork: () => true,
        watchDeploy: jest.fn().mockReturnValue({ done: new Promise(() => {}), cancel: jest.fn() }),
        startReservationMonitoring: jest.fn(),
        getAvailableBalance: async () => "100",
        signBridgeDeploy: async () => ({ signature: "mock", data: { shardId: "root", phloLimit: 1, phloPrice: "1" } }),
        addTransactionReservation: async () => ({ id: "reservation" }),
        removeTransactionReservation: jest.fn().mockResolvedValue(undefined),
    };
    const invalidations: ReturnType<typeof invalidateAccountReads>[] = [];
    const recordReads: Middleware = () => (next) => (action) => {
        if (walletsApi.util.invalidateTags.match(action)) invalidations.push(action);
        return next(action);
    };
    const store = configureStore({
        reducer: { walletsStore, walletsApi: walletsApi.reducer, auth: () => ({ activeSignerId: "signer" }) },
        preloadedState: {
            walletsStore: {
                ...initial, selectedNetwork: { ...initial.selectedNetwork, rustCanary }, selectedAccountId: "account",
                wallets: [{
                    id: "wallet", signerId: "signer", isUnlocked: true, type: WalletTypes.HD,
                    accounts: [{ id: "account", address: "sender", index: 0, name: "Sender", publicKey: "test" }],
                }],
            },
        },
        middleware: (defaults) => defaults({ thunk: { extraArgument: { walletService } } }).concat(recordReads, walletsApi.middleware),
    });
    const networkRevision = selectSelectedNetworkRevision(store.getState());
    const terms = { shardId: "root", limit: 1, price: 1n, fee: 1n };
    (getAsiDeployTerms as jest.Mock).mockResolvedValue(terms);
    const lock = bridgeLock({
        walletId: "wallet", accountId: "account", networkRevision,
        routeId: "mock", environment: "public-testnet", recipient: "mock", atomicAmount: 1n,
        terms, assertSelection: () => undefined,
    });
    return { store, lock, walletService, invalidations, networkRevision };
};

test("a canary lock posts only the verified request and persists the profile for recovery", async () => {
    const { store, lock, walletService } = setup(true);
    const request = {
        signature: "mock", sigAlgorithm: "secp256k1", deployer: "fixture",
        data: { term: "mock", shardId: "root", phloLimit: 1, phloPrice: "1" },
    };
    const signed = { ...request, deployId: "mock", deployDataProtoBase64: "local" };
    jest.spyOn(walletService, "signBridgeDeploy").mockResolvedValue(signed);
    const verify = jest.spyOn(SignerService, "canaryDeployRequest").mockReturnValue(request);
    try {
        (submitAsiBridgeLock as jest.Mock).mockResolvedValue({ status: "pending" });
        await store.dispatch(lock);
        expect(verify).toHaveBeenCalledWith(signed);
        expect(saveBridgeTransfer).toHaveBeenCalledWith(expect.objectContaining({ rustCanary: true }), true);
        expect((submitAsiBridgeLock as jest.Mock).mock.calls[0][1]).toEqual(request);
    } finally {
        verify.mockRestore();
    }
});

test("a canary lock rejects an unverified SDK response before reserving funds", async () => {
    const { store, lock, walletService } = setup(true);
    const reserve = jest.spyOn(walletService, "addTransactionReservation");
    await expect(store.dispatch(lock)).rejects.toThrow();
    expect(saveBridgeTransfer).not.toHaveBeenCalled();
    expect(reserve).not.toHaveBeenCalled();
    expect(submitAsiBridgeLock).not.toHaveBeenCalled();
});

test("a rate limit on the final terms check prevents signing with previously confirmed fees", async () => {
    const { store, lock, walletService } = setup();
    const sign = jest.spyOn(walletService, "signBridgeDeploy");
    const limit = new ReadRateLimitError("observer", Date.now() + 60_000);
    (getAsiDeployTerms as jest.Mock).mockRejectedValueOnce(limit);
    await expect(store.dispatch(lock)).rejects.toBe(limit);
    expect(sign).not.toHaveBeenCalled();
});

test("ASI signing expires cached fees and a refused lock refreshes balances on preparation and release", async () => {
    const { store, lock, walletService, invalidations, networkRevision } = setup();
    (submitAsiBridgeLock as jest.Mock).mockResolvedValue({ status: "source-failed", detail: "refused" });
    const terms = walletsApi.endpoints.getPhloTerms;
    const request = store.dispatch(terms.initiate(0));
    await request.unwrap();
    request.unsubscribe();
    expect(terms.select(0)(store.getState()).isSuccess).toBe(true);
    await expect(store.dispatch(lock)).rejects.toThrow("refused");
    expect(terms.select(0)(store.getState()).isUninitialized).toBe(true);
    expect(walletService.removeTransactionReservation).toHaveBeenCalledWith("wallet", "reservation");
    const refresh = invalidateAccountReads("account", networkRevision);
    expect(invalidations).toEqual([
        walletsApi.util.invalidateTags([{ type: WalletsApiTags.PHLO_TERMS, id: "0" }]),
        refresh, refresh,
    ]);
});

test.each(["pending", "unknown"])("claim before POST, start monitoring after %s", async (status) => {
    const { store, lock, walletService } = setup();
    (submitAsiBridgeLock as jest.Mock).mockImplementation(async () => {
        expect(updateBridgeTransfer).toHaveBeenCalledWith(expect.anything(), { status: "unknown", reservationId: "reservation" }, false);
        expect(walletService.startReservationMonitoring).not.toHaveBeenCalled();
        expect(walletService.watchDeploy).not.toHaveBeenCalled();
        return { status };
    });
    await store.dispatch(lock);
    expect(submitAsiBridgeLock).toHaveBeenCalledTimes(1);
    expect(walletService.startReservationMonitoring).toHaveBeenCalledWith("wallet", "reservation");
    expect(walletService.watchDeploy).toHaveBeenCalledTimes(1);
    (recordAsiOutcome as jest.Mock).mockImplementation(async (_, outcome) => outcome);
    const [id, callbacks] = walletService.watchDeploy.mock.calls[0];
    expect(id).toBe("mock");
    callbacks.onSnapshot({ source: "validator", result: { status: DeployStatus.REJECTED } });
    expect(recordAsiOutcome).toHaveBeenCalledWith(
        expect.objectContaining({ reservationId: "reservation", txId: "mock" }), { status: "Rejected" },
    );
    expect(walletService.removeTransactionReservation).not.toHaveBeenCalled();
});

test("an interrupted claim never submits or starts the reservation", async () => {
    const { store, lock, walletService } = setup();
    (updateBridgeTransfer as jest.Mock).mockResolvedValueOnce(false);
    await expect(store.dispatch(lock)).rejects.toThrow(/interrupted/);
    expect(submitAsiBridgeLock).not.toHaveBeenCalled();
    expect(walletService.startReservationMonitoring).not.toHaveBeenCalled();
    expect(walletService.removeTransactionReservation).toHaveBeenCalledTimes(1);
});

test("R4 a delayed acknowledgement should not start monitoring a row already delivered", async () => {
    Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: new IDBFactory() });
    Object.defineProperty(globalThis, "structuredClone", {
        configurable: true, value: (value: unknown) => deserialize(serialize(value)),
    });
    const db = jest.requireActual<typeof import("./activity")>("./activity");
    const { store, lock, walletService } = setup();
    (saveBridgeTransfer as jest.Mock).mockImplementation(db.saveBridgeTransfer);
    (updateBridgeTransfer as jest.Mock).mockImplementation(db.updateBridgeTransfer);
    (submitAsiBridgeLock as jest.Mock).mockImplementationOnce(async () => {
        const [item] = await db.readPendingBridgeSource("mock");
        expect(item.status).toBe("unknown");
        // Simulate the activity reader finding a matched destination transaction.
        expect(await db.updateBridgeTransfer(item, { status: "delivered", destinationTx: "dest" }, false)).toBe(true);
        return { status: "pending" };
    });
    await store.dispatch(lock);
    const [item] = await db.readBridgeTransfers("sender", "internal-dev");
    expect(item).toMatchObject({ status: "delivered", destinationTx: "dest" });
    expect(walletService.watchDeploy).not.toHaveBeenCalled();
});
