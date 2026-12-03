import { isAddress, zeroAddress } from "viem";
import { baseSepolia, sepolia } from "viem/chains";
import { NETWORKS_CONFIG } from "constants/networks";
import type { Network } from "types/wallet";

const DECIMALS = 18;

export type BridgeEnvironment = "public-testnet" | "internal-dev";

const asiDeployments = {
    "public-testnet": { networkId: "testnet", label: "ASI Testnet", minPhloPrice: 100_000_000_000n },
    "internal-dev": { networkId: "internal-dev", label: "ASI Internal Dev", minPhloPrice: 1n },
} as const;

export const bridgeNetworkIds: readonly string[] = Object.values(asiDeployments).map(({ networkId }) => networkId);

interface BaseBridgeChain {
    key: string;
    label: string;
    routeId: number;
    decimals: number;
    txUrl?: (id: string) => string;
}

export interface AsiBridgeChain extends BaseBridgeChain {
    kind: "asi";
    networkId: string;
    bridgeUri: string;
    shardId: string;
    minPhloPrice: bigint;
}

export interface EvmBridgeChain extends BaseBridgeChain {
    kind: "evm";
    chainId: typeof sepolia.id | typeof baseSepolia.id;
    token: `0x${string}`;
    bridge: `0x${string}`;
}

export type BridgeChain = AsiBridgeChain | EvmBridgeChain;
export interface BridgeRoute {
    id: string;
    environment: BridgeEnvironment;
    apiBase: string;
    source: BridgeChain;
    destination: BridgeChain;
}

interface BridgeDeployment {
    environment: BridgeEnvironment;
    apiBase?: string;
    routes: BridgeRoute[];
}

export const bridgeWritesEnabled = process.env.REACT_APP_BRIDGE_ENABLED === "true";

function readRouteId(value: string | undefined): number | undefined {
    if (!value || !/^(0|[1-9]\d*)$/.test(value.trim())) return undefined;
    const id = Number(value);
    return Number.isSafeInteger(id) ? id : undefined;
}

export function isBridgeEvmAddress(value: string): value is `0x${string}` {
    return isAddress(value) && value.toLowerCase() !== zeroAddress;
}

function readHttpUrl(value?: string): string | undefined {
    const input = value?.trim();
    if (!input) return;
    try {
        const url = new URL(input);
        if ((url.protocol === "https:" || url.protocol === "http:") &&
            !url.username && !url.password && !url.search && !url.hash) {
            return url.href.replace(/\/$/, "");
        }
    } catch {
        return;
    }
}

function readApiBase(value?: string): string | undefined {
    const input = value?.trim();
    if (input && /^\/(?!\/)[a-zA-Z0-9_/-]+$/.test(input)) return input.replace(/\/$/, "");
    return readHttpUrl(input);
}

function evmChain(
    key: string,
    chain: typeof sepolia | typeof baseSepolia,
    bridge?: string,
    token?: string,
    routeId = chain.id,
): EvmBridgeChain | undefined {
    bridge = bridge?.trim();
    token = token?.trim();
    if (!bridge || !token || !isBridgeEvmAddress(bridge) || !isBridgeEvmAddress(token)) return;
    return {
        kind: "evm", key, label: chain.name, routeId, chainId: chain.id, decimals: DECIMALS,
        bridge, token,
        txUrl: (id) => `${chain.blockExplorers.default.url}/tx/${encodeURIComponent(id)}`,
    };
}

interface DeploymentSettings {
    apiBase?: string;
    asiRouteId?: string;
    asiBridgeUri?: string;
    asiShardId?: string;
    asiExplorerUrl?: string;
    sepoliaBridge?: string;
    sepoliaToken?: string;
    baseSepoliaBridge?: string;
    baseSepoliaToken?: string;
}

function createBridgeDeployment(environment: BridgeEnvironment, settings: DeploymentSettings): BridgeDeployment {
    const apiBase = readApiBase(settings.apiBase);
    const asiRouteId = readRouteId(settings.asiRouteId);
    const bridgeUri = settings.asiBridgeUri?.trim();
    if (!apiBase || asiRouteId === undefined || !bridgeUri || !/^rho:id:[a-z0-9]+$/i.test(bridgeUri)) {
        return { environment, apiBase, routes: [] };
    }

    const explorer = readHttpUrl(settings.asiExplorerUrl);
    const asi: AsiBridgeChain = {
        kind: "asi", key: "asi", ...asiDeployments[environment], routeId: asiRouteId,
        decimals: DECIMALS, bridgeUri,
        shardId: settings.asiShardId?.trim() || "root",
        txUrl: explorer ? (id) => `${explorer}/transaction/${encodeURIComponent(id)}` : undefined,
    };
    const evmChains = [
        evmChain("sepolia", sepolia, settings.sepoliaBridge, settings.sepoliaToken),
        evmChain("baseSepolia", baseSepolia, settings.baseSepoliaBridge, settings.baseSepoliaToken),
    ];
    const routes = evmChains
        .filter((chain): chain is EvmBridgeChain => !!chain && chain.routeId !== asiRouteId)
        .flatMap((evm) => [
            { id: `${asi.key}:${evm.key}`, environment, apiBase, source: asi, destination: evm },
            { id: `${evm.key}:${asi.key}`, environment, apiBase, source: evm, destination: asi },
        ]);
    return { environment, apiBase, routes };
}

