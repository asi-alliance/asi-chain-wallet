import type { Network } from "types/wallet";
import type { SignedResult } from "@asichain/asi-wallet-sdk";
import { bridgeFetch, normalizeTxId, object } from "./api";
import { readBridgeAmount } from "./amounts";
import { AsiBridgeChain, isBridgeEvmAddress } from "./routes";

const REQUESTED_PHLO_LIMIT = 5_000_000_000;
const DEFAULT_PHLO_LIMIT = 20_000_000;
const REFUSAL_STATUS: Record<string, number> = {
    deploy_pool_busy: 503,
    deploy_admission_busy: 503,
    deploy_queue_full: 503,
    node_unavailable: 503,
    deploy_queue_stopped: 503,
    validator_not_bonded: 503,
    invalid_deploy_window: 400,
    deploy_expired: 400,
    deploy_too_large: 413,
    illegal_argument: 400,
    rholang_bad_term: 400,
    seed_reuse: 409,
};

function nodeUrl(base: string, path: string) {
    return `${base.replace(/\/$/, "")}/api/${path}`;
}

export interface AsiDeployTerms {
    shardId: string;
    price: bigint;
    limit: number;
    fee: bigint;
    deployLifespan?: number;
}

async function getAsiNodeStatus(base: string, chain: AsiBridgeChain, role: "validator" | "observer") {
    const response = await bridgeFetch(nodeUrl(base, "status"));
    if (!response.ok) throw new Error(`ASI ${role} status is unavailable.`);
    const status = object(response.json());
    const validator = role === "validator";
    if (status?.networkId !== "ASItestnet" || typeof status.shardId !== "string" || !status.shardId.trim() ||
        (chain.shardId !== undefined && status.shardId !== chain.shardId) ||
        status.nativeTokenDecimals !== chain.decimals ||
        status.isValidator !== validator || status.isReadOnly !== !validator ||
        readBridgeAmount(status.minPhloPrice) !== chain.minPhloPrice) {
        throw new Error(`ASI ${role} does not match the ${chain.label} bridge deployment.`);
    }
    return { shardId: status.shardId, minPhloPrice: status.minPhloPrice,
        maxPhloLimit: status.maxPhloLimit, deployLifespan: status.deployLifespan };
}

export async function getAsiDeployTerms(
    network: Pick<Network, "validatorUrl" | "observerUrl" | "shardId">,
    chain: AsiBridgeChain,
): Promise<AsiDeployTerms> {
    if (network.shardId !== undefined && chain.shardId !== undefined && network.shardId !== chain.shardId) {
        throw new Error("The ASI network and bridge are configured for different shards.");
    }
    const deployment = chain.shardId === undefined ? { ...chain, shardId: network.shardId } : chain;
    const [validator, observer] = await Promise.all([
        getAsiNodeStatus(network.validatorUrl, deployment, "validator"),
        getAsiNodeStatus(network.observerUrl, deployment, "observer"),
    ]);
    if (validator.shardId !== observer.shardId) throw new Error("ASI validator and observer report different shards.");
    const price = readBridgeAmount(validator.minPhloPrice);
    const cap = readBridgeAmount(validator.maxPhloLimit ?? DEFAULT_PHLO_LIMIT);
    if (!cap) {
        throw new Error("ASI validator reported invalid phlo settings.");
    }
    const limit = cap < BigInt(REQUESTED_PHLO_LIMIT) ? Number(cap) : REQUESTED_PHLO_LIMIT;
    const deployLifespan = validator.deployLifespan;
    const terms: AsiDeployTerms = { shardId: validator.shardId, price, limit, fee: readBridgeAmount(price * BigInt(limit)) };
    if (typeof deployLifespan === "number" && Number.isSafeInteger(deployLifespan) && deployLifespan > 0) {
        terms.deployLifespan = deployLifespan;
    }
    return terms;
}

export function buildAsiBridgeLock(chain: AsiBridgeChain, amount: bigint, recipient: string, destination: number): string {
    if (!isBridgeEvmAddress(recipient) || !Number.isSafeInteger(destination) || destination < 0 ||
        !/^rho:id:[a-z0-9]+$/i.test(chain.bridgeUri) || readBridgeAmount(amount) === 0n) {
        throw new Error("Invalid ASI bridge lock.");
    }
    return `new deployId(\`rho:system:deployId\`),
    deployerId(\`rho:system:deployerId\`), rl(\`rho:registry:lookup\`),
    VaultAddress(\`rho:vault:address\`), SystemVaultCh, registryEntryCh, bridgeCh, fromAddrCh, fromAuthKeyCh, ret in {
    rl!(\`rho:vault:system\`, *SystemVaultCh) |
    rl!(\`${chain.bridgeUri}\`, *registryEntryCh) |
    for (entry <- registryEntryCh) {
        match *entry {
            (_, channel) => bridgeCh!(channel)
            _ => bridgeCh!(*entry)
        }
    } |
    for (@(_, SystemVault) <- SystemVaultCh; bridge <- bridgeCh) {
        VaultAddress!("fromDeployerId", *deployerId, *fromAddrCh) |
        @SystemVault!("deployerAuthKey", *deployerId, *fromAuthKeyCh) |
        for (@fromAddr <- fromAddrCh; fromAuthKey <- fromAuthKeyCh) {
            bridge!("lockWithMinimum", (fromAddr, ${amount}n, ${JSON.stringify(recipient)}, ${destination},
                (*deployId).toString().hexToBytes(), ${amount}n), *fromAuthKey, *ret) |
            for (@result <- ret) { deployId!(result) }
        }
    }
}`;
}

