import { getConnectorClient, getPublicClient } from "wagmi/actions";
import {
    decodeFunctionData, encodeAbiParameters, encodeEventTopics, TransactionNotFoundError, TransactionReceiptNotFoundError,
    UserRejectedRequestError, WaitForTransactionReceiptTimeoutError,
} from "viem";
import { estimateL1Fee } from "viem/op-stack";
import { BridgeABI, TokenABI } from "contracts/bridgeContracts";
import type { BridgeTransfer } from "./activity";
import {
    ApprovalBlockNotReachedError, cancelEvmBridgeLock, estimateEvmBridgeFee, getEvmBridgeState, getEvmLockStatus, submitEvmBridge,
    verifyEvmRecoveryHash, waitForEvmApproval,
} from "./evm";
import { getBridgeEvmConnection } from "./evmWalletConnection";
import type { EvmBridgeChain } from "./routes";

jest.mock("wagmi/actions", () => ({
    getConnectorClient: jest.fn(), getPublicClient: jest.fn(),
}));
jest.mock("wagmiConfig", () => ({ wagmiConfig: {} }));
jest.mock("./evmWalletConnection", () => ({ getBridgeEvmConnection: jest.fn() }));
jest.mock("viem/op-stack", () => ({ estimateL1Fee: jest.fn() }));

const token = "0x1111111111111111111111111111111111111111";
const bridge = "0x2222222222222222222222222222222222222222";
const vault = "0x3333333333333333333333333333333333333333";
const sender = "0x4444444444444444444444444444444444444444";
const hash = `0x${"55".repeat(32)}` as const;
const replacement = `0x${"66".repeat(32)}` as const;
const connector = { uid: "wallet-connector" };
const amount = 9007199254740993n;
const recipient = "1111recipient";
const chain: EvmBridgeChain = {
    label: "Sepolia", kind: "evm", key: "sepolia", chainId: 11155111,
    routeId: 11155111, decimals: 18, token, bridge,
};
const lock = { chain, amount, sender, recipient, destination: 0 };
const get = getPublicClient as jest.Mock;
const wallet = getBridgeEvmConnection as jest.Mock;
const connect = getConnectorClient as jest.Mock;
const send = jest.fn();
const readWalletChain = jest.fn();
const client = {
    readContract: jest.fn(),
    getBalance: jest.fn(),
    estimateGas: jest.fn(),
    getGasPrice: jest.fn(),
    waitForTransactionReceipt: jest.fn(),
    getTransaction: jest.fn(),
    getBlockNumber: jest.fn(),
    getTransactionCount: jest.fn(),
    getBlock: jest.fn(),
    getTransactionReceipt: jest.fn(),
};

function mockContractState(allowance: bigint) {
    client.readContract.mockImplementation(async ({ functionName }) => ({
        vault, token, decimals: 18, balanceOf: amount, allowance,
    })[functionName]);
}

beforeEach(() => {
    get.mockReturnValue(client);
    send.mockResolvedValue(hash);
    readWalletChain.mockImplementation((chainId: number) => `0x${chainId.toString(16)}`);
    connect.mockImplementation(async (_, { chainId }) => ({
        uid: "bridge-review-wallet",
        request: async ({ method, params }: { method: string; params: unknown[] }) =>
            method === "eth_chainId" ? readWalletChain(chainId) : send(method, params[0]),
    }));
    wallet.mockReturnValue({ accounts: [sender], chainId: chain.chainId, connector });
    client.getBalance.mockResolvedValue(10_000n);
    client.estimateGas.mockResolvedValue(100n);
    client.getGasPrice.mockResolvedValue(2n);
    client.getBlockNumber.mockResolvedValue(100n);
    client.getBlock.mockResolvedValue({ number: 101n });
    client.getTransactionCount.mockResolvedValue(7);
    (estimateL1Fee as jest.Mock).mockResolvedValue(23n);
    mockContractState(amount);
});

