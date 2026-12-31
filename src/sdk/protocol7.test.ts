import { Address, Client, Protocol7Client } from "@asichain/asi-wallet-sdk";
import { parseNetworksEnv, toSdkNetworkConfig } from "config/networksEnv";
import { NETWORKS } from "constants/networks";
import { SdkWalletService } from "./SdkWalletService";
import { checkNativeTransfer, pendingTransferKey, readPendingTransfer } from "./protocol7";

jest.mock("constants/networks", () => ({ NETWORKS: [] }));

const [network] = parseNetworksEnv(JSON.stringify({
    native: {
        ValidatorURL: "https://node.example/validator",
        ReadOnlyURL: "https://node.example/observer",
        nodeApiProfile: "rust", nativeTokenDecimals: 18, shardId: "root",
        protocol7: { networkId: "payments", genesisHash: "ab".repeat(32) },
    },
})).networks;
NETWORKS.push(network);

const sender = "1111" + "3".repeat(48);
const request = {
    walletId: "wallet", accountId: "account", amount: "10000000.000000000000000001",
    to: ("1111" + "2".repeat(48)) as Address,
};
const deployId = "ab".repeat(70);
const key = pendingTransferKey(network, sender);
const sdk = {
    getCurrentNetwork: () => ({ ...network, config: toSdkNetworkConfig(network) }),
    getAccount: () => ({ getAddress: () => sender }),
    getBalance: jest.fn(), getAvailableBalance: jest.fn(), transfer: jest.fn(),
    deploy: jest.fn(), getTransactionsHistory: jest.fn(),
};
const service = new SdkWalletService();
service.attachClient(sdk as unknown as Client);
const storage = new Map<string, string>();

beforeEach(() => {
    storage.clear();
    jest.mocked(localStorage.getItem).mockImplementation((name) => storage.get(name) ?? null);
    jest.mocked(localStorage.setItem).mockImplementation((name, value) => { storage.set(name, value); });
    jest.mocked(localStorage.removeItem).mockImplementation((name) => { storage.delete(name); });
    Object.defineProperty(navigator, "locks", {
        configurable: true,
        value: { request: async (...args: any[]) => args[args.length - 1]({ name: key }) },
    });
});

afterEach(() => {
    jest.restoreAllMocks();
    Reflect.deleteProperty(navigator, "locks");
});

test("uses exact native balances and maximum fees without a legacy read", async () => {
    const balance = jest.spyOn(Protocol7Client.prototype, "getBalance")
        .mockResolvedValue(10_000_000_000_000_000_000_000_001n);
    jest.spyOn(Protocol7Client.prototype, "getFeeAllowance").mockResolvedValue(20_000n);
    expect(service.getActiveNetwork().protocol7).toEqual(network.protocol7);
    await expect(service.getAvailableBalance("wallet", "account")).resolves.toBe(request.amount);
    expect(balance).toHaveBeenCalledWith(sender);
    await expect(service.getPhloTerms(() => false)).resolves.toMatchObject({ transferGasReserve: "20000" });
    balance.mockRejectedValue(new Error("Genesis mismatch"));
    await expect(service.getBalance(sender)).rejects.toThrow("Genesis mismatch");
    expect(sdk.getBalance).not.toHaveBeenCalled();
    expect(sdk.getAvailableBalance).not.toHaveBeenCalled();
});

test("persists only the ID before submit, blocks duplicates and reads the original ID until final", async () => {
    const send = jest.spyOn(Protocol7Client.prototype, "send").mockImplementation(async (_, transfer) => {
        expect(transfer.amount).toBe(10_000_000_000_000_000_000_000_001n);
        await transfer.onSigned(deployId);
        expect([...storage]).toEqual([[key, deployId]]);
        return { status: "unknown", deployId };
    });
    const check = jest.spyOn(Protocol7Client.prototype, "reconcile")
        .mockResolvedValueOnce({ deployId, status: "pending" })
        .mockResolvedValueOnce({ deployId, status: "unknown" })
        .mockResolvedValueOnce({ deployId, status: "confirmed" });
    await expect(service.transfer(request)).resolves.toMatchObject({ status: "unknown" });
    await expect(service.transfer(request)).rejects.toThrow("previous transfer");
    await checkNativeTransfer(network, key, deployId);
    await checkNativeTransfer(network, key, deployId);
    expect(readPendingTransfer(key)).toBe(deployId);
    await checkNativeTransfer(network, key, deployId);
    expect(readPendingTransfer(key)).toBe("");
    expect(check.mock.calls).toEqual([[deployId], [deployId], [deployId]]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(sdk.transfer).not.toHaveBeenCalled();
});

test("does not submit without storage or a cross-tab lock, or on overprecision", async () => {
    const submitted = jest.fn();
    const send = jest.spyOn(Protocol7Client.prototype, "send").mockImplementation(async (_, transfer) => {
        await transfer.onSigned(deployId);
        submitted();
        return { status: "pending", deployId };
    });
    await expect(service.transfer({ ...request, amount: "0.0000000000000000001" })).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    jest.mocked(localStorage.setItem).mockImplementation(() => { throw new Error("Storage unavailable"); });
    await expect(service.transfer(request)).rejects.toThrow("Storage unavailable");
    storage.set(key, "corrupt");
    await expect(service.transfer(request)).rejects.toThrow("previous transfer");
    Reflect.deleteProperty(navigator, "locks");
    await expect(service.transfer(request)).rejects.toThrow("Web Locks");
    expect(submitted).not.toHaveBeenCalled();
});

test("never clears a newer ID and does not invent legacy history", async () => {
    storage.set(key, "ef".repeat(70));
    jest.spyOn(Protocol7Client.prototype, "reconcile").mockResolvedValue({ deployId, status: "failed" });
    await checkNativeTransfer(network, key, deployId);
    expect(readPendingTransfer(key)).toBe("ef".repeat(70));
    await expect(service.getTransactionsHistory("wallet", "account")).rejects.toThrow("unavailable");
    expect(sdk.getTransactionsHistory).not.toHaveBeenCalled();
});
