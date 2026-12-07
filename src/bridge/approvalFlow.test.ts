import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { ThemeProvider } from "styled-components";
import { Bridge } from "pages/Bridge/Bridge";
import { lightTheme } from "styles/theme";
import { ApprovalBlockNotReachedError, getEvmBridgeState, submitEvmBridge, waitForEvmApproval } from "./evm";
import { bridgeDeploymentForNetwork } from "./routes";
import type { BridgeRoute } from "./routes";

jest.mock("wagmi", () => ({
    useAccount: () => ({
        address: "0x1111111111111111111111111111111111111111",
        chainId: 11155111,
        connector: { uid: "wallet" },
    }),
    useSwitchChain: () => ({}),
}));
jest.mock("react-redux", () => ({ useSelector: (selector: () => unknown) => selector() }));
jest.mock("react-router-dom", () => ({ useNavigate: () => jest.fn() }));
jest.mock("store/hooks", () => ({ useAppDispatch: () => jest.fn() }));
jest.mock("store/WalletsStore", () => ({
    selectActiveWallet: () => ({ id: "wallet" }),
    selectSelectedAccount: () => ({ id: "account", address: "1111recipient" }),
    selectSelectedNetwork: () => ({ id: "testnet" }),
    selectSelectedNetworkRevision: () => 0,
}));
jest.mock("store/WalletsStore/api", () => ({ useGetBalanceQuery: () => ({}) }));
jest.mock("store/WalletsStore/thunks", () => ({ bridgeLock: jest.fn() }));
jest.mock("hooks", () => ({ useWalletSessionAction: () => ({ passwordPrompt: {} }) }));
jest.mock("hooks/useBridgeActivity", () => ({ useBridgeActivity: () => ({ transfers: [], pendingEvm: [] }) }));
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
jest.mock("components/EvmWalletConnect", () => ({ EvmWalletConnect: () => null }));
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
jest.mock("./api", () => ({ getApiRoute: jest.fn(), loadBridgeConfig: async () => ({}), validateBridgeQuote: jest.fn() }));
jest.mock("./asi", () => ({ getAsiDeployTerms: async () => ({ fee: 1n, shardId: "root" }) }));
jest.mock("./activity", () => ({
    bridgeSourceKey: () => "sepolia-sender",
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
let allowance: bigint;
let lockHeld: boolean;

beforeEach(() => {
    jest.useFakeTimers();
    queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
    allowance = 0n;
    lockHeld = false;
    (bridgeDeploymentForNetwork as jest.Mock).mockReturnValue({
        environment: route.environment, apiBase: route.apiBase, routes: [route],
    });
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
    jest.useRealTimers();
});

async function startApproval() {
    render(createElement(ThemeProvider, { theme: lightTheme, children:
        createElement(QueryClientProvider, { client: queryClient }, createElement(Bridge)),
    }));
    fireEvent.change(await screen.findByLabelText("Amount"), { target: { value: "1" } });
    const approve = screen.getByRole("button", { name: "Approve ASI" });
    await waitFor(() => expect(approve).toBeEnabled());
    fireEvent.click(approve);
    await waitFor(() => expect(waitForEvmApproval).toHaveBeenCalledWith(route.source, hash));
}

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
    await act(async () => { jest.advanceTimersByTime(30_000); });
    expect(lockHeld).toBe(false);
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
