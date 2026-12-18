import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { walletsApi } from "store/WalletsStore/api";
import { configureStore } from "@reduxjs/toolkit";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createElement } from "react";
import { Provider } from "react-redux";
import { ThemeProvider } from "styled-components";
import { EvmProvider } from "components/EvmProvider";
import { Bridge } from "pages/Bridge/Bridge";
import networkActivityReducer, { networkOperationFinished, networkOperationStarted } from "store/NetworkActivity";
import { lightTheme } from "styles/theme";
import { newBridgeTransfer, readPendingBridgeSource } from "./activity";
import type { BridgeTransfer } from "./activity";
import { loadBridgeConfig } from "./api";
import { ApprovalBlockNotReachedError, cancelEvmBridgeLock, getEvmBridgeState, submitEvmBridge, waitForEvmApproval } from "./evm";
import { bridgeDeploymentForNetwork } from "./routes";
import type { BridgeRoute } from "./routes";
import * as evmWalletConnection from "./evmWalletConnection";
import { connectEvmWallet, disconnectEvmWallet } from "./evmWalletConnection";
import type { Config, Connector } from "wagmi";

jest.mock("wagmi", () => ({
    WagmiProvider: ({ children, reconnectOnMount }: { children: unknown; reconnectOnMount: boolean }) => {
        mockReconnectOnMount(reconnectOnMount);
        return children;
    },
    useConfig: () => mockConfig,
}));
jest.mock("wagmi/actions", () => ({
    connect: async (_config: unknown, { connector }: { connector: typeof mockEvmConnector }) => {
        const accounts = [evmAddress];
        mockConfig.state = {
            ...mockConfig.state,
            status: "connected",
            current: connector.uid,
            connections: new Map(mockConfig.state.connections).set(connector.uid, { connector, accounts, chainId: 11155111 }),
        };
        mockConnectionListeners.forEach((listener) => listener());
        return { accounts };
    },
}));
jest.mock("wagmiConfig", () => ({ wagmiConfig: {} }));
jest.mock("react-router-dom", () => ({ useNavigate: () => jest.fn() }));
jest.mock("store/hooks", () => ({ useAppDispatch: jest.requireActual("react-redux").useDispatch }));
jest.mock("store/WalletsStore", () => ({
    selectActiveWallet: () => ({ id: "wallet" }),
    selectSelectedAccount: () => ({ id: "account", address: "1111recipient" }),
    selectSelectedNetwork: () => ({ id: "testnet", validatorUrl: "validator", observerUrl: "observer" }),
    selectSelectedNetworkRevision: () => 0,
}));
jest.mock("store/WalletsStore/api", () => ({ ...jest.requireActual("store/WalletsStore/api"), useGetBalanceQuery: () => ({}) }));
jest.mock("store/WalletsStore/thunks", () => ({ bridgeLock: jest.fn(), readAsiTerms: () => async () => ({ fee: 1n, shardId: "root" }) }));
jest.mock("hooks", () => ({ useWalletSessionAction: () => ({ passwordPrompt: {} }) }));
jest.mock("hooks/useBridgeActivity", () => ({ useBridgeActivity: () => ({
    transfers: mockTransfers, pendingEvm: mockPendingEvm, hasPendingEvmSource: mockPendingEvm.length > 0,
    refetch: mockRefetchActivity,
}) }));
jest.mock("@asichain/asi-wallet-sdk", () => ({
    ...jest.requireActual("@asichain/asi-wallet-sdk"),
    isAddress: () => true,
    fromAtomicAmount: (value: bigint) => value.toString(),
    toExactAtomicAmount: (value: string) => BigInt(value) * 10n ** 18n,
}));
jest.mock("components", () => ({
    ...jest.requireActual("components/Button"),
    ...jest.requireActual("components/Card"),
    ...jest.requireActual("components/Input"),
    PasswordModal: () => null,
    TransactionConfirmationModal: () => null,
}));
jest.mock("components/BridgeWalletSelector", () => ({ ASIWalletSection: () => null }));
jest.mock("components/EvmWalletConnect", () => ({ EvmWalletConnect: () => "Connect EVM wallet" }));
jest.mock("components/NetworkSelector", () => ({ NetworkSelector: () => null }));
jest.mock("components/Select", () => ({ Select: () => null }));
jest.mock("components/CopyButton", () => () => null);
jest.mock("./routes", () => ({
    ...jest.requireActual("./routes"),
    asiNetworkMatches: () => true,
    bridgeDeploymentForNetwork: jest.fn(),
    bridgeWritesEnabled: true,
    configuredBridgeNetworkIds: ["testnet"],
}));
jest.mock("./api", () => ({ getApiRoute: jest.fn(), loadBridgeConfig: jest.fn(), validateBridgeQuote: jest.fn() }));
jest.mock("./asi", () => ({ asiDeployTerms: () => ({ fee: 1n, shardId: "root" }) }));
jest.mock("./activity", () => ({
    ...jest.requireActual("./activity"),
    bridgeSourceKey: () => "sepolia-sender",
    readPendingBridgeSource: jest.fn(),
    requireClearBridgeSource: jest.fn(),
    withBridgeSourceLock: async (_key: string, action: () => Promise<unknown>) => {
        lockHeld = true;
        try {
            return await action();
        } finally {
            lockHeld = false;
        }
    },
}));
jest.mock("./evm", () => ({
    ApprovalBlockNotReachedError: class extends Error {},
    EVM_APPROVAL_WAIT_MS: 30_000,
    cancelEvmBridgeLock: jest.fn(),
    getEvmBridgeState: jest.fn(),
    submitEvmBridge: jest.fn(),
    waitForEvmApproval: jest.fn(),
    estimateEvmBridgeFee: async () => 1n,
}));

