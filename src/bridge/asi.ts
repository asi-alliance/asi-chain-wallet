import type { Network } from "types/wallet";
import type { AsiOutcome } from "./activity";
import { ReadRateLimitError, RUST_CANARY_PHLO_LIMIT, type ReadRateLimiter, type SignedResult } from "@asichain/asi-wallet-sdk";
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

type AsiNetwork = Pick<Network, "validatorUrl" | "observerUrl" | "shardId" | "rustCanary">;

function validateNodeStatus(data: unknown, chain: AsiBridgeChain, role: "validator" | "observer") {
    const status = object(data);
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

function checkShard(network: AsiNetwork, chain: AsiBridgeChain) {
    if (network.shardId !== undefined && chain.shardId !== undefined && network.shardId !== chain.shardId) {
        throw new Error("The ASI network and bridge are configured for different shards.");
    }
}

// Confirmation and signing always read both nodes, independent of the UI status cache.
export async function getAsiDeployTerms(network: AsiNetwork, chain: AsiBridgeChain, limiter: ReadRateLimiter) {
    checkShard(network, chain);
    const read = async (base: string, role: string) => {
        const response = await bridgeFetch(nodeUrl(base, "status"), undefined, 15_000,
            (url, init) => limiter.runRead(url, () => fetch(url, init)));
        if (!response.ok) throw new Error(`ASI ${role} status is unavailable.`);
        return response.json();
    };
    const [validator, observer] = await Promise.all([
        read(network.validatorUrl, "validator"), read(network.observerUrl, "observer"),
    ]);
    return asiDeployTerms(network, chain, validator, observer);
}

export function asiDeployTerms(
    network: AsiNetwork, chain: AsiBridgeChain, validatorData: unknown, observerData: unknown,
): AsiDeployTerms {
    checkShard(network, chain);
    const deployment = chain.shardId === undefined ? { ...chain, shardId: network.shardId } : chain;
    const validator = validateNodeStatus(validatorData, deployment, "validator");
    const observer = validateNodeStatus(observerData, deployment, "observer");
    if (validator.shardId !== observer.shardId) throw new Error("ASI validator and observer report different shards.");
    const price = readBridgeAmount(validator.minPhloPrice);
    const cap = readBridgeAmount(validator.maxPhloLimit ?? DEFAULT_PHLO_LIMIT);
    if (!cap) {
        throw new Error("ASI validator reported invalid phlo settings.");
    }
    const requested = network.rustCanary ? RUST_CANARY_PHLO_LIMIT : REQUESTED_PHLO_LIMIT;
    const limit = cap < BigInt(requested) ? Number(cap) : requested;
    const deployLifespan = validator.deployLifespan;
    const terms: AsiDeployTerms = { shardId: validator.shardId, price, limit, fee: readBridgeAmount(price * BigInt(limit)) };
    if (typeof deployLifespan === "number" && Number.isSafeInteger(deployLifespan) && deployLifespan > 0) {
        terms.deployLifespan = deployLifespan;
    }
    return terms;
}

export function buildAsiBridgeLock(
    chain: AsiBridgeChain, amount: bigint, recipient: string, destination: number, rustCanary = false,
): string {
    if (!isBridgeEvmAddress(recipient) || !Number.isSafeInteger(destination) || destination < 0 ||
        !/^rho:id:[a-z0-9]+$/i.test(chain.bridgeUri) || readBridgeAmount(amount) === 0n) {
        throw new Error("Invalid ASI bridge lock.");
    }
    const args = `(fromAddr, ${amount}n, ${JSON.stringify(recipient)}, ${destination},
                (*deployId).toString().hexToBytes(), ${amount}n)`;
    if (rustCanary) {
        return `new deployId(\`rho:system:deployId\`),
    deployerId(\`rho:system:deployerId\`), rl(\`rho:registry:lookup\`),
    VaultAddress(\`rho:vault:address\`), entryCh, bridgeCh, fromAddrCh, ret in {
    rl!(\`${chain.bridgeUri}\`, *entryCh) |
    for (entry <- entryCh) {
        match *entry {
            (_, bridge) => bridgeCh!(bridge)
            _ => bridgeCh!(*entry)
        }
    } |
    VaultAddress!("fromDeployerId", *deployerId, *fromAddrCh) |
    for (bridge <- bridgeCh; @fromAddr <- fromAddrCh) {
        bridge!("lockWithMinimum", ${args}, *deployerId, *ret) |
        for (@result <- ret) { deployId!(result) }
    }
}`;
    }
    return `new deployId(\`rho:system:deployId\`),
    deployerId(\`rho:system:deployerId\`), rl(\`rho:registry:lookup\`),
    VaultAddress(\`rho:vault:address\`), SystemVaultCh, bridgeCh, fromAddrCh, fromAuthKeyCh, ret in {
    rl!(\`rho:vault:system\`, *SystemVaultCh) |
    rl!(\`${chain.bridgeUri}\`, *bridgeCh) |
    for (@(_, SystemVault) <- SystemVaultCh; @(_, Bridge) <- bridgeCh) {
        VaultAddress!("fromDeployerId", *deployerId, *fromAddrCh) |
        @SystemVault!("deployerAuthKey", *deployerId, *fromAuthKeyCh) |
        for (@fromAddr <- fromAddrCh; fromAuthKey <- fromAuthKeyCh) {
            @Bridge!("lockWithMinimum", ${args}, *fromAuthKey, *ret) |
            for (@result <- ret) { deployId!(result) }
        }
    }
}`;
}

export type AsiSubmission = {
    status: "pending" | "unknown" | "source-failed";
    detail?: string;
    rateLimit?: ReadRateLimitError;
};

export async function submitAsiBridgeLock(
    validator: string, signed: SignedResult, deployId: string, limiter: ReadRateLimiter,
): Promise<AsiSubmission> {
    const unknown: AsiSubmission = {
        status: "unknown", detail: "ASI submission was not acknowledged. Check this deploy ID before sending again.",
    };
    try {
        const response = await bridgeFetch(nodeUrl(validator, "deploy"), {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(signed),
        }, 30_000, (url, init) => limiter.runWrite(url, () => fetch(url, init)));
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
    } catch (error) {
        return error instanceof ReadRateLimitError ? { ...unknown, rateLimit: error } : unknown;
    }
}

export interface AsiRead {
    limiter: ReadRateLimiter;
    schedule: object;
    rustCanary?: boolean;
    limits?: Map<string, ReadRateLimitError>;
    record?: (outcome: AsiOutcome) => Promise<AsiOutcome>;
}

async function nodeRead({ limiter, schedule, limits }: AsiRead, base: string, path: string, options?: RequestInit) {
    const pause = limits?.get(base);
    if (pause && Date.now() < pause.resumeAtMs) {
        throw new ReadRateLimitError(pause.group, pause.retryAtMs, pause.resumeAtMs, false);
    }
    limits?.delete(base);
    const response = await bridgeFetch(nodeUrl(base, path), options, 15_000,
        (url, init) => limiter.runRead(url, () => fetch(url, init), { background: true, schedule }))
        .catch((error) => {
            if (error instanceof ReadRateLimitError) limits?.set(base, error);
            throw error;
        });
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

async function queueVerdict(read: AsiRead, validator: string, id: string) {
    const result = await nodeRead(read, validator, `deploy-finalization-status/${id}`);
    if (result?.state === "Rejected" || result?.state === "Expired") return { queue: result.state } as const;
}

function execution(deploy?: Record<string, unknown>): AsiOutcome | undefined {
    if (typeof deploy?.blockHash !== "string" || !deploy.blockHash.trim()) return;
    const status = deploy.finalizationState;
    if (status === "Finalized") return { status, blockHash: deploy.blockHash };
    if (status === "Failed" || status === "Expired") return { status };
}

export async function getAsiLockStatus(
    read: AsiRead, observer: string, deployId: string, expiresAfter?: number, expectedBlock?: string, validator?: string,
) {
    const id = encodeURIComponent(deployId);
    const receipt = nodeRead(read, observer, `deploy/${id}`);
    const lifecycleRead = nodeRead(read, observer, `deploy-finalization-status/${id}`);
    const both = Promise.allSettled([receipt, lifecycleRead]);
    // A queue refusal must not wait on the observer. Once the observer has
    // finalized a block, even a slow or absent contract result belongs to it.
    const observed = receipt.then(execution, () => undefined);
    const queue = validator && !expectedBlock
        ? queueVerdict(read, validator, id).catch(() => undefined) : undefined;
    const first = queue ? await Promise.race([queue, observed]) ?? await observed ?? await queue : await observed;
    if (first && "queue" in first) {
        const verdict = await read.record?.({ status: first.queue });
        if (verdict?.status === "Finalized") return;
        return { status: "source-failed" as const, detail: `ASI deploy status: ${verdict?.status ?? first.queue}.` };
    }
    const [deployResult, lifecycleResult] = await both;
    if (deployResult.status === "rejected" && lifecycleResult.status === "rejected") throw deployResult.reason;
    const deploy = deployResult.status === "fulfilled" ? deployResult.value : undefined;
    const lifecycle = lifecycleResult.status === "fulfilled" ? lifecycleResult.value : undefined;
    let outcome = first;
    if (expectedBlock && (outcome?.status !== "Finalized" || outcome.blockHash !== expectedBlock)) return;
    if (outcome && (
        (lifecycle?.latest_block_hash && lifecycle.latest_block_hash !== deploy?.blockHash) ||
        (lifecycle?.state && lifecycle.state !== outcome.status) ||
        (outcome.status !== "Finalized" && lifecycle?.state !== outcome.status)
    )) return;
    // The SDK verifies execution before reporting a finalized block. Journal recovery
    // without an SDK verdict must check the same receipt before releasing any funds.
    if (read.rustCanary && !expectedBlock && outcome?.status === "Finalized") {
        if (lifecycle?.state !== "Finalized" || lifecycle.latest_block_hash !== outcome.blockHash) return;
        const evidence = await nodeRead(read, observer, `deploy/offered/${id}/receipt`);
        if (evidence?.deployId !== deployId || evidence.status !== "executed" || evidence.blockHash !== outcome.blockHash) return;
        const verdict = object(evidence.receipt)?.outcome;
        if (verdict !== "Completed") {
            if (typeof verdict !== "string" ||
                !["NotRun", "UserFailure", "Exhausted", "Conflicted", "Overdrawn", "Voided"].includes(verdict)) return;
            outcome = { status: "Failed" };
        }
    }
    if (outcome && read.record) outcome = await read.record(outcome);
    if (outcome && outcome.status !== "Finalized") {
        return { status: "source-failed" as const, detail: `ASI deploy status: ${outcome.status}.` };
    }
    if (outcome && deploy?.blockHash !== outcome.blockHash) return;
    if (expiresAfter !== undefined && !deploy &&
        (!lifecycle || (lifecycle.state === "Pending" && !lifecycle.latest_block_hash)) &&
        deployResult.status === "fulfilled" && lifecycleResult.status === "fulfilled") {
        const height = (await nodeRead(read, observer, "status"))?.lastFinalizedBlockNumber;
        if (typeof height === "number" && Number.isSafeInteger(height) && height > expiresAfter) {
            return {
                status: "source-unverified" as const,
                detail: "The deploy window closed. The observer has no record of this deploy. Check its outcome before repeating the transfer.",
            };
        }
    }
    if (!deploy || !outcome) return;
    if (deploy.errored === true) {
        return { status: "source-failed" as const, detail: "ASI deploy execution failed." };
    }
    const result = asiLockResult(await nodeRead(read, observer, "data-at-name-by-block-hash", {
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
