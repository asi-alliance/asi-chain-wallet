import { getConnectorClient, getPublicClient } from "wagmi/actions";
import {
    BaseError, Chain, encodeFunctionData, Hash, parseEventLogs, TransactionNotFoundError, TransactionReceiptNotFoundError,
    UserRejectedRequestError, WaitForTransactionReceiptTimeoutError,
} from "viem";
import { sendTransaction } from "viem/actions";
import { estimateL1Fee } from "viem/op-stack";
import { baseSepolia, sepolia } from "viem/chains";
import { BridgeABI, TokenABI } from "contracts/bridgeContracts";
import { wagmiConfig } from "wagmiConfig";
import { BridgeTransfer } from "./activity";
import { normalizeTxId } from "./api";
import { getBridgeEvmConnection } from "./evmWalletConnection";
import { EvmBridgeChain, isBridgeEvmAddress } from "./routes";

function clientFor(chain: EvmBridgeChain) {
    const client = getPublicClient(wagmiConfig, { chainId: chain.chainId });
    if (!client) throw new Error("EVM RPC is not configured for this route.");
    return client;
}

export class ApprovalBlockNotReachedError extends Error {
    constructor() {
        super("The RPC is still catching up to the approval.");
    }
}

export async function getEvmBridgeState(chain: EvmBridgeChain, owner: `0x${string}`, approvalBlock?: bigint) {
    const client = clientFor(chain);
    const [vault, token, decimals, balance, gasBalance] = await Promise.all([
        client.readContract({ address: chain.bridge, abi: BridgeABI, functionName: "vault" }),
        client.readContract({ address: chain.bridge, abi: BridgeABI, functionName: "token" }),
        client.readContract({ address: chain.token, abi: TokenABI, functionName: "decimals" }),
        client.readContract({ address: chain.token, abi: TokenABI, functionName: "balanceOf", args: [owner] }),
        client.getBalance({ address: owner }),
    ]);
    if (!isBridgeEvmAddress(vault) || token.toLowerCase() !== chain.token.toLowerCase() ||
        decimals !== chain.decimals) {
        throw new Error("EVM bridge vault or token does not match the configured route.");
    }
    let allowanceBlock: bigint | undefined;
    if (approvalBlock !== undefined) {
        allowanceBlock = await client.getBlockNumber({ cacheTime: 0 });
        if (allowanceBlock < approvalBlock) throw new ApprovalBlockNotReachedError();
    }
    const allowance = await client.readContract({
        address: chain.token, abi: TokenABI, functionName: "allowance", args: [owner, vault], blockNumber: allowanceBlock,
    });
    return { vault, balance, gasBalance, allowance };
}

export interface EvmLockDetails {
    chain: EvmBridgeChain;
    approvalBlock?: bigint;
    amount: bigint;
    recipient: string;
    destination: number;
    sender: `0x${string}`;
}

function lockArgs({ amount, recipient, destination }: EvmLockDetails) {
    return [amount, recipient, BigInt(destination), amount] as const;
}

function assertEvmAccount(chain: EvmBridgeChain, sender: `0x${string}`, connectorId: string) {
    const connection = getBridgeEvmConnection(wagmiConfig.state);
    if (connection?.accounts[0]?.toLowerCase() !== sender.toLowerCase() ||
        connection.chainId !== chain.chainId || connection.connector.uid !== connectorId) {
        throw new Error("The EVM account or network changed. Review the transfer and try again.");
    }
    return connection.connector;
}

function evmRequest(lock: EvmLockDetails, vault: `0x${string}`, approve: boolean) {
    const to = approve ? lock.chain.token : lock.chain.bridge;
    const data = approve
        ? encodeFunctionData({ abi: TokenABI, functionName: "approve", args: [vault, lock.amount] })
        : encodeFunctionData({ abi: BridgeABI, functionName: "lockWithMinimum", args: lockArgs(lock) });
    return { to, data, account: lock.sender };
}

export async function estimateEvmBridgeFee(lock: EvmLockDetails, vault: `0x${string}`, approve: boolean) {
    const client = clientFor(lock.chain);
    const request = evmRequest(lock, vault, approve);
    const [gas, price] = await Promise.all([
        client.estimateGas(request), client.getGasPrice(),
    ]);
    const executionFee = gas * price;
    if (lock.chain.chainId !== baseSepolia.id) return executionFee;
    return executionFee + await estimateL1Fee<Chain, undefined, typeof baseSepolia>(client, { ...request, chain: baseSepolia });
}

