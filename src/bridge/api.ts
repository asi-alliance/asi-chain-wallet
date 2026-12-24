import { exactBridgeAmounts, readBridgeAmount, SHARED_BRIDGE_DECIMALS } from "./amounts";
import { BridgeRoute, routePair } from "./routes";

export function object(value: unknown): Record<string, unknown> | undefined {
    return value && typeof value === "object" && !Array.isArray(value)
        ? value as Record<string, unknown> : undefined;
}

export async function bridgeFetch(
    url: string, options?: RequestInit, timeout = 15_000,
    request: (url: string, init: RequestInit) => Promise<Response> = fetch,
) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
        // Consume the body within the same deadline as the headers.
        const response = await request(url, { cache: "no-store", ...options, signal: controller.signal });
        const body = await response.text();
        return {
            ok: response.ok,
            status: response.status,
            text: body,
            json: (): unknown => JSON.parse(body),
        };
    } finally {
        clearTimeout(timer);
    }
}

async function getData(apiBase: string, path: string, query?: URLSearchParams, allowMissing = false): Promise<unknown> {
    const response = await bridgeFetch(`${apiBase}/api/v2/${path}${query ? `?${query}` : ""}`);
    if (allowMissing && response.status === 404) return undefined;
    const payload = object(response.json());
    if (!response.ok || payload?.success !== true) {
        throw new Error("Bridge API is unavailable.");
    }
    return payload.data;
}

export interface BridgeApiChain {
    key: string;
    decimals: bigint;
    kind: unknown;
    bridgeAddress: unknown;
    tokenAddress: unknown;
    bridgeUri: unknown;
}

interface BridgeApiConfig {
    apiBase: string;
    chains: Map<string, BridgeApiChain>;
    routes: Set<string>;
    unavailableApplications: Set<string>;
}

export async function loadBridgeConfig(apiBase: string): Promise<BridgeApiConfig> {
    const config = object(await getData(apiBase, "config"));
    if (readBridgeAmount(config?.sharedDecimals) !== BigInt(SHARED_BRIDGE_DECIMALS) ||
        !Array.isArray(config?.chains) || !Array.isArray(config.routes)) {
        throw new Error("Bridge API v2 configuration is incompatible.");
    }
    const chains = new Map<string, BridgeApiChain>();
    for (const entry of config.chains) {
        const chain = object(entry);
        const routeId = readBridgeAmount(chain?.routeId).toString();
        if (typeof chain?.key !== "string" || !chain.key || chains.has(routeId)) {
            throw new Error("Bridge API returned ambiguous chain metadata.");
        }
        chains.set(routeId, {
            key: chain.key, decimals: readBridgeAmount(chain.localDecimals), kind: chain.kind,
            bridgeAddress: chain.bridgeAddress, tokenAddress: chain.tokenAddress, bridgeUri: chain.bridgeUri,
        });
    }
    const routes = new Set<string>();
    for (const entry of config.routes) {
        const route = object(entry);
        if (typeof route?.source !== "string" || typeof route.destination !== "string") {
            throw new Error("Bridge API returned invalid route metadata.");
        }
        routes.add(JSON.stringify([route.source, route.destination]));
    }
    const unavailableApplications = new Set<string>();
    if (Array.isArray(config.applications)) {
        for (const entry of config.applications) {
            const app = object(entry);
            if (app?.available === false && typeof app.chain === "string" && typeof app.address === "string") {
                unavailableApplications.add(JSON.stringify([app.chain, app.address.toLowerCase()]));
            }
        }
    }
    return { apiBase, chains, routes, unavailableApplications };
}

function matchesDeployment(chain: BridgeRoute["source"], api: BridgeApiChain): boolean {
    if (chain.kind !== api.kind || BigInt(chain.decimals) !== api.decimals) return false;
    if (chain.kind === "asi") return chain.bridgeUri === api.bridgeUri;
    return typeof api.bridgeAddress === "string" && typeof api.tokenAddress === "string" &&
        chain.bridge.toLowerCase() === api.bridgeAddress.toLowerCase() &&
        chain.token.toLowerCase() === api.tokenAddress.toLowerCase();
}

export function getApiRoute(route: BridgeRoute, config: BridgeApiConfig) {
    const source = config.chains.get(String(route.source.routeId));
    const destination = config.chains.get(String(route.destination.routeId));
    if (route.apiBase !== config.apiBase || !source || !destination || source.key === destination.key || !config.routes.has(JSON.stringify([source.key, destination.key])) ||
        !matchesDeployment(route.source, source) || !matchesDeployment(route.destination, destination)) {
        throw new Error("Route settings or contracts do not match the Bridge API v2 deployment.");
    }
    for (const [chain, key] of [[route.source, source.key], [route.destination, destination.key]] as const) {
        const address = chain.kind === "asi" ? chain.bridgeUri : chain.bridge;
        if (config.unavailableApplications.has(JSON.stringify([key, address.toLowerCase()]))) {
            throw new Error("This bridge application is temporarily unavailable.");
        }
    }
    return { source: source.key, destination: destination.key };
}