test("approves the v2 vault on the source instead of the bridge contract", async () => {
    mockContractState(0n);
    await expect(submitEvmBridge(lock, connector.uid, true, jest.fn())).resolves.toBe(hash);
    const call = send.mock.calls[0][1];
    expect(call.nonce).toBeUndefined();
    expect(connect).toHaveBeenCalledWith(expect.anything(), { account: sender, chainId: chain.chainId, connector });
    expect(call).toMatchObject({ to: token, from: sender });
    expect(readWalletChain).toHaveBeenCalledWith(chain.chainId);
    expect(decodeFunctionData({ abi: TokenABI, data: call.data })).toEqual({
        functionName: "approve", args: [vault, amount],
    });
    expect(client.readContract).toHaveBeenCalledWith(expect.objectContaining({
        functionName: "allowance", args: [sender, vault],
    }));
});

test.each(["success", "reverted"] as const)("keeps tracking the approval hash through missing receipts until %s", async (status) => {
    client.waitForTransactionReceipt
        .mockRejectedValueOnce(new TransactionReceiptNotFoundError({ hash }))
        .mockRejectedValueOnce(new TransactionNotFoundError({ hash }))
        .mockRejectedValueOnce(new WaitForTransactionReceiptTimeoutError({ hash }))
        .mockResolvedValueOnce({ status, blockNumber: 101n });

    for (let attempt = 0; attempt < 3; attempt++) {
        await expect(waitForEvmApproval(chain, hash)).resolves.toBeNull();
    }
    await expect(waitForEvmApproval(chain, hash)).resolves.toEqual(
        status === "success" ? { status: "confirmed", blockNumber: 101n } : { status: "reverted" },
    );
    expect(client.waitForTransactionReceipt.mock.calls.map(([request]) => request.hash)).toEqual(Array(4).fill(hash));
});

test.each(["repriced", "cancelled"] as const)("handles an approval %s in the wallet", async (reason) => {
    client.waitForTransactionReceipt.mockImplementationOnce(async ({ onReplaced }) => {
        onReplaced({ reason });
        return { status: "success", blockNumber: 101n };
    });
    await expect(waitForEvmApproval(chain, hash)).resolves.toEqual(
        reason === "repriced" ? { status: "confirmed", blockNumber: 101n } : { status: "replaced" },
    );
});

test("refreshes allowance at a block that includes the approval", async () => {
    client.getBlockNumber.mockResolvedValueOnce(100n).mockResolvedValueOnce(102n);
    await expect(getEvmBridgeState(chain, sender, 101n)).rejects.toBeInstanceOf(ApprovalBlockNotReachedError);
    expect(client.readContract).not.toHaveBeenCalledWith(expect.objectContaining({ functionName: "allowance" }));
    await expect(getEvmBridgeState(chain, sender, 101n)).resolves.toMatchObject({ allowance: amount });
    expect(client.readContract).toHaveBeenLastCalledWith(expect.objectContaining({
        functionName: "allowance", args: [sender, vault], blockNumber: 102n,
    }));
});

test("binds the exact minimum and account to the Base Sepolia source", async () => {
    const base: EvmBridgeChain = { ...chain, key: "baseSepolia", chainId: 84532, routeId: 84532 };
    wallet.mockReturnValue({ accounts: [sender], chainId: base.chainId, connector });
    await submitEvmBridge({ ...lock, chain: base }, connector.uid, false, jest.fn());
    expect(get).toHaveBeenCalledWith(expect.anything(), { chainId: 84532 });
    const call = send.mock.calls[0][1];
    expect(call).toMatchObject({ to: bridge, from: sender });
    expect(readWalletChain).toHaveBeenCalledWith(base.chainId);
    expect(decodeFunctionData({ abi: BridgeABI, data: call.data })).toEqual({
        functionName: "lockWithMinimum", args: [amount, recipient, 0n, amount],
    });
});

test("includes the L1 data fee on Base Sepolia", async () => {
    const base: EvmBridgeChain = { ...chain, key: "baseSepolia", chainId: 84532, routeId: 84532 };
    await expect(estimateEvmBridgeFee({ ...lock, chain: base }, vault, false)).resolves.toBe(223n);
});

