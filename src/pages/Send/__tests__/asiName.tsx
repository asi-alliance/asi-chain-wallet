import { Address, IDeployWatchCallbacks, WalletTypes } from "@asichain/asi-wallet-sdk";
import { configureStore } from "@reduxjs/toolkit";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Provider } from "react-redux";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import authReducer from "store/Auth";
import networkActivityReducer from "store/NetworkActivity";
import walletsReducer from "store/WalletsStore";
import { walletsApi } from "store/WalletsStore/api";
import { ThemeProvider } from "styled-components";
import { lightTheme } from "styles/theme";
import { AsiNameResolutionError, resolveAsiName } from "../../../utils/asiNames";
import { Send } from "../Send";

jest.mock("../../../utils/asiNames", () => ({
    ...jest.requireActual("../../../utils/asiNames"),
    resolveAsiName: jest.fn(),
}));

const mockedResolveAsiName = resolveAsiName as jest.MockedFunction<typeof resolveAsiName>;

const X402_ASI = "11112pDPJE5MXDERDQKLgqhvJBtBfwoFGfucxwHEgMPYdnP5S96Ndt" as Address;
const account = {
    id: "account",
    name: "Sender",
    index: 0,
    address: `1111${"3".repeat(48)}` as Address,
    publicKey: "public-key",
};

const sendButton = () => screen.getByRole("button", { name: "Send" });

const fillDraft = (recipient: string, amount = "2") => {
    fireEvent.change(screen.getByLabelText("Recipient Address"), { target: { value: recipient } });
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: amount } });
};

const renderSend = () => {
    const initial = walletsReducer(undefined, { type: "test/init" });
    const subscribe = jest.fn<void, [IDeployWatchCallbacks]>();
    const walletService = {
        getAvailableBalance: jest.fn().mockResolvedValue("10"),
        getActiveNetwork: () => initial.selectedNetwork,
        getPhloTerms: async () => ({ transferGasReserve: (10n ** BigInt(initial.selectedNetwork.nativeTokenDecimals)).toString() }),
        isWalletUnlocked: () => true,
        transfer: jest.fn().mockResolvedValue({ deployId: "first-deploy", subscribe }),
    };
    const store = configureStore({
        reducer: {
            walletsStore: walletsReducer,
            walletsApi: walletsApi.reducer,
            auth: authReducer,
            networkActivity: networkActivityReducer,
        },
        preloadedState: {
            walletsStore: {
                ...initial,
                selectedAccountId: account.id,
                wallets: [{
                    id: "wallet",
                    signerId: "signer",
                    isUnlocked: true,
                    type: WalletTypes.HD,
                    accounts: [account],
                }],
            },
        },
        middleware: (defaults) => defaults({ thunk: { extraArgument: { walletService } } })
            .concat(walletsApi.middleware),
    });
    const view = render(
        <Provider store={store}>
            <ThemeProvider theme={lightTheme}>
                <MemoryRouter initialEntries={["/send"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
                    <Routes>
                        <Route path="/send" element={<Send />} />
                        <Route path="/history" element={<Link to="/send">Back to Send</Link>} />
                    </Routes>
                </MemoryRouter>
            </ThemeProvider>
        </Provider>,
    );

    return {
        store,
        subscribe,
        walletService,
        dispose: () => {
            view.unmount();
            store.dispatch(walletsApi.util.resetApiState());
        },
    };
};

afterEach(() => mockedResolveAsiName.mockReset());

test("sends to the ASI Chain address a .asi name resolves to", async () => {
    mockedResolveAsiName.mockResolvedValue({
        name: "x402.asi",
        ethAddress: "0x0104c88Ea4f55c26df89F5cd3eC62F3C8288D69b",
        asiAddress: X402_ASI,
    });
    const { walletService, dispose } = renderSend();
    try {
        fillDraft("X402.asi");
        expect(screen.queryByText(/Invalid recipient address/)).not.toBeInTheDocument();
        await waitFor(() => expect(sendButton()).toBeEnabled());

        fireEvent.click(sendButton());
        const confirm = await screen.findByRole("button", { name: "Confirm & Send" });
        expect(mockedResolveAsiName).toHaveBeenCalledWith("X402.asi");
        expect(screen.getByText("To Name:")).toBeInTheDocument();
        expect(screen.getByText("x402.asi")).toBeInTheDocument();
        expect(screen.getByText(X402_ASI)).toBeInTheDocument();

        fireEvent.click(confirm);
        await screen.findByText("Deploy ID: first-deploy");
        expect(walletService.transfer).toHaveBeenCalledWith(
            expect.objectContaining({ to: X402_ASI }),
            undefined,
        );
    } finally {
        dispose();
    }
});

test("refuses to send when the .asi name cannot be used", async () => {
    mockedResolveAsiName.mockRejectedValue(
        new AsiNameResolutionError("safe.asi points to a smart contract wallet, which has no key on ASI Chain. Ask the recipient for their ASI Chain address."),
    );
    const { walletService, dispose } = renderSend();
    try {
        fillDraft("safe.asi");
        await waitFor(() => expect(sendButton()).toBeEnabled());

        fireEvent.click(sendButton());
        expect(await screen.findByText(/points to a smart contract wallet/)).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Confirm & Send" })).not.toBeInTheDocument();
        expect(walletService.transfer).not.toHaveBeenCalled();
    } finally {
        dispose();
    }
});

test("refuses a .asi name that resolves to the sending account", async () => {
    mockedResolveAsiName.mockResolvedValue({
        name: "me.asi",
        ethAddress: "0x0104c88Ea4f55c26df89F5cd3eC62F3C8288D69b",
        asiAddress: account.address,
    });
    const { walletService, dispose } = renderSend();
    try {
        fillDraft("me.asi");
        await waitFor(() => expect(sendButton()).toBeEnabled());

        fireEvent.click(sendButton());
        expect(await screen.findByText(/me\.asi: Cannot send to the same address/)).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Confirm & Send" })).not.toBeInTheDocument();
        expect(walletService.transfer).not.toHaveBeenCalled();
    } finally {
        dispose();
    }
});

test("drops a resolution that finishes after the recipient was edited", async () => {
    let finish!: (value: Awaited<ReturnType<typeof resolveAsiName>>) => void;
    mockedResolveAsiName.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const { walletService, dispose } = renderSend();
    try {
        fillDraft("x402.asi");
        await waitFor(() => expect(sendButton()).toBeEnabled());
        fireEvent.click(sendButton());
        await waitFor(() => expect(mockedResolveAsiName).toHaveBeenCalled());

        fireEvent.change(screen.getByLabelText("Recipient Address"), { target: { value: "other.asi" } });
        finish({ name: "x402.asi", ethAddress: "0x0104c88Ea4f55c26df89F5cd3eC62F3C8288D69b", asiAddress: X402_ASI });
        await waitFor(() => expect(sendButton()).toBeEnabled());
        expect(screen.queryByRole("button", { name: "Confirm & Send" })).not.toBeInTheDocument();
        expect(walletService.transfer).not.toHaveBeenCalled();
    } finally {
        dispose();
    }
});
