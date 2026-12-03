import type { Client } from "@asichain/asi-wallet-sdk";
import { IDBFactory } from "fake-indexeddb";
import { SdkWalletService } from "sdk/SdkWalletService";
import { deserialize, serialize } from "v8";
import { asiBridgeSourceKey, BridgeTransfer, saveBridgeTransfer, updateBridgeTransfer } from "./activity";

jest.mock("constants/networks", () => ({ NETWORKS_CONFIG: {} }));

jest.mock("@asichain/asi-wallet-sdk", () => ({
    DEFAULT_PHLO_LIMIT: 10,
    NodeApiProfile: { SCALA: "scala", RUST: "rust" },
    fromAtomicAmount: (amount: bigint) => amount.toString(),
}));

const sender = "1111sender";
const transfer: BridgeTransfer = {
    id: "asi:deploy", owner: sender, sender, recipient: "0xrecipient",
    sourceKey: asiBridgeSourceKey("testnet", sender), environment: "public-testnet",
    routeId: "asi:sepolia", binding: "test", amount: "40", reservedAmount: "45",
    txId: "abcd", status: "source-unverified", createdAt: Date.now() - 6 * 60_000,
};
const sdk = {
    getCurrentNetwork: () => ({ id: "testnet", isDefault: true, config: { nodeApiProfile: "rust", nativeTokenDecimals: 18 } }),
    getCurrentNetworkId: () => "testnet",
    getAccount: () => ({ getAddress: () => sender }),
    getAvailableBalance: jest.fn(),
    getReservations: jest.fn(),
    getTransferGasReserve: () => 5n,
    toExactAtomicAmount: (amount: string) => BigInt(amount),
    transfer: jest.fn(),
    deploy: jest.fn(),
};
const wallet = new SdkWalletService();

beforeEach(() => {
    Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: new IDBFactory() });
    Object.defineProperty(globalThis, "structuredClone", {
        configurable: true, value: (value: unknown) => deserialize(serialize(value)),
    });
    wallet.attachClient(sdk as unknown as Client);
    sdk.getAvailableBalance.mockResolvedValue(100n);
    sdk.getReservations.mockResolvedValue([]);
});

test("keeps the full ASI bridge hold after SDK expiry and avoids counting a live SDK reservation twice", async () => {
    await saveBridgeTransfer(transfer, true);
    sdk.getAvailableBalance.mockResolvedValueOnce(55n);
    sdk.getReservations.mockResolvedValueOnce([{ networkId: "testnet", accountId: "account", details: { deployId: transfer.txId } }]);
    await expect(wallet.getAvailableBalance("wallet", "account")).resolves.toBe("55");
    await expect(wallet.getAvailableBalance("wallet", "account")).resolves.toBe("55");

    await expect(wallet.transfer({ walletId: "wallet", accountId: "account", to: sender, amount: "51" }))
        .rejects.toThrow(/pending bridge/);
    expect(sdk.transfer).not.toHaveBeenCalled();
    const deploy = { walletId: "wallet", accountId: "account", term: "Nil", phloLimit: 5, phloPrice: "12" };
    await expect(wallet.deploy(deploy))
        .rejects.toThrow(/pending bridge/);
    expect(sdk.deploy).not.toHaveBeenCalled();
    const affordableDeploy = { ...deploy, phloPrice: "11" };
    await wallet.deploy(affordableDeploy);
    expect(sdk.deploy).toHaveBeenCalledWith(affordableDeploy, undefined);
    await wallet.transfer({ walletId: "wallet", accountId: "account", to: sender, amount: "50" });
    expect(sdk.transfer).toHaveBeenCalledTimes(1);

    await updateBridgeTransfer(transfer, { status: "source-failed" });
    await expect(wallet.getAvailableBalance("wallet", "account")).resolves.toBe("100");
});