const hash = `0x${"55".repeat(32)}`;
const route: BridgeRoute = {
    id: "sepolia:asi", environment: "public-testnet", apiBase: "/bridge-api",
    source: {
        key: "sepolia", kind: "evm", label: "Sepolia", chainId: 11155111, routeId: 11155111, decimals: 18,
        bridge: "0x2222222222222222222222222222222222222222", token: "0x3333333333333333333333333333333333333333",
        txUrl: (id) => `https://sepolia.etherscan.io/tx/${id}`,
    },
    destination: {
        key: "asi", kind: "asi", label: "ASI Testnet", routeId: 0, decimals: 18, networkId: "testnet",
        shardId: "root", minPhloPrice: 100n, bridgeUri: "rho:id:fixture",
    },
};

let queryClient: QueryClient;
const getNodeStatus = jest.fn(async () => ({ connected: true }));
const createTestStore = () => configureStore({
    reducer: { networkActivity: networkActivityReducer, walletsApi: walletsApi.reducer },
    middleware: (defaults) => defaults({ thunk: { extraArgument: { walletService: { getNodeStatus } } } })
        .concat(walletsApi.middleware),
});
let store: ReturnType<typeof createTestStore>;
let allowance: bigint;
let lockHeld: boolean;
const evmAddress = "0x1111111111111111111111111111111111111111";
const otherAddress = "0x5555555555555555555555555555555555555555";
let mockTransfers: BridgeTransfer[];
let mockPendingEvm: BridgeTransfer[];
const mockRefetchActivity = jest.fn();
const mockEvmConnector = {
    uid: "wallet", id: "wallet", getChainId: async () => 11155111, getAccounts: async () => [evmAddress],
};
const otherEvmConnector = {
    uid: "other-wallet", id: "other-wallet", getChainId: async () => 11155111, getAccounts: async () => [otherAddress],
};
const mockReconnectOnMount = jest.fn();
const mockConnectionListeners = new Set<() => void>();
type TestWalletState = {
    status: string;
    current: string | null;
    connections: Map<string, { connector: typeof mockEvmConnector; accounts: string[]; chainId: number }>;
};
const mockConfig = {
    chains: [{ id: 11155111 }],
    state: {
        status: "connected",
        current: null,
        connections: new Map(),
    } as TestWalletState,
    subscribe: <T,>(selector: (state: TestWalletState) => T, listener: (value: T) => void) => {
        let previous = selector(mockConfig.state);
        const notify = () => {
            const value = selector(mockConfig.state);
            if (Object.is(value, previous)) return;
            previous = value;
            listener(value);
        };
        mockConnectionListeners.add(notify);
        return () => { mockConnectionListeners.delete(notify); };
    },
};
const selectOtherWallet = () => {
    mockConfig.state = {
        ...mockConfig.state,
        current: otherEvmConnector.uid,
        connections: new Map(mockConfig.state.connections).set(otherEvmConnector.uid, {
            connector: otherEvmConnector, accounts: [otherAddress], chainId: 84532,
        }),
    };
    mockConnectionListeners.forEach((listener) => listener());
};

