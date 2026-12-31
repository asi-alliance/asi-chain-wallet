import { exactBridgeAmounts, MAX_BRIDGE_AMOUNT, readBridgeAmount } from "./amounts";
import { getApiRoute, getBridgeDelivery, loadBridgeConfig, matchBridgeMessage, validateBridgeQuote } from "./api";
import { asiLockResult, buildAsiBridgeLock, getAsiDeployTerms, getAsiLockStatus, submitAsiBridgeLock } from "./asi";
import { asiNetworkMatches } from "./routes";
import type { AsiBridgeChain, BridgeRoute, EvmBridgeChain } from "./routes";
import { ReadRateLimiter, type SignedResult } from "@asichain/asi-wallet-sdk";
import { parseNetworksEnv } from "config/networksEnv";

const asi: AsiBridgeChain = {
    kind: "asi", key: "asi", label: "ASI Testnet", decimals: 18, routeId: 0,
    networkId: "testnet", shardId: "root", minPhloPrice: 100_000_000_000n, bridgeUri: "rho:id:fixture",
};
const evm: EvmBridgeChain = {
    kind: "evm", key: "sepolia", label: "Sepolia", decimals: 18, routeId: 11155111, chainId: 11155111,
    bridge: "0x1111111111111111111111111111111111111111",
    token: "0x2222222222222222222222222222222222222222",
};
const toEvm: BridgeRoute = { id: "asi:sepolia", environment: "public-testnet", apiBase: "/bridge-api", source: asi, destination: evm };
const toAsi: BridgeRoute = { id: "sepolia:asi", environment: "public-testnet", apiBase: "/bridge-api", source: evm, destination: asi };
const internalToAsi: BridgeRoute = { ...toAsi, environment: "internal-dev", apiBase: "/internal-bridge-api" };
const evmHash = `0x${"12".repeat(32)}`;
const asiDeployId = "ab".repeat(64);
const guid = `0x${"34".repeat(32)}`;

const response = (body: unknown, status = 200) => ({
    text: async () => JSON.stringify(body),
    status,
    ok: status >= 200 && status < 300,
});
const fetchMock = jest.fn();
const limiter = new ReadRateLimiter();
const read = { limiter, schedule: {} };
const originalFetch = global.fetch;
beforeEach(() => { global.fetch = fetchMock; fetchMock.mockReset(); });
afterEach(() => { global.fetch = originalFetch; });

test("keeps atomic precision and rejects overflow, dust and lossy API numbers", () => {
    expect(exactBridgeAmounts(1n, 18, 18)).toEqual({ shared: 1n, destination: 1n });
    expect(readBridgeAmount(MAX_BRIDGE_AMOUNT.toString())).toBe(MAX_BRIDGE_AMOUNT);
    expect(() => readBridgeAmount(Number.MAX_SAFE_INTEGER + 1)).toThrow();
    expect(() => exactBridgeAmounts(MAX_BRIDGE_AMOUNT, 8, 18)).toThrow();
    expect(() => exactBridgeAmounts(1n, 18, 8)).toThrow(/precision/);
});

