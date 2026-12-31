import { parseNetworksEnv, toSdkNetworkConfig } from "../networksEnv";
import { getNetworkRevision } from "../../utils/networkRevision";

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

test("enables cost accounting only for the selected Rust network and isolates its cached reads", () => {
    const parse = (rustCanary?: boolean) => parseNetworksEnv(JSON.stringify({
        local: { ...endpoints, rustCanary },
    }));
    const standard = parse().networks[0];
    const disabled = parse(false).networks[0];
    const canary = parse(true);
    expect(canary.issues).toEqual([]);
    expect(toSdkNetworkConfig(canary.networks[0]).rustCanary).toBe(true);
    expect(toSdkNetworkConfig(standard).rustCanary).toBeUndefined();
    expect(getNetworkRevision(standard)).toBe(getNetworkRevision(disabled));
    expect(getNetworkRevision(standard)).not.toBe(getNetworkRevision(canary.networks[0]));
});

test("treats omitted and disabled canary profiles as the same network", () => {
    const parse = (rustCanary: boolean) => parseNetworksEnv(JSON.stringify({
        standard: endpoints, second: { ...endpoints, rustCanary },
    }));
    expect(parse(true).issues).toEqual([]);
    expect(parse(false).issues).toContainEqual({ level: "error", message: expect.stringMatching(/same URLs/) });
});

test.each([
    { rustCanary: "true" },
    { rustCanary: 1 },
    { rustCanary: null },
    { rustCanary: true, nodeApiProfile: "scala" },
    { rustCanary: true, nodeApiProfile: undefined },
    { rustCanary: true, nodeApiProfile: "unknown" },
])("rejects ambiguous canary network settings (%p)", (settings) => {
    const { networks, issues } = parseNetworksEnv(JSON.stringify({ local: { ...endpoints, ...settings } }));
    expect(networks).toEqual([]);
    expect(issues).toContainEqual({ level: "error", networkId: "local", message: expect.stringMatching(/rustCanary/) });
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