beforeEach(async () => {
    jest.useFakeTimers();
    queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
    getNodeStatus.mockResolvedValue({ connected: true });
    store = createTestStore();
    allowance = 0n;
    lockHeld = false;
    mockConfig.state.current = null;
    mockConfig.state.connections.clear();
    await connectEvmWallet(mockConfig as unknown as Config, mockEvmConnector as unknown as Connector);
    mockTransfers = [];
    mockPendingEvm = [];
    (bridgeDeploymentForNetwork as jest.Mock).mockReturnValue({
        environment: route.environment, apiBase: route.apiBase, routes: [route],
    });
    (loadBridgeConfig as jest.Mock).mockResolvedValue({});
    (getEvmBridgeState as jest.Mock).mockImplementation(async () => ({
        vault: "0x4444444444444444444444444444444444444444",
        gasBalance: 100n,
        balance: 10n ** 19n,
        allowance,
    }));
    (submitEvmBridge as jest.Mock).mockResolvedValue(hash);
    (waitForEvmApproval as jest.Mock).mockResolvedValue(null);

});

afterEach(() => {
    queryClient.clear();
    onlineManager.setOnline(true);
    jest.useRealTimers();
});

function bridgeView() {
    const themedBridge = createElement(ThemeProvider, { theme: lightTheme, children:
        createElement(QueryClientProvider, { client: queryClient }, createElement(EvmProvider, null, createElement(Bridge))),
    });
    return createElement(Provider, { store, children: themedBridge });
}

function renderBridge() {
    return render(bridgeView());
}

async function clickApprove() {
    fireEvent.change(await screen.findByLabelText("Amount"), { target: { value: "1" } });
    const approve = screen.getByRole("button", { name: "Approve ASI" });
    await waitFor(() => expect(approve).toBeEnabled());
    fireEvent.click(approve);
}

async function startApproval() {
    renderBridge();
    await clickApprove();
    await waitFor(() => expect(waitForEvmApproval).toHaveBeenCalledWith(route.source, hash));
}