test("validates the exact full-minimum v2 quote and fails closed on incompatible precision", async () => {
    const config = {
        sharedDecimals: 18,
        chains: [
            { key: "asi-testnet", kind: "asi", routeId: "0", localDecimals: "18", bridgeUri: asi.bridgeUri },
            { key: "eth-sepolia", kind: "evm", routeId: evm.routeId, localDecimals: 18, bridgeAddress: evm.bridge, tokenAddress: evm.token },
        ],
        routes: [{ source: "asi-testnet", destination: "eth-sepolia" }],
    };
    const amount = "9007199254740993";
    const quote = {
        requestedAmount: amount, bridgedAmount: amount, sharedAmount: amount, destinationAmount: amount, dust: "0",
    };
    const serve = (data: unknown) => response({ success: true, data });
    fetchMock.mockResolvedValueOnce(serve(config)).mockResolvedValueOnce(serve(quote));
    await expect(validateBridgeQuote(toEvm, BigInt(amount))).resolves.toBeUndefined();
    const requested = new URL(fetchMock.mock.calls[1][0], "https://wallet.example");
    expect(Object.fromEntries(requested.searchParams)).toEqual({
        source: "asi-testnet", destination: "eth-sepolia", amount, minBridgedAmount: amount,
    });

    fetchMock.mockResolvedValueOnce(serve(config)).mockResolvedValueOnce(serve({ ...quote, dust: "1" }));
    await expect(validateBridgeQuote(toEvm, BigInt(amount))).rejects.toThrow(/quote/);
    fetchMock.mockResolvedValueOnce(serve({
        ...config, chains: [{ ...config.chains[0], localDecimals: 8 }, config.chains[1]],
    }));
    await expect(validateBridgeQuote(toEvm, BigInt(amount))).rejects.toThrow(/Route settings/);

    fetchMock.mockResolvedValueOnce(serve({
        ...config, chains: [{ ...config.chains[0], bridgeUri: "rho:id:devnet" }, config.chains[1]],
    }));
    await expect(validateBridgeQuote(toEvm, BigInt(amount))).rejects.toThrow(/contracts/);

    fetchMock.mockResolvedValueOnce(serve(config));
    await expect(validateBridgeQuote(toAsi, BigInt(amount))).rejects.toThrow(/Route settings/);

    fetchMock.mockResolvedValueOnce(serve({
        ...config, applications: [{ chain: "eth-sepolia", address: evm.bridge, available: false }],
    }));
    await expect(validateBridgeQuote(toEvm, BigInt(amount))).rejects.toThrow(/temporarily unavailable/);
});

test.each(["outbound", "inbound"])("requires an explicit ASI shard for %s bridge quotes", async (direction) => {
    const unpinnedAsi = { ...asi, shardId: undefined };
    const route = direction === "outbound"
        ? { ...toEvm, source: unpinnedAsi }
        : { ...toAsi, destination: unpinnedAsi };

    await expect(validateBridgeQuote(route, 1n)).rejects.toThrow(/Configure the ASI shard/);
    expect(fetchMock).not.toHaveBeenCalled();
});

test("tracks older records by their actual transaction identifier and route", async () => {
    const valid = {
        source_chain: evm.routeId, destination_chain: asi.routeId, source_tx_hash: guid,
        params: { metadata: { sourceChainTxId: evmHash } }, relay_tx_hash: asiDeployId, status: "relayed",
    };
    expect(matchBridgeMessage(valid, toAsi, evmHash, true)).toEqual({
        status: "delivered", destinationTx: asiDeployId,
    });
    expect(matchBridgeMessage(valid, toAsi, guid, true)).toBeUndefined();
    expect(matchBridgeMessage({ ...valid, source_chain: 84532 }, toAsi, evmHash, true)).toBeUndefined();
    fetchMock.mockImplementation(async (path: string) => response({
        success: true, data: path.includes("/relayed?") ? [valid] : [],
    }));
    await expect(getBridgeDelivery(internalToAsi, evmHash)).resolves.toEqual({
        status: "delivered", destinationTx: asiDeployId,
    });
    expect(fetchMock.mock.calls[0][0]).toContain(`source_chain=${evm.routeId}`);
});

test("uses only the public GUID route and waits for the source receipt before polling", async () => {
    await expect(getBridgeDelivery(toAsi, evmHash)).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
    const message = {
        source_chain: evm.routeId, destination_chain: asi.routeId, source_tx_hash: guid,
    };
    fetchMock.mockResolvedValueOnce(response({ success: false }, 404))
        .mockResolvedValueOnce(response({ success: true, data: { ...message, source_tx_hash: evmHash } }))
        .mockResolvedValueOnce(response({ success: true, data: { ...message, status: "pending" } }))
        .mockResolvedValueOnce(response({ success: false }, 502))
        .mockResolvedValueOnce(response({ success: true, data: { ...message, relayed: true, relay_tx_hash: asiDeployId } }));
    await expect(getBridgeDelivery(toAsi, evmHash, guid)).resolves.toBeUndefined();
    await expect(getBridgeDelivery(toAsi, evmHash, guid)).resolves.toBeUndefined();
    await expect(getBridgeDelivery(toAsi, evmHash, guid)).resolves.toEqual({ status: "processing" });
    await expect(getBridgeDelivery(toAsi, evmHash, guid)).rejects.toThrow(/unavailable/);
    await expect(getBridgeDelivery(toAsi, evmHash, guid)).resolves.toEqual({ status: "delivered", destinationTx: asiDeployId });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(Array(5).fill(`${toAsi.apiBase}/api/v2/messages/${guid}`));
});