export type AsiSubmission = { status: "pending" | "unknown" | "source-failed"; detail?: string };

export async function submitAsiBridgeLock(
    validator: string, signed: SignedResult, deployId: string,
): Promise<AsiSubmission> {
    const unknown: AsiSubmission = {
        status: "unknown", detail: "ASI submission was not acknowledged. Check this deploy ID before sending again.",
    };
    try {
        const response = await bridgeFetch(nodeUrl(validator, "deploy"), {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(signed),
        }, 30_000);
        let parsed: unknown;
        try {
            parsed = response.json();
        } catch {
            parsed = response.text;
        }
        const payload = object(parsed);
        const code = payload?.error;
        if (response.status === 409 && code === "duplicate_deploy") return { status: "pending" };
        if (typeof code === "string" && (REFUSAL_STATUS[code] === response.status ||
            (code === "invalid_request_body" && [400, 415, 422].includes(response.status)))) {
            return { status: "source-failed", detail: `ASI validator refused the deploy (${code}).` };
        }
        if (!response.ok) return unknown;
        const ack = typeof parsed === "string"
            ? /DeployId is:\s*([a-f0-9]+)/i.exec(parsed)?.[1] ?? parsed
            : payload?.deployId ?? payload?.deploy_id;
        return normalizeTxId("asi", ack) === deployId ? { status: "pending" } : unknown;
    } catch {
        return unknown;
    }
}

async function nodeRead(base: string, path: string, options?: RequestInit) {
    const response = await bridgeFetch(nodeUrl(base, path), options);
    if (response.status === 404) return;
    if (!response.ok) throw new Error("ASI observer is unavailable.");
    return object(response.json());
}

function rhoString(value: unknown): string | undefined {
    const data = object(object(value)?.ExprString)?.data;
    if (typeof data === "string") return data;
}

export function asiLockResult(data: unknown): { status: "source-confirmed" | "source-failed"; detail?: string; bridgeGuid?: string } | undefined {
    const response = object(data);
    const exprs = response?.expr ?? response?.exprs;
    if (!Array.isArray(exprs)) return;
    for (const expr of exprs) {
        const map = object(object(object(expr)?.ExprMap)?.data);
        if (!map) continue;
        const fields = Array.isArray(map.kvs)
            ? Object.fromEntries(map.kvs.flatMap((kv) => {
                const field = object(kv);
                const key = rhoString(field?.key);
                return key ? [[key, field?.value]] : [];
            }))
            : map;
        if (rhoString(fields.status) === "ok") {
            const guid = object(object(fields.guid)?.ExprBytes)?.data ?? rhoString(fields.guid);
            return { status: "source-confirmed", bridgeGuid: normalizeTxId("evm", guid) };
        }
        if (rhoString(fields.status) === "error") {
            return { status: "source-failed", detail: rhoString(fields.error) ?? "ASI bridge rejected the lock." };
        }
    }
}

export async function getAsiLockStatus(observer: string, deployId: string, expiresAfter?: number) {
    const id = encodeURIComponent(deployId);
    const [deployResult, lifecycleResult] = await Promise.allSettled([
        nodeRead(observer, `deploy/${id}`), nodeRead(observer, `deploy-finalization-status/${id}`),
    ]);
    const deploy = deployResult.status === "fulfilled" ? deployResult.value : undefined;
    const lifecycle = lifecycleResult.status === "fulfilled" ? lifecycleResult.value : undefined;
    const state = String(lifecycle?.state ?? deploy?.finalizationState ?? "").toLowerCase();
    if (state === "rejected" || state === "failed" || state === "expired") {
        return { status: "source-failed" as const, detail: `ASI deploy status: ${state}.` };
    }
    if (expiresAfter !== undefined && !deploy &&
        (!lifecycle || (state === "pending" && !lifecycle.latest_block_hash)) &&
        deployResult.status === "fulfilled" && lifecycleResult.status === "fulfilled") {
        const height = (await nodeRead(observer, "status"))?.lastFinalizedBlockNumber;
        if (typeof height === "number" && Number.isSafeInteger(height) && height > expiresAfter) {
            return {
                status: "source-unverified" as const,
                detail: "The deploy window closed. The observer has no record of this deploy. Check its outcome before repeating the transfer.",
            };
        }
    }
    if (!deploy || state !== "finalized" || typeof deploy.blockHash !== "string" ||
        (lifecycle?.latest_block_hash && lifecycle.latest_block_hash !== deploy.blockHash)) {
        if (deployResult.status === "rejected" && lifecycleResult.status === "rejected") {
            throw new Error("ASI deploy status is temporarily unavailable.");
        }
        return;
    }
    if (deploy.errored === true) {
        return { status: "source-failed" as const, detail: "ASI deploy execution failed." };
    }
    const result = asiLockResult(await nodeRead(observer, "data-at-name-by-block-hash", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            name: { UnforgDeploy: { data: deployId } }, blockHash: deploy.blockHash, usePreStateHash: false,
        }),
    }));
    return result ?? {
        status: "source-unverified" as const,
        detail: "The ASI deploy finalized. Its bridge lock result is unavailable.",
    };
}