export async function submitEvmBridge(
    lock: EvmLockDetails, connectorId: string, approve: boolean, assertCurrent: () => void,
    journal?: {
        prepare: (nonce: number, startBlock: bigint) => Promise<void>;
        markSubmitting: () => Promise<void>;
        abort: () => Promise<void>;
    },
): Promise<Hash> {
    const state = await getEvmBridgeState(lock.chain, lock.sender, lock.approvalBlock);
    if (state.balance < lock.amount || state.gasBalance === 0n) {
        throw new Error("Insufficient EVM token balance or native gas balance.");
    }
    if (!approve && state.allowance < lock.amount) {
        throw new Error("Approve the token amount before locking.");
    }
    if (approve && state.allowance >= lock.amount) {
        throw new Error("Allowance is already sufficient. Refresh the bridge balance before locking.");
    }
    const fee = await estimateEvmBridgeFee(lock, state.vault, approve);
    if (state.gasBalance < fee) throw new Error("Insufficient native EVM gas balance.");
    assertCurrent();
    const connector = assertEvmAccount(lock.chain, lock.sender, connectorId);
    const wallet = await getConnectorClient(wagmiConfig, {
        account: lock.sender, chainId: lock.chain.chainId, connector,
    });
    let nonce: number | undefined;
    if (journal) {
        assertCurrent();
        assertEvmAccount(lock.chain, lock.sender, connectorId);
        const client = clientFor(lock.chain);
        const startBlock = await client.getBlockNumber();
        nonce = await client.getTransactionCount({ address: lock.sender, blockTag: "pending" });
        await journal.prepare(nonce, startBlock);
    }
    let requestStarted = false;
    const request: typeof wallet.request = async (args, options) => {
        if (args.method === "eth_sendTransaction" || args.method === "wallet_sendTransaction") {
            if (!requestStarted) await journal?.markSubmitting();
            assertCurrent();
            assertEvmAccount(lock.chain, lock.sender, connectorId);
            requestStarted = true;
        }
        return wallet.request(args as Parameters<typeof wallet.request>[0], options);
    };
    try {
        return await sendTransaction({ ...wallet, request }, {
            ...evmRequest(lock, state.vault, approve),
            chain: lock.chain.chainId === baseSepolia.id ? baseSepolia : sepolia, nonce,
        });
    } catch (error) {
        const rejected = error instanceof BaseError && error.walk((cause) =>
            typeof cause === "object" && cause !== null && "code" in cause && cause.code === UserRejectedRequestError.code,
        );
        if (!requestStarted || rejected) await journal?.abort();
        if (rejected) throw new Error("Transaction declined in your wallet. You can try again.");
        throw error;
    }
}

export const EVM_APPROVAL_WAIT_MS = 30_000;

export async function waitForEvmApproval(chain: EvmBridgeChain, hash: Hash) {
    let replaced = false;
    const receipt = await clientFor(chain).waitForTransactionReceipt({
        hash, timeout: EVM_APPROVAL_WAIT_MS,
        onReplaced: ({ reason }) => { replaced = reason !== "repriced"; },
    }).catch((error: unknown) => {
        if (error instanceof TransactionReceiptNotFoundError || error instanceof TransactionNotFoundError ||
            error instanceof WaitForTransactionReceiptTimeoutError) return null;
        throw error;
    });
    if (!receipt) return null;
    if (replaced) return { status: "replaced" } as const;
    return receipt.status === "success"
        ? { status: "confirmed", blockNumber: receipt.blockNumber } as const
        : { status: "reverted" } as const;
}

export async function verifyEvmRecoveryHash(chain: EvmBridgeChain, item: BridgeTransfer, input: string): Promise<Hash> {
    const hash = normalizeTxId("evm", input) as Hash | undefined;
    if (!hash) throw new Error("Enter a valid EVM transaction hash.");
    const tx = await clientFor(chain).getTransaction({ hash });
    if (tx.from.toLowerCase() !== item.sender.toLowerCase() || tx.nonce !== item.evmNonce) {
        throw new Error("This transaction does not match the recorded source account and nonce.");
    }
    return hash;
}