test("persists the lock nonce before asking the wallet and distinguishes rejection from a lost response", async () => {
    const journal = { prepare: jest.fn(), markSubmitting: jest.fn(), abort: jest.fn() };
    journal.prepare.mockRejectedValueOnce(new Error("IndexedDB unavailable"));
    await expect(submitEvmBridge(lock, connector.uid, false, jest.fn(), journal)).rejects.toThrow(/IndexedDB/);
    expect(send).not.toHaveBeenCalled();

    connect.mockRejectedValueOnce(new Error("Connector unavailable"));
    await expect(submitEvmBridge(lock, connector.uid, false, jest.fn(), journal)).rejects.toThrow(/Connector unavailable/);
    expect(journal.prepare).toHaveBeenCalledTimes(1);

    readWalletChain.mockRejectedValueOnce(new Error("Wallet chain unavailable"));
    await expect(submitEvmBridge(lock, connector.uid, false, jest.fn(), journal)).rejects.toThrow(/Wallet chain unavailable/);
    expect(journal.abort).toHaveBeenCalledTimes(1);
    expect(journal.markSubmitting).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();

    send.mockRejectedValueOnce(new Error("connection lost"));
    await expect(submitEvmBridge(lock, connector.uid, false, jest.fn(), journal)).rejects.toThrow(/connection lost/);
    expect(journal.prepare).toHaveBeenCalledWith(7, 100n);
    expect(journal.prepare.mock.invocationCallOrder[1]).toBeLessThan(send.mock.invocationCallOrder[0]);
    expect(journal.markSubmitting.mock.invocationCallOrder[0]).toBeLessThan(send.mock.invocationCallOrder[0]);
    expect(send).toHaveBeenCalledWith("eth_sendTransaction", expect.objectContaining({ nonce: "0x7" }));
    expect(journal.abort).toHaveBeenCalledTimes(1);

    send.mockRejectedValueOnce(new UserRejectedRequestError(new Error("User declined")));
    await expect(submitEvmBridge(lock, connector.uid, false, jest.fn(), journal)).rejects.toThrow(/declined in your wallet/);
    expect(journal.abort).toHaveBeenCalledTimes(2);
});

test("releases a Lock only when the wallet returns a definitive rejection code", async () => {
    const journal = { prepare: jest.fn(), markSubmitting: jest.fn(), abort: jest.fn() };
    send.mockRejectedValueOnce({ code: -32002, message: "Request already pending" });
    await expect(submitEvmBridge(lock, connector.uid, false, jest.fn(), journal)).rejects.toThrow();
    expect(journal.abort).not.toHaveBeenCalled();

    send.mockRejectedValueOnce({ code: 4001, message: "User rejected the request" });
    await expect(submitEvmBridge(lock, connector.uid, false, jest.fn(), journal)).rejects.toThrow(/declined in your wallet/);
    expect(journal.abort).toHaveBeenCalledTimes(1);
});

test("accepts a recovery hash only from the recorded sender and nonce on the source chain", async () => {
    const item = { sender, evmNonce: 7 } as BridgeTransfer;
    client.getTransaction.mockResolvedValueOnce({ from: sender, nonce: 8 })
        .mockResolvedValueOnce({ from: recipient, nonce: 7 })
        .mockResolvedValueOnce({ from: sender, nonce: 7 });
    await expect(verifyEvmRecoveryHash(chain, item, replacement)).rejects.toThrow(/account and nonce/);
    await expect(verifyEvmRecoveryHash(chain, item, replacement)).rejects.toThrow(/account and nonce/);
    await expect(verifyEvmRecoveryHash(chain, item, replacement)).resolves.toBe(replacement);
    expect(get).toHaveBeenCalledWith(expect.anything(), { chainId: chain.chainId });
    expect(client.getTransaction).toHaveBeenCalledWith({ hash: replacement });
});

test("requests cancellation at the journaled nonce and refuses an already used nonce", async () => {
    const item = { sender, evmNonce: 7 } as BridgeTransfer;
    await expect(cancelEvmBridgeLock(chain, item, connector.uid)).resolves.toBe(hash);
    expect(send).toHaveBeenCalledWith("eth_sendTransaction", expect.objectContaining({
        nonce: "0x7", from: sender, to: sender, value: "0x0",
    }));
    send.mockClear();
    client.getTransactionCount.mockResolvedValueOnce(8);
    await expect(cancelEvmBridgeLock(chain, item, connector.uid)).rejects.toThrow(/already used/);
    expect(send).not.toHaveBeenCalled();
});