test("disconnects the active EVM wallet even when bridge routes are unavailable", async () => {
    (bridgeDeploymentForNetwork as jest.Mock).mockReturnValue(undefined);
    const { unmount } = renderBridge();
    fireEvent.click(screen.getByRole("button", { name: "Disconnect EVM wallet" }));
    expect(screen.queryByRole("button", { name: "Disconnect EVM wallet" })).toBeNull();

    unmount();
    (bridgeDeploymentForNetwork as jest.Mock).mockReturnValue({
        environment: route.environment, apiBase: route.apiBase, routes: [route],
    });
    renderBridge();
    expect(await screen.findByText("Connect EVM wallet")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Disconnect EVM wallet" })).toBeNull();
});

test("disconnects offline and ignores other wallet connections after returning to the bridge", () => {
    onlineManager.setOnline(false);
    const { unmount } = renderBridge();
    expect(mockReconnectOnMount).toHaveBeenLastCalledWith(false);

    fireEvent.click(screen.getByRole("button", { name: "Disconnect EVM wallet" }));
    expect(screen.getByText("Connect EVM wallet")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Disconnect EVM wallet" })).toBeNull();

    act(selectOtherWallet);
    unmount();
    renderBridge();
    expect(mockReconnectOnMount).toHaveBeenLastCalledWith(false);
    expect(screen.getByText("Connect EVM wallet")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Disconnect EVM wallet" })).toBeNull();
    expect(mockConfig.state.connections.size).toBe(2);
});

test("keeps the selected wallet while moving between app screens", () => {
    const { unmount } = renderBridge();
    expect(screen.getByRole("button", { name: "Disconnect EVM wallet" })).toBeEnabled();
    unmount();
    renderBridge();
    expect(screen.getByRole("button", { name: "Disconnect EVM wallet" })).toBeEnabled();
});

test("waits for a manual network change on the chosen wallet before approval", async () => {
    const original = mockConfig.state.connections.get(mockEvmConnector.uid)!;
    original.chainId = 84532;
    renderBridge();
    act(selectOtherWallet);

    expect(await screen.findByText("Switch to Sepolia in your EVM wallet to continue.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Switch to Sepolia" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "1" } });
    expect(screen.getByRole("button", { name: "Approve ASI" })).toBeDisabled();
    act(() => {
        mockConfig.state = {
            ...mockConfig.state,
            connections: new Map(mockConfig.state.connections).set(mockEvmConnector.uid, { ...original, chainId: 11155111 }),
        };
        mockConnectionListeners.forEach((listener) => listener());
    });
    await clickApprove();
    await waitFor(() => expect(submitEvmBridge).toHaveBeenCalledWith(
        expect.objectContaining({ sender: evmAddress }), mockEvmConnector.uid, true, expect.any(Function), undefined,
    ));
    await act(async () => { jest.advanceTimersByTime(30_000); });
});

test("keeps disconnect disabled when returning during an EVM approval request", async () => {
    let rejectApproval!: (reason: Error) => void;
    (submitEvmBridge as jest.Mock).mockReturnValueOnce(new Promise((_, reject) => { rejectApproval = reject; }));
    const { unmount } = renderBridge();
    await clickApprove();
    await waitFor(() => expect(submitEvmBridge).toHaveBeenCalled());
    expect(store.getState().networkActivity.isOperationPending).toBe(true);

    unmount();
    mockPendingEvm = [newBridgeTransfer(route, "1111recipient", 7n, evmAddress, "1111recipient", hash)];
    renderBridge();
    const disconnectButton = screen.getByRole("button", { name: "Disconnect EVM wallet" });
    expect(disconnectButton).toBeDisabled();
    expect(await screen.findByText(/7 ASI · Waiting for network confirmation/)).toBeVisible();
    await act(async () => rejectApproval(new Error("Approval declined.")));
    await waitFor(() => expect(disconnectButton).toBeEnabled());
});

test("unlocks navigation when the approval hash arrives and keeps the Bridge guard across screens", async () => {
    const { unmount } = renderBridge();
    await clickApprove();
    await waitFor(() => expect(waitForEvmApproval).toHaveBeenCalledWith(route.source, hash));
    expect(store.getState().networkActivity.isOperationPending).toBe(false);

    unmount();
    renderBridge();
    expect(screen.getByRole("button", { name: "Disconnect EVM wallet" })).toBeDisabled();
    expect(await screen.findByText("Waiting for approval on Sepolia")).toBeInTheDocument();

    act(() => store.dispatch(networkOperationStarted()));
    await act(async () => { jest.advanceTimersByTime(30_000); });
    expect(store.getState().networkActivity.isOperationPending).toBe(true);
    act(() => store.dispatch(networkOperationFinished()));
    expect(screen.getByRole("button", { name: "Disconnect EVM wallet" })).toBeEnabled();
});

test("offers wallet connection and cancellation for a recorded transfer when Bridge API is unavailable", async () => {
    disconnectEvmWallet();
    mockConfig.state = { ...mockConfig.state, status: "disconnected", current: null, connections: new Map() };
    const selectionOnLoad = jest.spyOn(evmWalletConnection, "getEvmWalletSelection").mockReturnValue(undefined);
    const transfer = {
        ...newBridgeTransfer(route, "1111recipient", 1n, evmAddress, "1111recipient", hash),
        evmNonce: 1,
    };
    mockTransfers = [transfer];
    (loadBridgeConfig as jest.Mock).mockRejectedValueOnce(new Error("Bridge API unavailable"));
    (readPendingBridgeSource as jest.Mock).mockResolvedValueOnce([transfer]);
    (cancelEvmBridgeLock as jest.Mock).mockResolvedValueOnce(hash);

    try {
        renderBridge();
        expect(await screen.findByText(/Bridge configuration is temporarily unavailable/)).toBeInTheDocument();
        expect(screen.getByText("Connect EVM wallet")).toBeInTheDocument();
        expect(screen.getByText(/Use the sending account on Sepolia/)).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Request EVM cancellation" })).toBeNull();
    } finally {
        selectionOnLoad.mockRestore();
    }

    await act(async () => {
        await connectEvmWallet(mockConfig as unknown as Config, mockEvmConnector as unknown as Connector);
    });
    fireEvent.click(await screen.findByRole("button", { name: "Request EVM cancellation" }));
    await waitFor(() => expect(cancelEvmBridgeLock).toHaveBeenCalledWith(
        expect.objectContaining({ chainId: 11155111 }), transfer, mockEvmConnector.uid,
    ));
});

test("blocks wallet disconnect while a replacement transaction awaits the wallet", async () => {
    const transfer = {
        ...newBridgeTransfer(route, "1111recipient", 1n, evmAddress, "1111recipient", hash),
        evmNonce: 1,
    };
    mockTransfers = [transfer];
    (readPendingBridgeSource as jest.Mock).mockResolvedValue([transfer]);
    let resolveCancellation!: (hash: string) => void;
    (cancelEvmBridgeLock as jest.Mock).mockReturnValueOnce(new Promise<string>((resolve) => {
        resolveCancellation = resolve;
    }));
    const { unmount } = renderBridge();
    fireEvent.click(await screen.findByRole("button", { name: "Request EVM cancellation" }));
    await waitFor(() => expect(cancelEvmBridgeLock).toHaveBeenCalledWith(expect.any(Object), transfer, mockEvmConnector.uid));
    expect(screen.getByRole("button", { name: "Disconnect EVM wallet" })).toBeDisabled();

    unmount();
    renderBridge();
    const disconnectButton = screen.getByRole("button", { name: "Disconnect EVM wallet" });
    expect(disconnectButton).toBeDisabled();
    await act(async () => resolveCancellation(hash));
    await waitFor(() => expect(disconnectButton).toBeEnabled());
});

test("shows recovery and the cancellation fee next to a Lock blocked by a saved attempt", async () => {
    allowance = 7n * 10n ** 18n;
    const transfer: BridgeTransfer = {
        ...newBridgeTransfer(route, "1111recipient", allowance, evmAddress, "1111recipient", hash),
        id: "sepolia:lock-attempt", txId: "", evmNonce: 7, status: "unknown",
    };
    mockPendingEvm = [transfer];
    mockTransfers = [transfer];
    const { rerender } = renderBridge();
    const amount = await screen.findByLabelText("Amount");
    fireEvent.change(amount, { target: { value: "5" } });
    const lock = await screen.findByRole("button", { name: "Lock on Sepolia" });
    expect(lock).toBeDisabled();
    expect(lock).toHaveAccessibleDescription(/Wallet submission status is unknown/);
    const recovery = within(screen.getByRole("region", { name: "Lock recovery" }));
    fireEvent.click(recovery.getByRole("button", { name: "Check Lock status" }));
    expect(mockRefetchActivity).toHaveBeenCalledTimes(1);
    fireEvent.click(recovery.getByText("Recovery options"));
    expect(recovery.getByText(/costs a network fee in ETH on Sepolia/)).toBeVisible();
    expect(recovery.getByRole("button", { name: "Request EVM cancellation" })).toBeEnabled();
    expect(screen.getAllByLabelText("Lock or replacement transaction hash")).toHaveLength(1);
    expect(cancelEvmBridgeLock).not.toHaveBeenCalled();

    (readPendingBridgeSource as jest.Mock).mockResolvedValueOnce([transfer]);
    (cancelEvmBridgeLock as jest.Mock).mockResolvedValueOnce(hash);
    fireEvent.click(recovery.getByRole("button", { name: "Request EVM cancellation" }));
    expect(await recovery.findByRole("link", { name: hash })).toBeVisible();

    mockPendingEvm = [];
    rerender(bridgeView());
    expect(screen.queryByRole("region", { name: "Lock recovery" })).toBeNull();
    expect(screen.getByRole("link", { name: hash })).toBeVisible();

    mockTransfers = [{ ...transfer, status: "source-failed" }];
    rerender(bridgeView());
    await waitFor(() => expect(lock).toBeEnabled());
    expect(amount).toHaveValue("5");
});

test("shows the amount and transaction link for a blocking Lock with no saved nonce", async () => {
    allowance = 7n * 10n ** 18n;
    mockPendingEvm = [newBridgeTransfer(route, "1111recipient", 7n, evmAddress, "1111recipient", hash)];
    renderBridge();
    fireEvent.change(await screen.findByLabelText("Amount"), { target: { value: "5" } });
    expect(await screen.findByRole("button", { name: "Lock on Sepolia" })).toBeDisabled();

    const recovery = within(screen.getByRole("region", { name: "Lock recovery" }));
    expect(recovery.getByText(/7 ASI · Waiting for network confirmation/)).toBeVisible();
    expect(recovery.getByRole("link", { name: hash })).toHaveAttribute("href", `https://sepolia.etherscan.io/tx/${hash}`);
    expect(recovery.getByRole("button", { name: "Check Lock status" })).toBeEnabled();
    expect(recovery.queryByText("Recovery options")).toBeNull();
});

test("tracks the submitted approval and offers Lock after the allowance refreshes", async () => {
    await startApproval();
    expect(screen.getByText("Waiting for approval on Sepolia")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: hash })).toHaveAttribute("href", `https://sepolia.etherscan.io/tx/${hash}`);
    const pending = screen.getByRole("button", { name: "Approval pending" });
    expect(pending).toBeDisabled();
    fireEvent.click(pending);
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => { jest.advanceTimersByTime(3_000); });
    expect(lockHeld).toBe(true);

    (getEvmBridgeState as jest.Mock).mockRejectedValueOnce(new ApprovalBlockNotReachedError());
    (waitForEvmApproval as jest.Mock).mockResolvedValue({ status: "confirmed", blockNumber: 101n });
    await act(async () => { jest.advanceTimersByTime(3_000); });
    expect(await screen.findByRole("button", { name: "Updating allowance…" })).toBeDisabled();
    expect(screen.queryByRole("alert")).toBeNull();

    allowance = 10n ** 18n;
    await act(async () => { jest.advanceTimersByTime(15_000); });
    const lock = await screen.findByRole("button", { name: "Lock on Sepolia" });
    await waitFor(() => expect(lock).toBeEnabled());
    expect(screen.getByText(/Select Lock on Sepolia to start the transfer/)).toBeInTheDocument();
    expect(screen.queryByText("Waiting for approval on Sepolia")).toBeNull();
    expect(getEvmBridgeState).toHaveBeenLastCalledWith(route.source, expect.any(String), 101n);
    expect(lockHeld).toBe(false);

    (getEvmBridgeState as jest.Mock).mockImplementationOnce(async (_chain, _address, minimumBlock) => {
        if (minimumBlock === 101n) throw new ApprovalBlockNotReachedError();
        return { vault: "0x4444444444444444444444444444444444444444", gasBalance: 100n, balance: 10n ** 19n, allowance: 0n };
    });
    await act(async () => { jest.advanceTimersByTime(15_000); });
    expect(await screen.findByRole("button", { name: "Updating allowance…" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Approve ASI" })).not.toBeInTheDocument();
    await act(async () => { jest.advanceTimersByTime(15_000); });
    await waitFor(() => expect(screen.getByRole("button", { name: "Lock on Sepolia" })).toBeEnabled());
    expect(waitForEvmApproval).toHaveBeenLastCalledWith(route.source, hash);
    expect(submitEvmBridge).toHaveBeenCalledTimes(1);
});

test("releases the submission lock on timeout and keeps tracking the same approval", async () => {
    await startApproval();
    expect(lockHeld).toBe(true);
    expect(screen.getByRole("button", { name: "Disconnect EVM wallet" })).toBeDisabled();
    await act(async () => { jest.advanceTimersByTime(30_000); });
    expect(lockHeld).toBe(false);
    await waitFor(() => expect(screen.getByRole("button", { name: "Disconnect EVM wallet" })).toBeEnabled());
    expect(screen.getByRole("button", { name: "Approval pending" })).toBeDisabled();
    const checks = (waitForEvmApproval as jest.Mock).mock.calls.length;
    await act(async () => { jest.advanceTimersByTime(3_000); });
    expect(waitForEvmApproval).toHaveBeenCalledTimes(checks + 1);
    expect(waitForEvmApproval).toHaveBeenLastCalledWith(route.source, hash);
});

test.each(["keep", "clear"] as const)("explains a reverted approval when users %s the amount", async (action) => {
    await startApproval();
    if (action === "clear") fireEvent.click(screen.getByRole("button", { name: "Clear amount" }));
    (waitForEvmApproval as jest.Mock).mockResolvedValue({ status: "reverted" });
    await act(async () => { jest.advanceTimersByTime(3_000); });
    expect(await screen.findByRole("alert")).toHaveTextContent(/try approving again/);
    if (action === "clear") fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "1" } });
    expect(screen.getByRole("button", { name: "Approve ASI" })).toBeEnabled();
    expect(screen.queryByText("Waiting for approval on Sepolia")).toBeNull();
    expect(submitEvmBridge).toHaveBeenCalledTimes(1);
});