test("finds a relay beyond 500 messages across bounded polls and checks recent relays each time", async () => {
    fetchMock.mockImplementation(async (path: string) => {
        const url = new URL(path, "https://bridge.example");
        const offset = Number(url.searchParams.get("offset"));
        const relay = {
            source_chain: evm.routeId, destination_chain: asi.routeId, source_chain_tx_id: evmHash,
            relay_tx_hash: asiDeployId,
        };
        const data = url.pathname.endsWith("/messages") ? [] : offset === 500 ? [relay]
            : Array.from({ length: 100 }, (_, index) => ({ id: offset + index }));
        return response({ success: true, data });
    });
    const scan = {};
    for (let poll = 0; poll < 4; poll++) {
        fetchMock.mockClear();
        await expect(getBridgeDelivery(internalToAsi, evmHash, undefined, scan)).resolves.toBeUndefined();
        expect(fetchMock).toHaveBeenCalledTimes(3);
        expect(fetchMock.mock.calls[0][0]).toContain("offset=0");
    }
    await expect(getBridgeDelivery(internalToAsi, evmHash, undefined, scan)).resolves.toEqual({ status: "delivered", destinationTx: asiDeployId });
});

test("fills a delivered GUID record's missing destination hash from the relay list", async () => {
    const message = { source_chain: evm.routeId, destination_chain: asi.routeId, source_tx_hash: guid, relayed: true };
    fetchMock.mockResolvedValueOnce(response({ success: true, data: message }))
        .mockResolvedValueOnce(response({ success: true, data: [{ ...message, relay_tx_hash: asiDeployId }] }));
    await expect(getBridgeDelivery(internalToAsi, evmHash, guid)).resolves.toEqual({ status: "delivered", destinationTx: asiDeployId });
});

test.each([200, 502])("uses the relay list when the GUID endpoint is stale or unavailable (%s)", async (status) => {
    const message = { source_chain: evm.routeId, destination_chain: asi.routeId, source_tx_hash: guid };
    fetchMock.mockImplementation(async (path: string) => {
        if (path.includes("/relayed?")) {
            return response({ success: true, data: [{ ...message, relay_tx_hash: asiDeployId }] });
        }
        if (path.includes(`/messages/${guid}`)) {
            return response({ success: status === 200, data: { ...message, status: "pending" } }, status);
        }
        return response({ success: true, data: [] });
    });
    await expect(getBridgeDelivery(internalToAsi, evmHash, guid)).resolves.toEqual({
        status: "delivered", destinationTx: asiDeployId,
    });
});

test("only the built-in Native18 Rust testnet passes the bridge network guard", () => {
    const network = {
        id: "testnet", name: "Testnet", isDefault: true, nodeApiProfile: "rust" as const,
        nativeTokenDecimals: 18, validatorUrl: "https://validator.example", observerUrl: "https://observer.example", indexerUrl: "",
    };
    expect(asiNetworkMatches(asi, network)).toBe(true);
    expect(asiNetworkMatches(asi, { ...network, id: "DevNet" })).toBe(false);
    expect(asiNetworkMatches({ ...asi, networkId: "DevNet" }, { ...network, id: "DevNet" })).toBe(false);
    expect(asiNetworkMatches(asi, { ...network, nativeTokenDecimals: 8 })).toBe(false);
    expect(asiNetworkMatches(asi, { ...network, isDefault: false })).toBe(false);
});

const asiNodes = { validatorUrl: "https://validator.example", observerUrl: "https://observer.example" };

function serveAsiNodes(validatorPrice: string, observerPrice = validatorPrice,
    validatorShard = "root", observerShard = validatorShard, maxPhloLimit: number | string = 20_000_000) {
    fetchMock.mockImplementation(async (path: string) => {
        const validator = path.startsWith(asiNodes.validatorUrl);
        return response({
            networkId: "ASItestnet", shardId: validator ? validatorShard : observerShard, nativeTokenDecimals: 18,
            minPhloPrice: validator ? validatorPrice : observerPrice, maxPhloLimit,
            isValidator: validator, isReadOnly: !validator,
        });
    });
}