export async function validateBridgeQuote(route: BridgeRoute, amount: bigint): Promise<void> {
    const asiChain = route.source.kind === "asi" ? route.source : route.destination;
    if (asiChain.kind !== "asi" || !asiChain.shardId) {
        throw new Error("Configure the ASI shard for this bridge deployment before sending.");
    }
    const endpoints = getApiRoute(route, await loadBridgeConfig(route.apiBase));
    const expected = exactBridgeAmounts(amount, route.source.decimals, route.destination.decimals);
    const query = new URLSearchParams({
        ...endpoints, amount: amount.toString(), minBridgedAmount: amount.toString(),
    });
    const quote = object(await getData(route.apiBase, "quote", query));
    if (readBridgeAmount(quote?.requestedAmount) !== amount ||
        readBridgeAmount(quote?.bridgedAmount) !== amount ||
        readBridgeAmount(quote?.sharedAmount) !== expected.shared ||
        readBridgeAmount(quote?.destinationAmount) !== expected.destination ||
        readBridgeAmount(quote?.dust) !== 0n) {
        throw new Error("Bridge quote does not match the requested amounts.");
    }
}

export function normalizeTxId(kind: BridgeRoute["source"]["kind"], value: unknown): string | undefined {
    if (typeof value !== "string") return;
    const id = value.trim().replace(/^0x/i, "").toLowerCase();
    if (kind === "evm") return /^[0-9a-f]{64}$/.test(id) ? `0x${id}` : undefined;
    return /^(?:[0-9a-f]{2})+$/.test(id) && id.length <= 256 ? id : undefined;
}

export interface BridgeDelivery {
    status: "processing" | "relay-error" | "delivered";
    destinationTx?: string;
}

export function matchBridgeMessage(value: unknown, route: BridgeRoute, txId: string, relayed: boolean, guid?: string): BridgeDelivery | undefined {
    const message = object(value);
    if (!message || routePair(route) !== `${message.source_chain}:${message.destination_chain}`) return;
    const params = object(message.params);
    const metadata = object(params?.metadata);
    const ids = [message.source_chain_tx_id, metadata?.sourceChainTxId, params?.logTxHash];
    const sourceTx = ids.map((id) => normalizeTxId(route.source.kind, id)).find(Boolean);
    const expectedSource = normalizeTxId(route.source.kind, txId);
    if (guid) {
        if (normalizeTxId("evm", message.source_tx_hash) !== guid || (sourceTx && sourceTx !== expectedSource)) return;
    } else if (!sourceTx || sourceTx !== expectedSource) return;
    const destinationTx = normalizeTxId(route.destination.kind, message.relay_tx_hash);
    if (relayed || message.status === "relayed") return { status: "delivered", destinationTx };
    if (typeof message.status !== "string") return;
    return { status: message.status.endsWith("_failed") ? "relay-error" : "processing" };
}

export type BridgeDeliveryScan = Partial<Record<"messages" | "relayed", number>>;

async function findBridgeMessage(
    path: "messages" | "relayed", route: BridgeRoute, txId: string, scan: BridgeDeliveryScan, guid?: string,
) {
    const pageSize = 100;
    const nextPage = scan[path] ?? pageSize;
    let firstPage: unknown[] | undefined;
    // Always check new arrivals, then resume the historical sweep where the previous poll stopped.
    for (const offset of [0, nextPage]) {
        const data = await getData(route.apiBase, path, new URLSearchParams({
            source_chain: String(route.source.routeId),
            destination_chain: String(route.destination.routeId),
            limit: String(pageSize), offset: String(offset),
        }));
        if (!Array.isArray(data)) throw new Error("Invalid Bridge API messages.");
        for (const row of data) {
            const match = matchBridgeMessage(row, route, txId, path === "relayed", guid);
            if (match) return match;
        }
        if (data.length < pageSize) {
            delete scan[path];
            return;
        }
        if (!offset) firstPage = data;
        else {
            if (JSON.stringify(data) === JSON.stringify(firstPage)) {
                throw new Error("Bridge API did not advance the message page.");
            }
            scan[path] = offset + pageSize;
        }
    }
}

export async function getBridgeDelivery(
    route: BridgeRoute, txId: string, guid?: string, scan: BridgeDeliveryScan = {},
): Promise<BridgeDelivery | undefined> {
    // Public ingress exposes individual messages by GUID. History lists are operator endpoints.
    const publicRoute = route.environment === "public-testnet";
    if (publicRoute && !guid) return;
    let direct: BridgeDelivery | undefined;
    let directUnavailable = false;
    if (guid) {
        try {
            const message = object(await getData(route.apiBase, `messages/${encodeURIComponent(guid)}`, undefined, true));
            direct = matchBridgeMessage(message, route, txId, message?.relayed === true, guid);
            if (publicRoute || (direct?.status === "delivered" && direct.destinationTx)) return direct;
        } catch {
            if (publicRoute) throw new Error("Bridge delivery status is temporarily unavailable.");
            directUnavailable = true;
        }
    }
    const results = await Promise.allSettled([findBridgeMessage("relayed", route, txId, scan, guid),
        direct ? Promise.resolve(undefined) : findBridgeMessage("messages", route, txId, scan, guid)]);
    const matches = results.flatMap((result) => result.status === "fulfilled" && result.value ? [result.value] : []);
    const delivered = matches.find((match) => match.status === "delivered" && match.destinationTx) ??
        matches.find((match) => match.status === "delivered");
    if (delivered || direct || matches[0]) return delivered ?? direct ?? matches[0];
    if (directUnavailable || results.some((result) => result.status === "rejected")) {
        throw new Error("Bridge delivery status is temporarily unavailable.");
    }
}