test("shows unexpected allowance errors and retries without submitting another approval", async () => {
    await startApproval();
    const message = "EVM bridge vault or token does not match the configured route.";
    (getEvmBridgeState as jest.Mock).mockRejectedValueOnce(new Error(message));
    (waitForEvmApproval as jest.Mock).mockResolvedValue({ status: "confirmed", blockNumber: 101n });
    await act(async () => { jest.advanceTimersByTime(3_000); });
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(screen.queryByText(/Select Lock on Sepolia/)).not.toBeInTheDocument();
    allowance = 10n ** 18n;
    await act(async () => { jest.advanceTimersByTime(15_000); });
    const lock = await screen.findByRole("button", { name: "Lock on Sepolia" });
    await waitFor(() => expect(lock).toBeEnabled());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(submitEvmBridge).toHaveBeenCalledTimes(1);
});

test("pauses ASI terms while hidden and refreshes once when stale", async () => {
    const hidden = jest.spyOn(document, "hidden", "get").mockReturnValue(true);
    const show = async (value: boolean) => {
        hidden.mockReturnValue(!value);
        await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    };
    try {
        renderBridge();
        await act(async () => { jest.advanceTimersByTime(60_000); });
        expect(getNodeStatus).not.toHaveBeenCalled();
        await show(true);
        expect(getNodeStatus).toHaveBeenCalledTimes(2);
        await show(false);
        await act(async () => { jest.advanceTimersByTime(60_000); });
        await show(true);
        expect(getNodeStatus).toHaveBeenCalledTimes(2);
        await show(false);
        await act(async () => { jest.advanceTimersByTime(250_000); });
        expect(getNodeStatus).toHaveBeenCalledTimes(2);
        await show(true);
        await show(true);
        expect(getNodeStatus).toHaveBeenCalledTimes(4);
    } finally {
        hidden.mockRestore();
    }
});