test("takes the fee from the correct network and builds a Native18 lock with a numeric minimum", async () => {
    serveAsiNodes("100000000000");
    await expect(getAsiDeployTerms(asiNodes, asi, limiter)).resolves.toEqual({
        shardId: "root", price: 100_000_000_000n, limit: 20_000_000, fee: 2_000_000_000_000_000_000n,
    });
    serveAsiNodes("1");
    await expect(getAsiDeployTerms(asiNodes, {
        ...asi, label: "ASI Internal Dev", networkId: "internal-dev", minPhloPrice: 1n,
    }, limiter)).resolves.toEqual({ shardId: "root", price: 1n, limit: 20_000_000, fee: 20_000_000n });
    const term = buildAsiBridgeLock(asi, 1n, evm.token, evm.routeId);
    expect(term).toContain('@(_, Bridge) <- bridgeCh');
    expect(term).toContain('@Bridge!("lockWithMinimum"');
    expect(term).toContain('(*deployId).toString().hexToBytes(), 1n');
    expect(() => buildAsiBridgeLock(asi, 1n, "invalid", evm.routeId)).toThrow();
});

test("a canary lock binds the deployer and preserves the exact minimum amount", async () => {
    serveAsiNodes("100000000000");
    const network = { ...asiNodes, rustCanary: true };
    await expect(getAsiDeployTerms(network, asi, limiter)).resolves.toMatchObject({
        limit: 765_000, fee: 76_500_000_000_000_000n,
    });
    serveAsiNodes("100000000000", undefined, "root", "root", 600_000);
    await expect(getAsiDeployTerms(network, asi, limiter)).resolves.toMatchObject({ limit: 600_000 });
    const term = buildAsiBridgeLock(asi, 9007199254740993n, evm.token, evm.routeId, true);
    expect(term).toContain('bridge!("lockWithMinimum", (fromAddr, 9007199254740993n');
    expect(term).toContain('(*deployId).toString().hexToBytes(), 9007199254740993n), *deployerId, *ret)');
    expect(term).not.toContain("deployerAuthKey");
    expect(term).not.toContain("rho:vault:system");
    expect(() => buildAsiBridgeLock(asi, 1n, "invalid", evm.routeId, true)).toThrow();
});

test("discovers a named shard from both nodes and enforces an optional route pin", async () => {
    const route = { ...asi, shardId: undefined };
    serveAsiNodes("100000000000", "100000000000", "named");
    await expect(getAsiDeployTerms(asiNodes, route, limiter)).resolves.toMatchObject({ shardId: "named" });
    await expect(getAsiDeployTerms(asiNodes, asi, limiter)).rejects.toThrow(/bridge deployment/);
    serveAsiNodes("100000000000", "100000000000", "named", "other");
    await expect(getAsiDeployTerms(asiNodes, route, limiter)).rejects.toThrow(/different shards/);
});

test("checks the wallet's configured shard alongside the bridge shard", async () => {
    const network = { ...asiNodes, shardId: "named" };
    await expect(getAsiDeployTerms(network, asi, limiter)).rejects.toThrow(/configured for different shards/);
    expect(fetchMock).not.toHaveBeenCalled();
    const route = { ...asi, shardId: undefined };
    serveAsiNodes("100000000000");
    await expect(getAsiDeployTerms(network, route, limiter)).rejects.toThrow(/bridge deployment/);
});

test("bounds a large validator limit before converting it to a number", async () => {
    serveAsiNodes("100000000000", undefined, "root", "root", "9007199254740993");
    await expect(getAsiDeployTerms(asiNodes, asi, limiter)).resolves.toMatchObject({ limit: 5_000_000_000 });
});

test("rejects a validator or observer from the other deployment despite identical network IDs", async () => {
    serveAsiNodes("1", "100000000000");
    await expect(getAsiDeployTerms(asiNodes, asi, limiter)).rejects.toThrow(/validator.*ASI Testnet/);
    await expect(getAsiDeployTerms(asiNodes, {
        ...asi, label: "ASI Internal Dev", networkId: "internal-dev", minPhloPrice: 1n,
    }, limiter)).rejects.toThrow(/observer.*ASI Internal Dev/);
});