export async function cancelEvmBridgeLock(chain: EvmBridgeChain, item: BridgeTransfer, connectorId: string): Promise<Hash> {
    const { sender, evmNonce: nonce } = item;
    if (nonce === undefined || !isBridgeEvmAddress(sender)) throw new Error("The source account or nonce is unavailable.");
    const connector = assertEvmAccount(chain, sender, connectorId);
    const client = clientFor(chain);
    const latestNonce = await client.getTransactionCount({ address: sender, blockTag: "latest" });
    if (latestNonce > nonce) throw new Error("This nonce was already used. Check the source status.");
    if (latestNonce < nonce && await client.getTransactionCount({ address: sender, blockTag: "pending" }) < nonce) {
        throw new Error("Resolve the earlier pending nonces in your EVM wallet first.");
    }
    const wallet = await getConnectorClient(wagmiConfig, { account: sender, chainId: chain.chainId, connector });
    const request: typeof wallet.request = (args, options) => {
        if (args.method === "eth_sendTransaction" || args.method === "wallet_sendTransaction") {
            assertEvmAccount(chain, sender, connectorId);
        }
        return wallet.request(args as Parameters<typeof wallet.request>[0], options);
    };
    // A same-nonce self-transfer can replace the lock. The journal stays pending until a safe receipt wins.
    return sendTransaction({ ...wallet, request }, {
        chain: chain.chainId === baseSepolia.id ? baseSepolia : sepolia,
        account: sender, to: sender, value: 0n, nonce,
    });
}

async function recoverEvmReceipt(chain: EvmBridgeChain, item: BridgeTransfer) {
    const client = clientFor(chain);
    const address = item.sender as `0x${string}`;
    const nonce = item.evmNonce;
    const start = item.evmStartBlock;
    if (nonce === undefined || start === undefined) return;
    const safe = await client.getBlock({ blockTag: "safe" });
    let low = BigInt(start) + 1n;
    let high = safe.number;
    if (low > high || await client.getTransactionCount({ address, blockNumber: high }) <= nonce) return;

    // Account nonce at the end of a block is monotonic. Find the first block that consumed it.
    while (low < high) {
        const mid = (low + high) / 2n;
        if (await client.getTransactionCount({ address, blockNumber: mid }) > nonce) high = mid;
        else low = mid + 1n;
    }
    const block = await client.getBlock({ blockNumber: low, includeTransactions: true });
    const tx = block.transactions.find((candidate) =>
        candidate.from.toLowerCase() === address.toLowerCase() && candidate.nonce === nonce);
    if (tx) return client.getTransactionReceipt({ hash: tx.hash });
}

export async function getEvmLockStatus(
    chain: EvmBridgeChain, destination: number, item: BridgeTransfer,
) {
    const client = clientFor(chain);
    const hash = item.txId as Hash;
    let receipt;
    if (hash && item.evmNonce === undefined) {
        receipt = await client.waitForTransactionReceipt({
            hash, timeout: 12_000, pollingInterval: 3_000, retryCount: 1,
        }).catch((failure: unknown) => {
            if (failure instanceof WaitForTransactionReceiptTimeoutError) return;
            throw failure;
        });
    } else if (hash) {
        receipt = await client.getTransactionReceipt({ hash }).catch((failure: unknown) => {
            if (failure instanceof TransactionReceiptNotFoundError) return;
            throw failure;
        });
    }
    if (receipt) {
        // Once confirmed, the journal stops polling the source. Wait for the safe head first.
        const safe = await client.getBlock({ blockTag: "safe" });
        if (receipt.blockNumber > safe.number) return;
    } else {
        receipt = await recoverEvmReceipt(chain, item);
    }
    if (!receipt) return;
    const tx = await client.getTransaction({ hash: receipt.transactionHash });
    const input = encodeFunctionData({
        abi: BridgeABI, functionName: "lockWithMinimum",
        args: lockArgs({ chain, amount: BigInt(item.amount), recipient: item.recipient, destination, sender: item.sender as `0x${string}` }),
    });
    if (receipt.status !== "success" || tx.to?.toLowerCase() !== chain.bridge.toLowerCase() ||
        tx.from.toLowerCase() !== item.sender.toLowerCase() || tx.input.toLowerCase() !== input.toLowerCase()) {
        return { status: "source-failed" as const, detail: "EVM lock reverted or was replaced.", txId: receipt.transactionHash };
    }
    const locked = parseEventLogs({
        abi: BridgeABI, eventName: "Locked",
        logs: receipt.logs.filter((log) => log.address.toLowerCase() === chain.bridge.toLowerCase()),
    }).find(({ args }) =>
        args.user.toLowerCase() === item.sender.toLowerCase() &&
        args.recipient === item.recipient &&
        args.localAmount === BigInt(item.amount) &&
        args.destinationChainId === BigInt(destination),
    );
    if (!locked) throw new Error("The EVM receipt is missing the expected bridge lock event.");
    return { status: "source-confirmed" as const, txId: receipt.transactionHash, bridgeGuid: locked.args.guid.toLowerCase() };
}
