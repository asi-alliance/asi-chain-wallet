import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createElement } from "react";
import type { ReactNode } from "react";
import { ThemeProvider } from "styled-components";
import { EvmWalletConnect } from "components/EvmWalletConnect";
import { lightTheme } from "styles/theme";

const mockConnect = jest.fn();
const account = "0x1111111111111111111111111111111111111111";
const mockConnector = {
    uid: "test", id: "test", name: "Test Wallet", getChainId: async () => 11155111, getAccounts: async () => [account],
};
const mockConfig = {
    state: { current: null as string | null, connections: new Map() },
    subscribe: () => () => {},
};

jest.mock("wagmi", () => ({
    useConfig: () => mockConfig,
    useConnectors: () => [mockConnector],
}));
jest.mock("wagmi/actions", () => ({
    connect: (...args: unknown[]) => mockConnect(...args),
}));
jest.mock("components/ModalWindow", () => ({
    ModalWindow: ({ isOpen, children }: { isOpen: boolean; children: ReactNode }) => isOpen ? children : null,
}));

test("keeps the wallet chooser disabled if the user returns during a connection request", async () => {
    const client = new QueryClient();
    let finishConnection!: () => void;
    const pending = new Promise<void>((resolve) => { finishConnection = resolve; });
    mockConnect.mockImplementationOnce(async () => {
        await pending;
        const accounts = [account];
        mockConfig.state.connections.set(mockConnector.uid, { accounts, chainId: 11155111 });
        return { accounts };
    });
    const mountChooser = () => render(createElement(QueryClientProvider, { client, children:
        createElement(ThemeProvider, { theme: lightTheme, children: createElement(EvmWalletConnect) }),
    }));

    const { unmount } = mountChooser();
    fireEvent.click(screen.getByRole("button", { name: "Connect EVM wallet" }));
    fireEvent.click(screen.getByRole("button", { name: "Test Wallet" }));
    await waitFor(() => expect(mockConnect).toHaveBeenCalledWith(mockConfig, { connector: mockConnector }));
    unmount();
    mountChooser();

    const connectButton = screen.getByRole("button", { name: "Connect EVM wallet" });
    const disabledWhilePending = (connectButton as HTMLButtonElement).disabled;
    await act(async () => finishConnection());
    await waitFor(() => expect(connectButton).toBeEnabled());
    expect(disabledWhilePending).toBe(true);
    expect(mockConnect).toHaveBeenCalledTimes(1);
    client.clear();
});