test("distinguishes a refused ASI deploy from an ambiguous outcome and does not retry", async () => {
    const signed = { signature: asiDeployId } as SignedResult;
    fetchMock.mockResolvedValueOnce(response({ error: "deploy_queue_full" }, 503));
    await expect(submitAsiBridgeLock("https://validator.example", signed, asiDeployId, limiter)).resolves.toMatchObject({
        status: "source-failed",
    });
    fetchMock.mockRejectedValueOnce(new Error("client deadline"));
    await expect(submitAsiBridgeLock("https://validator.example", signed, asiDeployId, limiter)).resolves.toMatchObject({
        status: "unknown",
    });
    fetchMock.mockResolvedValueOnce(response("wrong deploy id"));
    await expect(submitAsiBridgeLock("https://validator.example", signed, asiDeployId, limiter)).resolves.toMatchObject({
        status: "unknown",
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
});

test("requires finality and a successful ASI contract result before confirming a lock", async () => {
    fetchMock.mockImplementation(async (url: string) => {
        if (url.includes("deploy-finalization-status")) return response({ state: "Pending" });
        return response({ blockHash: "abc", finalizationState: "Pending" });
    });
    await expect(getAsiLockStatus(read, "https://observer.example", asiDeployId)).resolves.toBeUndefined();

    const ok = { expr: [{ ExprMap: { data: {
        status: { ExprString: { data: "ok" } },
        guid: { ExprBytes: { data: guid.slice(2) } },
    } } }] };
    fetchMock.mockImplementation(async (url: string) => {
        if (url.includes("deploy-finalization-status")) {
            return response({ state: "Finalized", latest_block_hash: "abc" });
        }
        if (url.includes("data-at-name-by-block-hash")) return response(ok);
        return response({ blockHash: "abc", finalizationState: "Finalized", errored: false });
    });
    await expect(getAsiLockStatus(read, "https://observer.example", asiDeployId)).resolves.toEqual({
        status: "source-confirmed", bridgeGuid: guid,
    });
    expect(asiLockResult({ exprs: [] })).toBeUndefined();
});

test("reports an unverified ASI outcome only after the observer finalized beyond the deploy window", async () => {
    let height = 400;
    fetchMock.mockImplementation(async (url: string) => {
        if (url.endsWith("/api/status")) return response({ lastFinalizedBlockNumber: height });
        if (url.includes("deploy-finalization-status")) return response({ state: "Pending" });
        return response({}, 404);
    });
    await expect(getAsiLockStatus(read, "https://observer.example", asiDeployId, 400)).resolves.toBeUndefined();
    height += 1;
    await expect(getAsiLockStatus(read, "https://observer.example", asiDeployId, 400)).resolves.toMatchObject({
        status: "source-unverified",
    });
});

test("selects independent bridge deployments based on the wallet network", () => {
    const previous = process.env;
    const publicNetworkConfig = {
        ValidatorURL: asiNodes.validatorUrl,
        ReadOnlyURL: asiNodes.observerUrl,
        IndexerURL: "https://indexer.example",
        nodeApiProfile: "rust",
        nativeTokenDecimals: 18,
        shardId: "wallet-shard",
        BridgeBackendURL: "https://public.example/bridge-api",
    };
    const networks = {
        testnet: publicNetworkConfig,
        "internal-dev": {
            ...publicNetworkConfig,
            ValidatorURL: "https://internal-validator.example",
            BridgeBackendURL: "/internal-bridge-api",
        },
    };

    process.env = {
        ...previous,
        NETWORKS: JSON.stringify(networks),
        REACT_APP_BRIDGE_API_BASE: "https://legacy-public.example/bridge-api",
        REACT_APP_ASI_CHAIN_ID: "0",
        REACT_APP_BRIDGE_ASI_SHARD_ID: " ",
        REACT_APP_ASI_BRIDGE_URI: asi.bridgeUri,
        REACT_APP_SEPOLIA_BRIDGE_ADDRESS: evm.bridge,
        REACT_APP_SEPOLIA_TOKEN_ADDRESS: evm.token,
        REACT_APP_BASE_SEPOLIA_BRIDGE_ADDRESS: evm.bridge,
        REACT_APP_BASE_SEPOLIA_TOKEN_ADDRESS: evm.token,
        REACT_APP_INTERNAL_DEV_BRIDGE_API_BASE: "https://legacy-internal.example/bridge-api",
        REACT_APP_INTERNAL_DEV_ASI_CHAIN_ID: "0",
        REACT_APP_INTERNAL_DEV_BRIDGE_ASI_SHARD_ID: "internal-shard",
        REACT_APP_INTERNAL_DEV_ASI_BRIDGE_URI: "rho:id:internalfixture",
        REACT_APP_INTERNAL_DEV_BASE_SEPOLIA_BRIDGE_ADDRESS: evm.token,
        REACT_APP_INTERNAL_DEV_BASE_SEPOLIA_TOKEN_ADDRESS: evm.bridge,
    };
    try {
        jest.isolateModules(() => {
            const {
                bridgeDeploymentForNetwork,
                bridgeRouteById,
                configuredBridgeNetworkIds,
                asiNetworkMatches: matches,
            } = require("./routes");
            const { NETWORKS_CONFIG } = require("constants/networks");
            const network = {
                id: "testnet", isDefault: true, nativeTokenDecimals: 18, nodeApiProfile: "rust",
                ...asiNodes,
            };
            const deployment = bridgeDeploymentForNetwork(network);
            expect(deployment.routes.map((route: BridgeRoute) => route.id)).toEqual([
                "asi:sepolia", "sepolia:asi", "asi:baseSepolia", "baseSepolia:asi",
            ]);
            const internalNetwork = { ...network, id: "internal-dev" };
            const internal = bridgeDeploymentForNetwork(internalNetwork);

            expect(configuredBridgeNetworkIds).toEqual(["testnet", "internal-dev"]);
            expect(internal.routes.map((route: BridgeRoute) => route.id)).toEqual([
                "asi:baseSepolia", "baseSepolia:asi",
            ]);
            const route = bridgeRouteById("internal-dev", "asi:baseSepolia");
            expect(route.apiBase).toBe(networks["internal-dev"].BridgeBackendURL);
            expect(NETWORKS_CONFIG["internal-dev"].BridgeBackendURL).toBeUndefined();
            expect(route.destination.bridge).toBe(evm.token);
            expect(route.source).toMatchObject({ bridgeUri: "rho:id:internalfixture", minPhloPrice: 1n, shardId: "internal-shard" });
            expect(matches(route.source, internalNetwork)).toBe(true);
            expect(matches(route.source, network)).toBe(false);
            expect(bridgeDeploymentForNetwork({ ...network, isDefault: false })).toBeUndefined();
            expect(bridgeDeploymentForNetwork({ ...network, id: "DevNet" })).toBeUndefined();
            expect(
                bridgeRouteById("public-testnet", "asi:baseSepolia").apiBase,
            ).toBe(publicNetworkConfig.BridgeBackendURL);
            expect(bridgeRouteById("public-testnet", "asi:baseSepolia").source.shardId).toBe("wallet-shard");
        });

        process.env.NETWORKS = JSON.stringify({
            ...networks,
            "internal-dev": {
                ...networks["internal-dev"],
                BridgeBackendURL: undefined,
            },
        });

        jest.isolateModules(() => {
            const { bridgeDeployments, configuredBridgeNetworkIds } = require("./routes");

            expect(configuredBridgeNetworkIds).toEqual(["testnet"]);
            expect(bridgeDeployments["internal-dev"].routes).toEqual([]);
            expect(bridgeDeployments["public-testnet"].routes).toHaveLength(4);
        });
    } finally {
        process.env = previous;
    }
});

test.each([
    "https://bridge.example/api?mode=test",
    "https://bridge.example/api?",
    "https://bridge.example/api#section",
    "https://bridge.example/api#",
    "https://user:password@bridge.example/api",
    "//bridge.example/api",
])("reports an invalid bridge base in NETWORKS", (BridgeBackendURL) => {
    const { networks, issues } = parseNetworksEnv(JSON.stringify({
        testnet: {
            ValidatorURL: asiNodes.validatorUrl,
            ReadOnlyURL: asiNodes.observerUrl,
            IndexerURL: "https://indexer.example",
            nodeApiProfile: "rust",
            nativeTokenDecimals: 18,
            BridgeBackendURL,
        },
    }));

    expect(networks[0].bridgeBackendUrl).toBeUndefined();
    expect(issues).toEqual([{
        level: "warning",
        networkId: "testnet",
        message: expect.stringContaining("BridgeBackendURL was ignored"),
    }]);
});

test("does not reuse a public API configuration or delivery lookup for Internal Dev", async () => {
    const internal: BridgeRoute = { ...toAsi, environment: "internal-dev", apiBase: "/internal-bridge-api" };
    fetchMock.mockResolvedValueOnce(response({
        success: true,
        data: {
            sharedDecimals: "18",
            chains: [
                { key: "asi", kind: "asi", routeId: "0", localDecimals: "18", bridgeUri: asi.bridgeUri },
                { key: "sepolia", kind: "evm", routeId: evm.routeId, localDecimals: 18, bridgeAddress: evm.bridge, tokenAddress: evm.token },
            ],
            routes: [{ source: "sepolia", destination: "asi" }],
        },
    }));
    const publicConfig = await loadBridgeConfig(toAsi.apiBase);
    expect(getApiRoute(toAsi, publicConfig)).toEqual({ source: "sepolia", destination: "asi" });
    expect(() => getApiRoute(internal, publicConfig)).toThrow(/deployment/);
    fetchMock.mockResolvedValueOnce(response({ success: false }, 404))
        .mockResolvedValue(response({ success: true, data: [] }));
    await expect(getBridgeDelivery(internal, evmHash, guid)).resolves.toBeUndefined();
    expect(fetchMock.mock.calls[1][0]).toBe(`/internal-bridge-api/api/v2/messages/${guid}`);
});

test("POST 429 is ambiguous and pauses validator reads without retrying the submission", async () => {
    const shared = new ReadRateLimiter();
    const signed = { signature: asiDeployId } as SignedResult;
    fetchMock.mockResolvedValueOnce({ ...response({}, 429), headers: { "Retry-After": "60" } });
    await expect(submitAsiBridgeLock(asiNodes.validatorUrl, signed, asiDeployId, shared))
        .resolves.toMatchObject({ status: "unknown", rateLimit: {
            fromResponse: true, retryAtMs: expect.any(Number), resumeAtMs: expect.any(Number),
        } });
    serveAsiNodes("100000000000");
    await expect(getAsiDeployTerms(asiNodes, asi, shared)).rejects.toMatchObject({ fromResponse: false });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
        asiNodes.validatorUrl + "/api/deploy", asiNodes.observerUrl + "/api/status",
    ]);
});

