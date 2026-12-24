type RoutesModule = typeof import("./routes");

const BRIDGE_ADDRESS = `0x${"1".repeat(40)}`;
const TOKEN_ADDRESS = `0x${"2".repeat(40)}`;

const testnetNetworks = JSON.stringify({
    testnet: {
        name: "ASI Testnet",
        ValidatorURL: "https://validator.example/HTTP_API",
        ReadOnlyURL: "https://observer.example/HTTP_API",
        IndexerURL: "https://indexer.example/v1/graphql",
        nodeApiProfile: "rust",
        nativeTokenDecimals: 18,
        BridgeBackendURL: "https://bridge.example",
    },
});

function loadRoutesModule(env: Record<string, string>): RoutesModule {
    const previous = process.env;
    const next = { ...previous };
    for (const key of Object.keys(next)) {
        if (key === "NETWORKS" || key.startsWith("REACT_APP_")) delete next[key];
    }
    process.env = { ...next, ...env };
    jest.resetModules();
    try {
        let routes: RoutesModule | undefined;
        jest.isolateModules(() => {
            routes = require("./routes");
        });
        return routes as RoutesModule;
    } finally {
        process.env = previous;
        jest.resetModules();
    }
}

test("starts with a valid wallet network and no bridge configuration", () => {
    const { testnet } = JSON.parse(testnetNetworks);
    delete testnet.BridgeBackendURL;
    const { bridgeConfigured, bridgeDeployments } = loadRoutesModule({
        NETWORKS: JSON.stringify({ testnet }),
    });

    expect(bridgeConfigured).toBe(false);
    expect(bridgeDeployments["public-testnet"].routes).toEqual([]);
    expect(bridgeDeployments["internal-dev"].routes).toEqual([]);
});

test("keeps bridge disabled when the deployment is incomplete", () => {
    const { bridgeConfigured } = loadRoutesModule({
        NETWORKS: testnetNetworks,
        REACT_APP_SEPOLIA_BRIDGE_ADDRESS: BRIDGE_ADDRESS,
        REACT_APP_SEPOLIA_TOKEN_ADDRESS: TOKEN_ADDRESS,
    });

    expect(bridgeConfigured).toBe(false);
});

test.each([{ nativeTokenDecimals: 8 }, { nodeApiProfile: "scala" }])(
    "hides Bridge when the only deployment has an incompatible network %j",
    (override) => {
        const { testnet } = JSON.parse(testnetNetworks);
        const { bridgeConfigured, configuredBridgeNetworkIds } = loadRoutesModule({
            NETWORKS: JSON.stringify({ testnet: { ...testnet, ...override } }),
            REACT_APP_ASI_CHAIN_ID: "1",
            REACT_APP_ASI_BRIDGE_URI: "rho:id:bridge",
            REACT_APP_SEPOLIA_BRIDGE_ADDRESS: BRIDGE_ADDRESS,
            REACT_APP_SEPOLIA_TOKEN_ADDRESS: TOKEN_ADDRESS,
        });

        expect(bridgeConfigured).toBe(false);
        expect(configuredBridgeNetworkIds).toEqual([]);
    },
);

test("enables bridge when a deployment has routes", () => {
    const { bridgeConfigured, bridgeDeployments } = loadRoutesModule({
        NETWORKS: testnetNetworks,
        REACT_APP_ASI_CHAIN_ID: "1",
        REACT_APP_ASI_BRIDGE_URI: "rho:id:bridge",
        REACT_APP_SEPOLIA_BRIDGE_ADDRESS: BRIDGE_ADDRESS,
        REACT_APP_SEPOLIA_TOKEN_ADDRESS: TOKEN_ADDRESS,
    });

    expect(bridgeConfigured).toBe(true);
    expect(bridgeDeployments["public-testnet"].routes.map(({ id }) => id)).toEqual([
        "asi:sepolia",
        "sepolia:asi",
    ]);
});

test("ignores REACT_APP_BRIDGE_ENABLED when deciding whether Bridge exists", () => {
    const { bridgeConfigured } = loadRoutesModule({
        NETWORKS: testnetNetworks,
        REACT_APP_ASI_CHAIN_ID: "1",
        REACT_APP_ASI_BRIDGE_URI: "rho:id:bridge",
        REACT_APP_SEPOLIA_BRIDGE_ADDRESS: BRIDGE_ADDRESS,
        REACT_APP_SEPOLIA_TOKEN_ADDRESS: TOKEN_ADDRESS,
        REACT_APP_BRIDGE_ENABLED: "false",
    });

    expect(bridgeConfigured).toBe(true);
});

test.each([{ nativeTokenDecimals: 8 }, { nodeApiProfile: "scala" }])(
    "keeps only the usable network in a mixed deployment with %j",
    (override) => {
        const { testnet } = JSON.parse(testnetNetworks);
        const internal = { ...testnet, name: "Internal", ValidatorURL: "https://internal.invalid" };
        const { bridgeConfigured, configuredBridgeNetworkIds } = loadRoutesModule({
            NETWORKS: JSON.stringify({ testnet: { ...testnet, ...override }, "internal-dev": internal }),
            REACT_APP_ASI_CHAIN_ID: "1",
            REACT_APP_ASI_BRIDGE_URI: "rho:id:bridge",
            REACT_APP_SEPOLIA_BRIDGE_ADDRESS: BRIDGE_ADDRESS,
            REACT_APP_SEPOLIA_TOKEN_ADDRESS: TOKEN_ADDRESS,
            REACT_APP_INTERNAL_DEV_ASI_CHAIN_ID: "1",
            REACT_APP_INTERNAL_DEV_ASI_BRIDGE_URI: "rho:id:internal",
            REACT_APP_INTERNAL_DEV_SEPOLIA_BRIDGE_ADDRESS: BRIDGE_ADDRESS,
            REACT_APP_INTERNAL_DEV_SEPOLIA_TOKEN_ADDRESS: TOKEN_ADDRESS,
        });

        expect(bridgeConfigured).toBe(true);
        expect(configuredBridgeNetworkIds).toEqual(["internal-dev"]);
    },
);
