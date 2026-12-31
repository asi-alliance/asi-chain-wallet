import { type Address, type Client, NodeApiProfile, toExactAtomicAmount } from "@asichain/asi-wallet-sdk";
import { getDefaultDeployPhloLimit } from "../utils/deployFees";
import { SdkWalletService } from "./SdkWalletService";

test("the deploy form uses the canary ceiling only on opted-in networks", () => {
    expect(getDefaultDeployPhloLimit(false, "600000")).toBe("20000000");
    expect(getDefaultDeployPhloLimit(true, null)).toBe("765000");
    expect(getDefaultDeployPhloLimit(true, "9007199254740993")).toBe("765000");
    expect(getDefaultDeployPhloLimit(true, "600000")).toBe("600000");
});

test("the pinned SDK cannot relax the wallet's interactive name checks", async () => {
    const renameAccount = jest.fn();
    const service = new SdkWalletService();
    service.attachClient({ renameAccount } as unknown as Client);
    await expect(service.renameAccount("wallet", "account", "name?")).rejects.toThrow("invalid characters");
    await expect(service.renameAccount("wallet", "account", "a".repeat(31))).rejects.toThrow("30 characters");
    expect(renameAccount).not.toHaveBeenCalled();
});

test("the selected SDK session owns canary balance, transfer and IDE deploy handling", async () => {
    const config = {
        ValidatorURL: "https://validator.example",
        ReadOnlyURL: "https://observer.example",
        IndexerURL: "https://indexer.example",
        nativeTokenDecimals: 18,
        nodeApiProfile: NodeApiProfile.RUST,
        rustCanary: true,
        shardId: "root",
    };
    const submission = { deployId: "3044", subscribe: jest.fn() };
    const client = {
        getCurrentNetwork: () => ({ id: "local", name: "Local", isDefault: true, config }),
        getBalance: jest.fn().mockResolvedValue(9007199254740993n),
        toExactAtomicAmount: (amount: string) => toExactAtomicAmount(amount, config.nativeTokenDecimals),
        transfer: jest.fn().mockResolvedValue(submission),
        deploy: jest.fn().mockResolvedValue(submission),
    };
    const service = new SdkWalletService();
    service.attachClient(client as unknown as Client);
    const network = service.getActiveNetwork();
    expect(network.rustCanary).toBe(true);
    expect(SdkWalletService.toNetworkConfig(network)).toMatchObject(config);
    await expect(service.getBalance("sender")).resolves.toBe("0.009007199254740993");
    const account = { walletId: "wallet", accountId: "account" };
    const to = "1111recipient" as Address;
    await expect(service.transfer({ ...account, to, amount: "0.009007199254740993" }))
        .resolves.toBe(submission);
    expect(client.transfer).toHaveBeenCalledWith({ ...account, to, amount: 9007199254740993n }, undefined);
    const deploy = { ...account, term: "Nil", phloLimit: 765000, phloPrice: "1" };
    await expect(service.deploy(deploy)).resolves.toBe(submission);
    expect(client.deploy).toHaveBeenCalledWith(deploy, undefined);
});