test.each([
    ["other block", "other", false, "ok", undefined],
    ["execution error", "abc", true, "ok", "source-failed"],
    ["contract error", "abc", false, "error", "source-failed"],
    ["missing result", "abc", false, "unknown", "source-unverified"],
    ["success without GUID", "abc", false, "ok", "source-confirmed"],
] as const)("checks the observer receipt after SDK finalization: %s", async (_, blockHash, errored, status, expected) => {
    fetchMock.mockImplementation(async (url: string) => {
        if (url.includes("deploy-finalization-status")) return response({ state: "Finalized", latest_block_hash: blockHash });
        if (url.includes("data-at-name")) return response({ expr: [{ ExprMap: { data: {
            status: { ExprString: { data: status } },
        } } }] });
        return response({ blockHash, finalizationState: "Finalized", errored });
    });
    const receipt = await getAsiLockStatus(read, asiNodes.observerUrl, asiDeployId, undefined, "abc");
    expect(receipt?.status).toBe(expected);
    expect(fetchMock).toHaveBeenCalledTimes(errored || blockHash !== "abc" ? 2 : 3);
});

test.each([
    ["unexecuted", { status: "ordered" }, undefined],
    ["another block", { blockHash: "other" }, undefined],
    ["another deploy", { deployId: "other" }, undefined],
    ["unknown result", { receipt: {} }, undefined],
    ["execution failure", { receipt: { outcome: "UserFailure" } }, "source-failed"],
    ["executed", {}, "source-confirmed"],
] as const)("checks execution when recovering a canary lock without an SDK verdict: %s", async (_, changes, expected) => {
    fetchMock.mockImplementation(async (url: string) => {
        if (url.endsWith("/receipt")) return response({
            status: "executed", deployId: asiDeployId, blockHash: "abc", receipt: { outcome: "Completed" }, ...changes,
        });
        if (url.includes("deploy-finalization-status")) return response({ state: "Finalized", latest_block_hash: "abc" });
        if (url.includes("data-at-name")) return response({ expr: [{ ExprMap: { data: {
            status: { ExprString: { data: "ok" } },
        } } }] });
        return response({ blockHash: "abc", finalizationState: "Finalized" });
    });
    const record = jest.fn(async (outcome) => outcome);
    const result = await getAsiLockStatus({ ...read, rustCanary: true, record }, asiNodes.observerUrl, asiDeployId);
    expect(result?.status).toBe(expected);
    expect(record).toHaveBeenCalledTimes(expected ? 1 : 0);
    expect(fetchMock.mock.calls.some(([url]) => url.includes("data-at-name"))).toBe(expected === "source-confirmed");
});

