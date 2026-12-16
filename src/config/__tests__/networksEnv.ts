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
