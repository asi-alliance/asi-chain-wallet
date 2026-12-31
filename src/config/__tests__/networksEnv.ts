import { parseNetworksEnv, toSdkNetworkConfig } from "../networksEnv";

const endpoints = {
    ValidatorURL: "https://validator.example",
    ReadOnlyURL: "https://observer.example",
    IndexerURL: "https://indexer.example",
    nodeApiProfile: "rust",
};

test("passes the configured signing shard to the SDK", () => {
    const { networks, issues } = parseNetworksEnv(JSON.stringify({
        testnet: { ...endpoints, shardId: "  named-shard  " },
    }));

    expect(issues).toEqual([]);
    expect(toSdkNetworkConfig(networks[0]).shardId).toBe("named-shard");
});

test("leaves discovery to the SDK when the signing shard is omitted", () => {
    const { networks, issues } = parseNetworksEnv(JSON.stringify({ testnet: endpoints }));

    expect(issues).toEqual([]);
    expect(toSdkNetworkConfig(networks[0]).shardId).toBeUndefined();
});

test.each([" ", 42, null])("reports an invalid configured signing shard (%p)", (shardId) => {
    const { networks, issues } = parseNetworksEnv(JSON.stringify({
        testnet: { ...endpoints, shardId },
    }));

    expect(networks).toEqual([]);
    expect(issues).toContainEqual({
        level: "error",
        networkId: "testnet",
        message: "shardId must be a non-empty string when set",
    });
});

const protocol7 = { networkId: "payments", genesisHash: "ab".repeat(32) };
const nativeNetwork = {
    ...endpoints, shardId: "root", nativeTokenDecimals: 18, protocol7,
};

test("enables Protocol 7 only by explicit opt-in and does not require the indexer", () => {
    const { networks, issues } = parseNetworksEnv(JSON.stringify({
        native: { ...nativeNetwork, IndexerURL: undefined },
    }));
    expect(issues).toEqual([]);
    expect(networks[0].protocol7).toEqual({ ...protocol7, phloPrice: "1", phloLimit: 20_000 });
    expect(toSdkNetworkConfig(networks[0])).not.toHaveProperty("protocol7");
    const regular = parseNetworksEnv(JSON.stringify({
        classic: { ...nativeNetwork, protocol7: undefined },
    }));
    expect(regular.networks[0].protocol7).toBeUndefined();
});

test.each([
    { nativeTokenDecimals: 8 },
    { nativeTokenDecimals: undefined },
    { nodeApiProfile: undefined },
    { nodeApiProfile: "other" },
    { ReadOnlyURL: undefined },
    { ReadOnlyURL: "http://observer.example" },
    { ValidatorURL: "https://validator.example/?mode=other" },
    { shardId: undefined },
    { protocol7: null },
    { protocol7: { ...protocol7, networkId: "" } },
    { protocol7: { ...protocol7, genesisHash: "ab" } },
    { protocol7: { ...protocol7, phloPrice: 1 } },
    { protocol7: { ...protocol7, phloPrice: "18446744073709551615" } },
    { protocol7: { ...protocol7, phloLimit: 0 } },
])("refuses an unsafe Protocol 7 configuration (%p)", (override) => {
    const { networks, issues } = parseNetworksEnv(JSON.stringify({
        native: { ...nativeNetwork, ...override },
        classic: endpoints,
    }));
    expect(networks.map(({ id }) => id)).toEqual(["classic"]);
    expect(issues).toContainEqual(expect.objectContaining({ level: "error", networkId: "native" }));
});
