import { configureStore, Middleware } from "@reduxjs/toolkit";
import { WalletTypes } from "@asichain/asi-wallet-sdk";
import walletsStore, { selectSelectedNetworkRevision } from "store/WalletsStore";
import { invalidateAccountReads, walletsApi, WalletsApiTags } from "store/WalletsStore/api";
import { bridgeLock } from "store/WalletsStore/thunks";

jest.mock("./routes", () => ({
    ...jest.requireActual("./routes"),
    bridgeWritesEnabled: true,
    asiNetworkMatches: () => true,
    bridgeRouteById: () => ({ source: { kind: "asi", decimals: 8 }, destination: { routeId: 2 } }),
    withAsiShard: () => ({}),
}));
jest.mock("./asi", () => ({
    getAsiDeployTerms: async () => ({ shardId: "root", limit: 1, price: 1n, fee: 1n }),
    buildAsiBridgeLock: () => "mock",
    submitAsiBridgeLock: async () => ({ status: "source-failed", detail: "refused" }),
}));
jest.mock("./api", () => ({ validateBridgeQuote: async () => undefined, normalizeTxId: () => "mock" }));
jest.mock("./activity", () => ({
    bridgeSourceKey: () => "mock",
    requireClearBridgeSource: async () => undefined,
    newBridgeTransfer: () => ({}),
    saveBridgeTransfer: async () => undefined,
    updateBridgeTransfer: async () => true,
}));

test("ASI signing expires cached fees and a refused lock refreshes balances on preparation and release", async () => {
    const walletService = {
        getActiveNetwork: () => initial.selectedNetwork,
        getPhloTerms: async () => ({ minPhloPrice: "1", maxPhloLimit: null, transferGasReserve: "1" }),
        getAvailableBalance: async () => "100",
        signBridgeDeploy: async () => ({ signature: "mock", data: { shardId: "root", phloLimit: 1, phloPrice: "1" } }),
        addTransactionReservation: async () => ({ id: "reservation" }),
        removeTransactionReservation: jest.fn().mockResolvedValue(undefined),
    };
    const initial = walletsStore(undefined, { type: "init" });
    const invalidations: ReturnType<typeof invalidateAccountReads>[] = [];
    const recordReads: Middleware = () => (next) => (action) => {
        if (walletsApi.util.invalidateTags.match(action)) invalidations.push(action);
        return next(action);
    };
    const store = configureStore({
        reducer: { walletsStore, walletsApi: walletsApi.reducer, auth: () => ({ activeSignerId: "signer" }) },
        preloadedState: {
            walletsStore: {
                ...initial, selectedAccountId: "account",
                wallets: [{
                    id: "wallet", signerId: "signer", isUnlocked: true, type: WalletTypes.HD,
                    accounts: [{ id: "account", address: "sender", index: 0, name: "Sender", publicKey: "test" }],
                }],
            },
        },
        middleware: (defaults) => defaults({ thunk: { extraArgument: { walletService } } }).concat(recordReads, walletsApi.middleware),
    });
    const terms = walletsApi.endpoints.getPhloTerms;
    const request = store.dispatch(terms.initiate(0));
    await request.unwrap();
    request.unsubscribe();
    expect(terms.select(0)(store.getState()).isSuccess).toBe(true);
    const networkRevision = selectSelectedNetworkRevision(store.getState());
    const lock = bridgeLock({
        walletId: "wallet", accountId: "account", networkRevision,
        routeId: "mock", environment: "public-testnet", recipient: "mock", atomicAmount: 1n,
        terms: { shardId: "root", limit: 1, price: 1n, fee: 1n }, assertSelection: () => undefined,
    });
    await expect(store.dispatch(lock)).rejects.toThrow("refused");
    expect(terms.select(0)(store.getState()).isUninitialized).toBe(true);
    expect(walletService.removeTransactionReservation).toHaveBeenCalledWith("wallet", "reservation");
    const refresh = invalidateAccountReads("account", networkRevision);
    expect(invalidations).toEqual([
        walletsApi.util.invalidateTags([{ type: WalletsApiTags.PHLO_TERMS, id: String(initial.networkGeneration) }]),
        refresh, refresh,
    ]);
});
