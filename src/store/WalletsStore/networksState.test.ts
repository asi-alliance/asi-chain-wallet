import { NETWORKS } from "constants/networks";
import walletsStore, { networksStateChanged } from ".";

jest.mock("config/walletEnv", () => ({
    walletEnv: {
        NETWORKS: JSON.stringify({
            testnet: {
                name: "QA Testnet",
                ValidatorURL: "https://validator.invalid",
                ReadOnlyURL: "https://observer.invalid",
                IndexerURL: "https://indexer.invalid/graphql",
            },
        }),
    },
}));

test("SDK snapshots preserve configured names and apply service URL changes", () => {
    const sdkNetwork = { ...NETWORKS[0], name: "testnet" };
    const initial = walletsStore(
        undefined,
        networksStateChanged({ networks: [sdkNetwork], selectedNetwork: sdkNetwork }),
    );

    expect(initial.selectedNetwork.name).toBe("QA Testnet");

    const serviceUrls = {
        bridgeBackendUrl: "https://bridge.invalid",
        explorerUrl: "https://explorer.invalid",
        faucetUrl: "https://faucet.invalid",
    };
    const updatedNetwork = { ...sdkNetwork, ...serviceUrls };
    const event = networksStateChanged({
        networks: [updatedNetwork],
        selectedNetwork: updatedNetwork,
    });
    const updated = walletsStore(initial, event);

    expect(updated.selectedNetwork).toMatchObject({ name: "QA Testnet", ...serviceUrls });
    expect(updated.networks[0]).toBe(updated.selectedNetwork);
    expect(updated.networkGeneration).toBe(initial.networkGeneration);
    expect(walletsStore(updated, event)).toBe(updated);
});