test.each(["Finalized", "Failed", "Expired"])("conflicting observer blocks cannot commit %s", async (finalizationState) => {
    fetchMock.mockImplementation(async (url: string) => url.includes("/deploy/")
        ? response({ finalizationState, blockHash: "A" }) : response({ state: "Finalized", latest_block_hash: "B" }));
    const record = jest.fn(async (outcome) => outcome);
    await expect(getAsiLockStatus({ ...read, record }, asiNodes.observerUrl, asiDeployId)).resolves.toBeUndefined();
    expect(record).not.toHaveBeenCalled();
});

test.each(["Rejected", "Expired"])("first validator %s settles despite a slow observer", async (state) => {
    let finish!: () => void;
    const slow = new Promise((resolve) => {
        finish = () => resolve(response({ blockHash: "block", finalizationState: "Finalized" }));
    });
    fetchMock.mockImplementation((url: string) => url.startsWith(asiNodes.validatorUrl)
        ? Promise.resolve(response({ state })) : slow);
    const record = jest.fn(async (outcome) => outcome);
    try {
        await expect(getAsiLockStatus({ ...read, record }, asiNodes.observerUrl, asiDeployId,
            undefined, undefined, asiNodes.validatorUrl)).resolves.toMatchObject({ status: "source-failed" });
    } finally {
        finish();
    }
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith({ status: state });
    expect(fetchMock).toHaveBeenCalledTimes(3);
});