test("finds a mined cancellation by sender and nonce after the original hash disappears", async () => {
    const transfer = {
        txId: hash, amount: amount.toString(), recipient, sender, evmNonce: 7, evmStartBlock: "100",
    } as BridgeTransfer;
    client.getTransactionReceipt
        .mockRejectedValueOnce(new TransactionReceiptNotFoundError({ hash }))
        .mockResolvedValueOnce({ status: "success", transactionHash: replacement });
    client.getBlock.mockImplementation(async ({ blockTag }) => blockTag
        ? { number: 106n }
        : { transactions: [{ from: sender, nonce: 7, hash: replacement }] });
    client.getTransactionCount.mockImplementation(async ({ blockNumber }) => blockNumber < 103n ? 7 : 8);
    client.getTransaction.mockResolvedValueOnce({ to: sender, from: sender, input: "0x" });
    await expect(getEvmLockStatus(chain, 0, transfer)).resolves.toMatchObject({
        status: "source-failed", txId: replacement,
    });
    expect(client.getBlock).toHaveBeenCalledWith({ blockNumber: 103n, includeTransactions: true });
});

test("does not submit after the connector or selection changes", async () => {
    wallet.mockReturnValueOnce({ accounts: [sender], chainId: chain.chainId, connector: { uid: "different" } });
    await expect(submitEvmBridge(lock, connector.uid, false, jest.fn())).rejects.toThrow(/changed/);
    await expect(submitEvmBridge(lock, connector.uid, false, () => {
        throw new Error("Changed selection");
    })).rejects.toThrow("Changed selection");
    expect(send).not.toHaveBeenCalled();
});

test("leaves a receipt above the safe head pending and still looks for its replacement", async () => {
    const transfer = { txId: hash, amount: amount.toString(), recipient, sender, evmNonce: 7, evmStartBlock: "100" } as BridgeTransfer;
    client.getBlock.mockResolvedValue({ number: 101n });
    client.getTransactionReceipt.mockResolvedValueOnce({ status: "success", transactionHash: hash, blockNumber: 102n });
    await expect(getEvmLockStatus(chain, 0, transfer)).resolves.toBeUndefined();
    expect(client.getTransaction).not.toHaveBeenCalled();
    client.getTransactionReceipt.mockRejectedValueOnce(new TransactionReceiptNotFoundError({ hash }));
    await expect(getEvmLockStatus(chain, 0, transfer)).resolves.toBeUndefined();
    expect(client.getTransactionCount).toHaveBeenCalledWith({ address: sender, blockNumber: 101n });
});

test("checks receipt success and the submitted calldata for replacements", async () => {
    await submitEvmBridge(lock, connector.uid, false, jest.fn());
    const call = send.mock.calls[0][1];
    const transfer = { txId: hash, amount: amount.toString(), recipient, sender } as BridgeTransfer;
    const guid = `0x${"77".repeat(32)}` as const;
    const locked = {
        address: bridge,
        data: encodeAbiParameters(
            [{ type: "string" }, { type: "uint256" }, { type: "uint256" }],
            [recipient, amount, amount],
        ),
        topics: encodeEventTopics({
            abi: BridgeABI, eventName: "Locked", args: { user: sender, guid, destinationChainId: 0n },
        }),
    };
    client.waitForTransactionReceipt.mockResolvedValue({
        status: "success", transactionHash: replacement, blockNumber: 101n, logs: [locked],
    });
    client.getTransaction.mockResolvedValueOnce({ to: bridge, from: sender, input: call.data });
    await expect(getEvmLockStatus(chain, 0, transfer)).resolves.toEqual({
        status: "source-confirmed", txId: replacement, bridgeGuid: guid,
    });
    client.getTransaction.mockResolvedValueOnce({ to: sender, from: sender, input: "0x" });
    await expect(getEvmLockStatus(chain, 0, transfer)).resolves.toMatchObject({
        status: "source-failed", txId: replacement,
    });
    client.waitForTransactionReceipt.mockResolvedValueOnce({ status: "reverted", transactionHash: hash, blockNumber: 101n });
    client.getTransaction.mockResolvedValueOnce({ to: bridge, from: sender, input: call.data });
    await expect(getEvmLockStatus(chain, 0, transfer)).resolves.toMatchObject({
        status: "source-failed", txId: hash,
    });
});
