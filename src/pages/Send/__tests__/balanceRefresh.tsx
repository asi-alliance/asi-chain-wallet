import { Address, IDeployWatchCallbacks, WalletTypes } from "@asichain/asi-wallet-sdk";
import { configureStore } from "@reduxjs/toolkit";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Provider } from "react-redux";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import authReducer from "store/Auth";
import networkActivityReducer from "store/NetworkActivity";
import walletsReducer from "store/WalletsStore";
import { walletReadLifecycle } from "store/WalletsStore/middleware";
import { walletsApi } from "store/WalletsStore/api";
import { ThemeProvider } from "styled-components";
import { lightTheme } from "styles/theme";
import { Send } from "../Send";

const recipient = `1111${"2".repeat(48)}`;
const account = {
    id: "account",
    name: "Sender",
    index: 0,
    address: `1111${"3".repeat(48)}` as Address,
    publicKey: "public-key",
};

const deferBalance = () => {
    let resolve!: (balance: string) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<string>((resolveBalance, rejectBalance) => {
        resolve = resolveBalance;
        reject = rejectBalance;
    });
    return { promise, resolve, reject };
};

const sendButton = () => screen.getByRole("button", { name: "Send" });
const maxButton = () => screen.getByRole("button", { name: "Max" });
const refreshButton = () => screen.getByRole("button", { name: "Refresh balance, Sender" });

const fillDraft = (amount: string) => {
    fireEvent.change(screen.getByLabelText("Recipient Address"), { target: { value: recipient } });
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: amount } });
};

const submitDraft = async (deployId = "first-deploy") => {
    fireEvent.click(sendButton());
    fireEvent.click(await screen.findByRole("button", { name: "Confirm & Send" }));
    await screen.findByText(`Deploy ID: ${deployId}`);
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
            .concat(walletReadLifecycle, walletsApi.middleware),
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

test("explains the ASI Chain prefix for an unrecognized recipient", async () => {
    const { dispose } = renderSend();
    try {
        fillDraft("1");
        await waitFor(() => expect(sendButton()).toBeEnabled());
        fireEvent.change(screen.getByLabelText("Recipient Address"), {
            target: { value: `04${"a".repeat(128)}` },
        });
        expect(screen.getByText('Invalid recipient address: ASI Chain addresses start with "1111".')).toBeInTheDocument();
        expect(sendButton()).toBeDisabled();
    } finally {
        dispose();
    }
});

test("waits for a new balance after returning to Send while a pre-submission request is pending", async () => {
    const { walletService, dispose } = renderSend();
    try {
        fillDraft("6");
        await waitFor(() => expect(sendButton()).toBeEnabled());

        const oldBalance = deferBalance();
        const freshBalance = deferBalance();
        walletService.getAvailableBalance
            .mockReturnValueOnce(oldBalance.promise)
            .mockReturnValueOnce(freshBalance.promise);
        fireEvent.click(refreshButton());
        await waitFor(() => expect(walletService.getAvailableBalance).toHaveBeenCalledTimes(2));
        await submitDraft();

        fillDraft("2");
        fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
        expect(screen.getByLabelText("Amount")).toHaveValue("");
        expect(screen.getByText("Deploy ID: first-deploy")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "View transaction history" }));
        fireEvent.click(await screen.findByRole("link", { name: "Back to Send" }));
        fillDraft("3");
        expect(sendButton()).toBeDisabled();
        expect(maxButton()).toBeDisabled();

        await act(async () => oldBalance.resolve("10"));
        await waitFor(() => expect(walletService.getAvailableBalance).toHaveBeenCalledTimes(3));
        expect(sendButton()).toBeDisabled();
        expect(maxButton()).toBeDisabled();

        await act(async () => freshBalance.resolve("3"));
        expect(await screen.findByText(/exceeds balance/)).toBeInTheDocument();
        expect(sendButton()).toBeDisabled();
        fireEvent.click(maxButton());
        expect(screen.getByLabelText("Amount")).toHaveValue("2");
        expect(sendButton()).toBeEnabled();

        walletService.transfer.mockResolvedValueOnce({ deployId: "second-deploy", subscribe: jest.fn() });
        await submitDraft("second-deploy");
        expect(walletService.transfer).toHaveBeenCalledTimes(2);
    } finally {
        dispose();
    }
});

test("keeps the cached balance ineligible while retrying a failed post-submission refresh", async () => {
    const { store, subscribe, walletService, dispose } = renderSend();
    try {
        fillDraft("6");
        await waitFor(() => expect(sendButton()).toBeEnabled());

        const failedBalance = deferBalance();
        const retryBalance = deferBalance();
        walletService.getAvailableBalance
            .mockReturnValueOnce(failedBalance.promise)
            .mockReturnValueOnce(retryBalance.promise);
        await submitDraft();
        fillDraft("2");
        await act(async () => failedBalance.reject(new Error("Balance request failed")));
        expect(await screen.findByText(/Failed to load balance for the selected network/)).toBeInTheDocument();

        fireEvent.click(refreshButton());
        await waitFor(() => expect(walletService.getAvailableBalance).toHaveBeenCalledTimes(3));
        expect(sendButton()).toBeDisabled();
        expect(maxButton()).toBeDisabled();

        await act(async () => retryBalance.resolve("3"));
        await waitFor(() => expect(sendButton()).toBeEnabled());
        expect(maxButton()).toBeEnabled();

        walletService.transfer.mockResolvedValueOnce({ deployId: "second-deploy", subscribe: jest.fn() });
        await submitDraft("second-deploy");
        await waitFor(() => expect(maxButton()).toBeEnabled());
        expect(store.getState().walletsStore.deployWatches["first-deploy"]).toBeUndefined();

        const balanceRequestCount = walletService.getAvailableBalance.mock.calls.length;
        await act(async () => {
            subscribe.mock.calls[0][0].onConfirmed?.({ deployId: "first-deploy" });
        });
        expect(store.getState().walletsStore.deployWatches["first-deploy"]).toBeUndefined();
        expect(screen.getByText("Deploy ID: second-deploy")).toBeInTheDocument();
        expect(walletService.getAvailableBalance).toHaveBeenCalledTimes(balanceRequestCount + 1);
    } finally {
        dispose();
    }
});