export const bridgeDeployments = {
    "public-testnet": createBridgeDeployment("public-testnet", {
        apiBase:
            NETWORKS_CONFIG[asiDeployments["public-testnet"].networkId]
                ?.BridgeBackendURL,
        asiRouteId: process.env.REACT_APP_ASI_CHAIN_ID,
        asiBridgeUri: process.env.REACT_APP_ASI_BRIDGE_URI,
        asiShardId: process.env.REACT_APP_BRIDGE_ASI_SHARD_ID,
        asiExplorerUrl: process.env.REACT_APP_BRIDGE_ASI_EXPLORER_URL,
        sepoliaBridge: process.env.REACT_APP_SEPOLIA_BRIDGE_ADDRESS,
        sepoliaToken: process.env.REACT_APP_SEPOLIA_TOKEN_ADDRESS,
        baseSepoliaBridge: process.env.REACT_APP_BASE_SEPOLIA_BRIDGE_ADDRESS,
        baseSepoliaToken: process.env.REACT_APP_BASE_SEPOLIA_TOKEN_ADDRESS,
    }),
    "internal-dev": createBridgeDeployment("internal-dev", {
        apiBase:
            NETWORKS_CONFIG[asiDeployments["internal-dev"].networkId]
                ?.BridgeBackendURL,
        asiRouteId: process.env.REACT_APP_INTERNAL_DEV_ASI_CHAIN_ID,
        asiBridgeUri: process.env.REACT_APP_INTERNAL_DEV_ASI_BRIDGE_URI,
        asiShardId: process.env.REACT_APP_INTERNAL_DEV_BRIDGE_ASI_SHARD_ID,
        asiExplorerUrl: process.env.REACT_APP_INTERNAL_DEV_BRIDGE_ASI_EXPLORER_URL,
        sepoliaBridge: process.env.REACT_APP_INTERNAL_DEV_SEPOLIA_BRIDGE_ADDRESS,
        sepoliaToken: process.env.REACT_APP_INTERNAL_DEV_SEPOLIA_TOKEN_ADDRESS,
        baseSepoliaBridge: process.env.REACT_APP_INTERNAL_DEV_BASE_SEPOLIA_BRIDGE_ADDRESS,
        baseSepoliaToken: process.env.REACT_APP_INTERNAL_DEV_BASE_SEPOLIA_TOKEN_ADDRESS,
    }),
};

export const configuredBridgeNetworkIds = Object.values(bridgeDeployments)
    .filter(({ apiBase }) => !!apiBase)
    .map(({ environment }) => asiDeployments[environment].networkId);

export function bridgeDeploymentForNetwork(network: Network): BridgeDeployment | undefined {
    if (!network.isDefault) return;
    if (network.id === asiDeployments["public-testnet"].networkId) return bridgeDeployments["public-testnet"];
    if (network.id === asiDeployments["internal-dev"].networkId) return bridgeDeployments["internal-dev"];
}

export const bridgeRouteById = (environment: BridgeEnvironment, id: string) =>
    bridgeDeployments[environment].routes.find((route) => route.id === id);
export const routePair = (route: BridgeRoute) => `${route.source.routeId}:${route.destination.routeId}`;

export function asiNetworkMatches(chain: AsiBridgeChain, network: Network): boolean {
    return bridgeNetworkIds.includes(chain.networkId) && network.id === chain.networkId && network.isDefault &&
        network.nativeTokenDecimals === chain.decimals && network.nodeApiProfile === "rust" &&
        !!network.validatorUrl && !!network.observerUrl;
}

export function routeBinding(route: BridgeRoute): string {
    return [route.source, route.destination].map((chain) => chain.kind === "asi"
        ? `${chain.routeId}:${chain.decimals}:${chain.networkId}:${chain.shardId}:${chain.bridgeUri}`
        : `${chain.routeId}:${chain.decimals}:${chain.chainId}:${chain.bridge.toLowerCase()}:${chain.token.toLowerCase()}`
    ).join("→");
}