test("fallback preserves the actual 429 and local pause, keeping the other host available", async () => {
    jest.useFakeTimers();
    try {
        const limits = new Map();
        const fallback = { limiter: new ReadRateLimiter(), schedule: {}, limits };
        const check = () => getAsiLockStatus(fallback,
            asiNodes.observerUrl, asiDeployId, undefined, undefined, asiNodes.validatorUrl);
        fetchMock.mockImplementation(async (url: string) => url.startsWith(asiNodes.observerUrl)
            ? { ...response({}, 429), headers: { "retry-after": "60" } } : response({ state: "Pending" }));
        await expect(check()).rejects.toMatchObject({ fromResponse: true });
        const pause = limits.get(asiNodes.observerUrl);
        expect(pause.retryAtMs).toBe(Date.now() + 60_000);
        jest.advanceTimersByTime(30_000);
        await expect(check()).rejects.toMatchObject({ fromResponse: false, resumeAtMs: pause.resumeAtMs });
        expect(fetchMock).toHaveBeenCalledTimes(4);
        fetchMock.mockResolvedValue(response({ state: "Pending" }));
        jest.advanceTimersByTime(31_000);
        await expect(check()).resolves.toBeUndefined();
        expect(fetchMock).toHaveBeenCalledTimes(7);
    } finally {
        jest.useRealTimers();
    }
});

test("R4 fallback should not persist Failed when the lifecycle reports Finalized in the same block", async () => {
    fetchMock.mockImplementation(async (url: string) => url.includes("/deploy/")
        ? response({ finalizationState: "Failed", blockHash: "A" })
        : response({ state: "Finalized", latest_block_hash: "A" }));
    const record = jest.fn(async (outcome) => outcome);
    const result = await getAsiLockStatus({ ...read, record }, asiNodes.observerUrl, asiDeployId);
    expect({ result, recorded: record.mock.calls }).toEqual({ result: undefined, recorded: [] });
});

test("R4 fallback should not pin a block when the lifecycle still says Pending", async () => {
    fetchMock.mockImplementation(async (url: string) => url.includes("/deploy/")
        ? response({ finalizationState: "Finalized", blockHash: "A" })
        : response({ state: "Pending", latest_block_hash: "A" }));
    const record = jest.fn(async (outcome) => outcome);
    await getAsiLockStatus({ ...read, record }, asiNodes.observerUrl, asiDeployId);
    expect(record).not.toHaveBeenCalled();
});
