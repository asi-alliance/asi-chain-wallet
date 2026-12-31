import {
    Client,
    Protocol7Client,
    Protocol7Result,
    toExactAtomicAmount,
} from "@asichain/asi-wallet-sdk";
import type { Network } from "types/wallet";

export const protocol7Client = (network: Network): Protocol7Client => {
    const { observerUrl, validatorUrl, protocol7, shardId } = network;
    if (!protocol7 || !shardId || network.nativeTokenDecimals !== 18 ||
        network.nodeApiProfile !== "rust" || !network.isDefault) {
        throw new Error("Protocol 7 requires a configured Rust network with 18 decimals.");
    }

    return new Protocol7Client({
        observerUrl, validatorUrl, shardId,
        networkId: protocol7.networkId,
        genesisHash: protocol7.genesisHash,
        phloPrice: BigInt(protocol7.phloPrice),
        phloLimit: protocol7.phloLimit,
    });
};

// Keep the same guard if the wallet is reimported or a node URL changes.
export const pendingTransferKey = (network: Network, sender: string): string =>
    `asi-wallet:p7:${network.protocol7?.genesisHash}:${sender}`;

const changed = "asi-wallet:protocol7-change";

export const subscribeTransfers = (listener: () => void): (() => void) => {
    window.addEventListener("storage", listener);
    window.addEventListener(changed, listener);
    return () => {
        window.removeEventListener("storage", listener);
        window.removeEventListener(changed, listener);
    };
};

// Empty means clear. Null means storage cannot rule out an earlier submission.
export function readPendingTransfer(key: string): string | null {
    if (!key) return "";
    try {
        const value = localStorage.getItem(key);
        if (value === null) return "";
        return /^(?:[0-9a-f]{2}){50,80}$/i.test(value) ? value : null;
    } catch {
        return null;
    }
}

interface NativeTransfer {
    walletId: string;
    accountId: string;
    to: string;
    amount: string;
}

export async function sendNative(
    client: Client,
    network: Network,
    { walletId, accountId, to, amount }: NativeTransfer,
    assertCurrent: () => void,
    password?: string,
): Promise<Protocol7Result> {
    const sender = client.getAccount(walletId, accountId).getAddress();
    const key = pendingTransferKey(network, sender);
    if (!navigator.locks) throw new Error("Sending requires Web Locks in a secure browser context.");

    return navigator.locks.request(key, { ifAvailable: true }, async (lock) => {
        if (!lock || readPendingTransfer(key) !== "") {
            throw new Error("Resolve the previous transfer for this account before sending.");
        }
        assertCurrent();
        return protocol7Client(network).send(client, {
            walletId, accountId, to, amount: toExactAtomicAmount(amount, 18),
            onSigned(deployId) {
                assertCurrent();
                // Throw before the SDK submits if this browser cannot recover the signed ID.
                localStorage.setItem(key, deployId);
                if (readPendingTransfer(key) !== deployId) {
                    throw new Error("Could not save the pending deploy ID.");
                }
                window.dispatchEvent(new Event(changed));
            },
        }, password);
    });
}

export async function checkNativeTransfer(
    network: Network, key: string, deployId: string,
): Promise<Protocol7Result> {
    const result = await protocol7Client(network).reconcile(deployId);
    if (result.deployId !== deployId) throw new Error("Deploy ID mismatch.");
    if (result.status === "confirmed" || result.status === "failed") {
        await navigator.locks.request(key, () => {
            if (readPendingTransfer(key) === deployId) {
                localStorage.removeItem(key);
                window.dispatchEvent(new Event(changed));
            }
        });
    }
    return result;
}
