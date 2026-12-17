import axios from "axios";
import { SdkWalletService } from "sdk";
import { WalletTypes } from "@asichain/asi-wallet-sdk";
import { configureStore } from "@reduxjs/toolkit";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { Provider } from "react-redux";
import { ProtectedRoute } from "components/ProtectedRoute";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { ThemeProvider } from "styled-components";
import { lightTheme } from "styles/theme";
import auth from "store/Auth";
import { loginWithPassword, logout } from "store/Auth/thunks";
import networkActivity from "store/NetworkActivity";
import theme from "store/themeSlice";
import walletsStore from "store/WalletsStore";
import { getNetworkRevision } from "store/WalletsStore/helpers";
import { walletReadLifecycle } from "store/WalletsStore/middleware";
import { invalidateAccountReads, walletsApi } from "store/WalletsStore/api";
import { selectNetwork, sendTransaction, updateAccountName } from "store/WalletsStore/thunks";
import { Deploy } from "pages/Deploy";
import { Send } from "pages/Send";
import { Layout } from "components/Layout";
import { Accounts } from "pages/Accounts";
import { History } from "pages/History";
import { Dashboard } from "./Dashboard";

jest.mock("components/DeployProModeWidget", () => ({ DeployProModeWidget: () => null }));

const originalFetch = global.fetch;
const originalMedia = window.matchMedia;
const originalAdapter = axios.defaults.adapter;
const observer = "https://observer.invalid";
const balance = observer + "/api/explore-deploy";
const status = observer + "/api/status";
const history = "https://indexer.invalid/graphql";
const transport = jest.fn();
const attempts = (url: string) => transport.mock.calls.filter(([path]) => path === url).length;

beforeEach(() => {
    jest.useFakeTimers();
    window.matchMedia = jest.fn().mockReturnValue({
        matches: false, addEventListener: jest.fn(), removeEventListener: jest.fn(),
    });
    axios.defaults.adapter = async (config) => {
        await transport(axios.getUri(config), config);
        return { config, data: false, status: 200, statusText: "OK", headers: {} };
    };
    global.fetch = transport.mockResolvedValue({ ok: true });
});

afterEach(() => {
    jest.useRealTimers();
    global.fetch = originalFetch;
    window.matchMedia = originalMedia;
    axios.defaults.adapter = originalAdapter;
    jest.restoreAllMocks();
});

const visibility = async (hidden: boolean) => {
    jest.spyOn(document, "hidden", "get").mockReturnValue(hidden);
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
};

const mount = async (count: number, page = <Dashboard />) => {
    const initial = walletsStore(undefined, { type: "init" });
    const network = { ...initial.selectedNetwork, nodeApiProfile: "rust" as const, observerUrl: observer };
    const accounts = Array.from({ length: count }, (_, index) => ({
        id: String(index), name: "Account " + index, index,
        address: "1111" + String(index).padStart(48, "2"), publicKey: "test",
    }));
    const walletService = {
        getObserverStatus: SdkWalletService.prototype.getObserverStatus,
        getActiveNetwork: (): typeof network => store.getState().walletsStore.selectedNetwork,
        getPhloTerms: async () => {
            await fetch("https://validator.invalid/api/status");
            return { minPhloPrice: "1", maxPhloLimit: null, transferGasReserve: "1" };
        },
        closeSession: jest.fn(),
        transfer: async () => ({ deployId: "test", subscribe: jest.fn() }),
        async getAvailableBalance(_: string, accountId: string, beforeRead?: (revision: string) => void) {
            beforeRead?.(getNetworkRevision(store.getState().walletsStore.selectedNetwork));
            await fetch(store.getState().walletsStore.selectedNetwork.observerUrl + "/api/explore-deploy",
                { method: "POST", body: accountId });
            return String(100 + Number(accountId));
        },
        async getTransactionsHistory() {
            await fetch(history, { method: "POST" });
            return [];
        },
    };
    const store = configureStore({
        reducer: { walletsStore, auth, networkActivity, theme, walletsApi: walletsApi.reducer },
        preloadedState: {
            auth: { activeWalletId: "wallet", activeSignerId: "signer", isAuthenticated: true, isLoading: false },
            walletsStore: {
                ...initial, selectedNetwork: network, selectedAccountId: "0",
                wallets: [{ id: "wallet", signerId: "signer", isUnlocked: true, type: WalletTypes.HD, accounts }],
            },
        },
        middleware: (defaults) => defaults({ thunk: { extraArgument: { walletService } } })
            .concat(walletReadLifecycle, walletsApi.middleware),
    });
    const tree = (content: JSX.Element) => (
        <Provider store={store}>
            <ThemeProvider theme={lightTheme}>
                <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
                    <Routes>
                        <Route path="/" element={<ProtectedRoute><Layout>{content}</Layout></ProtectedRoute>} />
                        <Route path="/login" element={<div>Signed out</div>} />
                    </Routes>
                </MemoryRouter>
            </ThemeProvider>
        </Provider>
    );
    const view = render(tree(page));
    const settle = async () => {
        await act(async () => {
            await Promise.all(store.dispatch(walletsApi.util.getRunningQueriesThunk()));
        });
    };
    await settle();
    return { store, network, walletService, settle, navigate: async (next: JSX.Element) => {
        view.rerender(tree(next));
        await settle();
    } };
};

test.each([1, 10, 100])("Dashboard and switcher with %i accounts", async (count) => {
    const { settle } = await mount(count);
    expect([attempts(balance), attempts(status), attempts(history)]).toEqual([1, 1, 0]);
    const header = within(screen.getByRole("banner"));
    const toggle = header.getByRole("button", { name: /Account 0/, expanded: false });
    const choices = count === 1 ? [[0, 1]] : [[0, 1], [1, 2], [0, 2]];
    for (const [index, total] of choices) {
        const before = attempts(balance);
        fireEvent.click(toggle);
        await settle();
        expect(attempts(balance)).toBe(before);
        const names = header.getAllByTitle("Account " + index);
        fireEvent.click(names[names.length - 1]);
        await settle();
        expect(attempts(balance)).toBe(total);
    }
    expect(attempts(history)).toBe(0);
});

test("only stale visible reads resume, including after navigation", async () => {
    const { navigate } = await mount(10);
    await visibility(true);
    await act(async () => { jest.advanceTimersByTime(29_000); });
    await visibility(false);
    expect(transport).toHaveBeenCalledTimes(2);
    await navigate(<History />);
    await visibility(true);
    await act(async () => { jest.advanceTimersByTime(600_000); });
    expect([attempts(balance), attempts(status), attempts(history)]).toEqual([1, 1, 1]);
    await visibility(false);
    await visibility(false);
    expect([attempts(balance), attempts(status), attempts(history)]).toEqual([1, 2, 2]);
    await navigate(<Dashboard />);
    expect(attempts(balance)).toBe(2);
});

test("same network ID with a new observer and logout isolate cached balances", async () => {
    const { store, network } = await mount(10);
    const observerUrl = "https://other.invalid";
    await act(async () => {
        store.dispatch({ type: selectNetwork.fulfilled.type, payload: { ...network, observerUrl } });
    });
    expect(attempts(observerUrl + "/api/explore-deploy")).toBe(1);
    expect(attempts(observerUrl + "/api/status")).toBe(1);
    await act(async () => { store.dispatch(invalidateAccountReads("0", getNetworkRevision(network))); });
    expect(attempts(observerUrl + "/api/explore-deploy")).toBe(1);
    await act(async () => { await store.dispatch(logout()); });
    expect(Object.values(store.getState().walletsApi.queries)
        .filter((query) => query?.endpointName === "getBalance")).toHaveLength(0);
});

test("explicit refresh all limits concurrency and continues after a failed attempt", async () => {
    await mount(10, <Accounts />);
    expect(attempts(balance)).toBe(1);
    const pending: Array<() => void> = [];
    transport.mockImplementation(() => new Promise((resolve, reject) => {
        const fail = attempts(balance) === 2;
        pending.push(() => fail ? reject(new Error("offline")) : resolve({ ok: true }));
    }));
    fireEvent.click(screen.getByRole("button", { name: "Refresh Balances" }));
    expect(pending).toHaveLength(3);
    while (pending.length) {
        expect(pending.length).toBeLessThanOrEqual(3);
        await act(async () => { pending.shift()!(); });
    }
    expect(attempts(balance)).toBe(11);
});

test.each([
    [<Dashboard />, balance, 120_000],
    [<Send />, balance, 60_000],
    [<History />, history, 120_000],
    [<History />, status, 300_000],
] as const)("polling budget %#", async (page, url, interval) => {
    await mount(10, page);
    await act(async () => { jest.advanceTimersByTime(interval - 1); });
    expect(attempts(url)).toBe(1);
    await act(async () => { jest.advanceTimersByTime(1); });
    expect(attempts(url)).toBe(2);
});

test("changing the network stops the queue and isolates late results", async () => {
    const { store, network } = await mount(10, <Accounts />);
    const pending: Array<() => void> = [];
    transport.mockImplementation((url) => url === balance
        ? new Promise((resolve) => pending.push(() => resolve({ ok: true })))
        : Promise.resolve({ ok: true }));
    fireEvent.click(screen.getByRole("button", { name: "Refresh Balances" }));
    expect(pending).toHaveLength(3);
    const observerUrl = "https://other.invalid";
    await act(async () => {
        store.dispatch({ type: selectNetwork.fulfilled.type, payload: { ...network, observerUrl } });
    });
    await act(async () => { pending.forEach((finish) => finish()); });
    expect(attempts(balance)).toBe(4);
    expect(attempts(observerUrl + "/api/explore-deploy")).toBe(1);
    expect(screen.queryByText("101")).toBeNull();
});

test("confirmation refreshes only subscribed reads and invalidates a hidden balance", async () => {
    const { store, network } = await mount(1);
    const confirm = async () => {
        await act(async () => { store.dispatch(invalidateAccountReads("0", getNetworkRevision(network))); });
    };
    await confirm();
    expect(attempts(balance)).toBe(2);
    await visibility(true);
    await confirm();
    expect(attempts(balance)).toBe(2);
    await visibility(false);
    expect(attempts(balance)).toBe(3);
    expect(attempts(history)).toBe(0);
});

const advance = async (ms: number) => {
    await act(async () => { jest.advanceTimersByTime(ms); });
};

test.each([["History", <History />, history], ["Dashboard", <Dashboard />, balance]] as const)(
    "confirmation during a pending %s poll needs one fresh read", async (_, page, url) => {
        const { store, network, settle } = await mount(1, page);
        let finish!: () => void;
        transport.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ ok: true }); }));
        await advance(120_000);
        expect(attempts(url)).toBe(2);
        await act(async () => { store.dispatch(invalidateAccountReads("0", getNetworkRevision(network))); });
        await act(async () => { finish(); });
        await settle();
        expect(attempts(url)).toBe(3);
    },
);

type Fixture = Awaited<ReturnType<typeof mount>>;

const sessions = (store: Fixture["store"]) => {
    const wallet = store.getState().walletsStore.wallets[0];
    const other = { ...wallet, id: "other", signerId: "other",
        accounts: [{ ...wallet.accounts[0], id: "1", name: "Account 1" }] };
    const open = async (w: typeof wallet) => {
        await act(async () => {
            store.dispatch({ type: loginWithPassword.fulfilled.type, payload: { wallet: w, selectedAccountId: w.accounts[0].id } });
        });
    };
    return { wallet, other, open };
};

test("a newly opened session must not reuse the previous session balance", async () => {
    const { store } = await mount(1);
    const { wallet, other, open } = sessions(store);
    await open(other);
    expect(attempts(balance)).toBe(2);
    await open(wallet);
    expect(attempts(balance)).toBe(3);
});

test.each([<Dashboard />, <History />])("header logout clears the cache without reading again %#", async (page) => {
    const { store, settle } = await mount(1, page);
    const before = transport.mock.calls.length;
    fireEvent.click(within(screen.getByRole("banner")).getByRole("button", { name: "Logout" }));
    await settle();
    expect(screen.getByText("Signed out")).toBeInTheDocument();
    expect(transport).toHaveBeenCalledTimes(before);
    expect(store.getState().walletsApi.queries).toEqual({});
});

test("renaming one account preserves the refresh queue", async () => {
    const { store, settle } = await mount(10, <Accounts />);
    const pending: Array<() => void> = [];
    for (let i = 0; i < 3; i++) {
        transport.mockImplementationOnce(() => new Promise(resolve => pending.push(() => resolve({ ok: true }))));
    }
    fireEvent.click(screen.getByRole("button", { name: "Refresh Balances" }));
    expect(pending).toHaveLength(3);
    await act(async () => {
        store.dispatch({ type: updateAccountName.fulfilled.type, payload: { accountId: "1", name: "Renamed" } });
    });
    await act(async () => { pending.forEach(finish => finish()); });
    await settle();
    expect(attempts(balance)).toBe(11);
});

test.each([
    [<Dashboard />, status, 299_000, 1_000],
    [<Dashboard />, balance, 29_000, 91_000],
    [<Send />, balance, 29_000, 31_000],
    [<History />, history, 29_000, 91_000],
] as const)("resuming a fresh read preserves its deadline %#", async (page, url, hidden, remaining) => {
    await mount(1, page);
    await visibility(true);
    await advance(hidden);
    await visibility(false);
    expect(attempts(url)).toBe(1);
    await advance(remaining);
    expect(attempts(url)).toBe(2);
});

test("opening the mobile drawer and switcher causes no reads", async () => {
    window.matchMedia = jest.fn().mockReturnValue({
        matches: true, addEventListener: jest.fn(), removeEventListener: jest.fn(),
    });
    const { settle } = await mount(100);
    fireEvent.click(screen.getByRole("button", { name: "Open navigation" }));
    const drawer = within(screen.getByRole("dialog", { name: "Menu" }));
    fireEvent.click(drawer.getByRole("button", { name: /Account 0/, expanded: false }));
    await settle();
    expect(drawer.getByTitle("Account 99")).toBeInTheDocument();
    expect([attempts(balance), attempts(status), attempts(history)]).toEqual([1, 1, 0]);
});

test("hidden Send waits for visibility before checking validator terms", async () => {
    await visibility(true);
    await mount(1, <Send />);
    expect(transport).not.toHaveBeenCalled();
    await visibility(false);
    expect(attempts("https://validator.invalid/api/status")).toBe(1);
    await visibility(true);
    await visibility(false);
    expect(attempts("https://validator.invalid/api/status")).toBe(1);
});

const holdNextRead = () => {
    let finish!: () => void;
    const response = new Promise((resolve) => {
        finish = () => resolve({ ok: true });
    });
    transport.mockReturnValueOnce(response);
    return () => act(async () => { finish(); });
};

const deferBalanceTransport = (walletService: Fixture["walletService"]) => {
    let resume!: () => void;
    const journal = new Promise<void>((resolve) => { resume = resolve; });
    const read = walletService.getAvailableBalance;
    jest.spyOn(walletService, "getAvailableBalance").mockImplementationOnce(async (...args) => {
        await journal;
        return read(...args);
    });
    return () => act(async () => { resume(); });
};

const confirmRead = ({ store, network }: Fixture, accountId = "0") =>
    act(async () => { store.dispatch(invalidateAccountReads(accountId, getNetworkRevision(network))); });

test.each(["eviction", "new session"])("a late response after %s cannot unlock Send", async (reason) => {
    const fixture = await mount(1, <Send />);
    const { store } = fixture;
    const finishOld = holdNextRead();
    await advance(60_000);
    if (reason === "eviction") {
        await visibility(true);
        await confirmRead(fixture);
        await visibility(false);
    } else {
        const { wallet, other, open } = sessions(store);
        await open(other);
        await open(wallet);
    }

    const finishCurrent = holdNextRead();
    await act(async () => {
        await store.dispatch(sendTransaction({
            walletId: "wallet", accountId: "0", amount: "2", to: "mock-recipient",
        })).unwrap();
    });
    const max = screen.getByRole("button", { name: "Max" });
    expect(max).toBeDisabled();
    await finishOld();
    expect(max).toBeDisabled();
    expect(Object.keys(store.getState().walletsStore.balanceRefreshRequests)).toHaveLength(1);
    await finishCurrent();
    expect(max).toBeEnabled();
    expect(store.getState().walletsStore.balanceRefreshRequests).toEqual({});
});

test.each(["Refresh Balances", "Refresh balance, Account 0"])(
    "%s does not keep a hidden balance subscribed",
    async (name) => {
        const fixture = await mount(1, <Accounts />);
        const finish = holdNextRead();
        fireEvent.click(screen.getByRole("button", { name }));
        await visibility(true);
        await confirmRead(fixture);
        await finish();
        expect(attempts(balance)).toBe(2);
        await visibility(false);
        expect(attempts(balance)).toBe(3);
    },
);

test("confirmation for an unselected row does not start a fourth concurrent read", async () => {
    const fixture = await mount(10, <Accounts />);
    const pending = Array.from({ length: 10 }, holdNextRead);
    fireEvent.click(screen.getByRole("button", { name: "Refresh Balances" }));
    expect(attempts(balance)).toBe(4); // initial read and three workers
    await confirmRead(fixture, "1");
    await pending.splice(1, 1)[0]();
    expect(attempts(balance)).toBe(5);
    for (const finish of pending) await finish();
    expect(attempts(balance)).toBe(11);
});

test("changing sessions while hidden defers status and fee reads", async () => {
    const { store } = await mount(1, <Send />);
    const { other, open } = sessions(store);
    await visibility(true);
    transport.mockClear();
    await open(other);
    expect(transport).not.toHaveBeenCalled();
    await visibility(false);
    expect(attempts(status)).toBe(1);
    expect(attempts("https://validator.invalid/api/status")).toBe(1);
});

test("replaying a stale history read leaves other sources alone", async () => {
    const fixture = await mount(1, <History />);
    const executed = fixture.store.dispatch(walletsApi.endpoints.getTransactionHistory.initiate({
        accountId: "0", networkRevision: getNetworkRevision(fixture.network), source: "executed",
    }));
    await act(async () => { await executed; });
    try {
        const finishAll = holdNextRead();
        await advance(120_000);
        const finishExecuted = holdNextRead();
        await confirmRead(fixture);
        await finishAll();
        await finishExecuted();
        expect(attempts(history)).toBe(5);
    } finally {
        executed.unsubscribe();
    }
});

test("returning to Send retries a discarded read immediately, but not a rate limit", async () => {
    const { store, network } = await mount(1, <Send />);
    const changeNetwork = (observerUrl: string) => act(async () => {
        store.dispatch({ type: selectNetwork.fulfilled.type, payload: { ...network, observerUrl } });
    });
    const refresh = () => fireEvent.click(screen.getByRole("button", { name: "Refresh balance, Account 0" }));
    const finish = holdNextRead();
    refresh();
    await changeNetwork("https://other.invalid");
    await finish();
    await changeNetwork(observer);
    expect(attempts(balance)).toBe(3);
    expect(screen.getByRole("button", { name: "Max" })).toBeEnabled();

    transport.mockRejectedValueOnce(new Error("Request failed with status code 429"));
    refresh();
    await advance(0);
    await changeNetwork("https://other.invalid");
    await changeNetwork(observer);
    expect(attempts(balance)).toBe(4);
});

test.each(["hide", "switch wallet"])("a delayed balance checks its context before transport on %s", async (event) => {
    const { store, network, walletService } = await mount(1);
    let resume!: () => void;
    const journal = new Promise<void>((resolve) => { resume = resolve; });
    const read = walletService.getAvailableBalance;
    jest.spyOn(walletService, "getAvailableBalance").mockImplementationOnce(
        async (walletId, accountId, beforeRead) => {
            await journal;
            beforeRead?.(getNetworkRevision(network));
            return read(walletId, accountId);
        },
    );
    await advance(120_000);
    if (event === "hide") await visibility(true);
    else {
        const { open, other } = sessions(store);
        await open(other);
    }
    const before = attempts(balance);
    await act(async () => { resume(); });
    expect(attempts(balance)).toBe(before);
});

test.each(["confirm", "select"])("bulk refresh shares its three slots with %s reads", async (event) => {
    const fixture = await mount(10, <Accounts />);
    const pending: Array<() => void> = [];
    transport.mockImplementation(() => new Promise((resolve) => {
        pending.push(() => resolve({ ok: true }));
    }));
    fireEvent.click(screen.getByRole("button", { name: "Refresh Balances" }));
    expect(pending).toHaveLength(3);
    if (event === "confirm") await confirmRead(fixture);
    else {
        fireEvent.click(screen.getByTestId("account-card-9"));
        await advance(0);
    }
    while (pending.length) {
        expect(pending.length).toBeLessThanOrEqual(3);
        await act(async () => { pending.shift()!(); });
    }
    expect(attempts(balance)).toBe(event === "confirm" ? 12 : 11);
    expect(transport.mock.calls.filter(([url, options]) => url === balance && options.body === "9")).toHaveLength(1);
});

test.each([
    [<Dashboard />, balance, 120_000],
    [<Send />, balance, 60_000],
    [<History />, history, 120_000],
] as const)("repeated focus after a cold failure preserves the retry deadline %#", async (page, url, interval) => {
    transport.mockImplementation(async (path) => {
        if (path === url) throw new Error("Request failed with status code 429");
        return { ok: true };
    });
    await mount(1, page);
    expect(attempts(url)).toBe(1);
    for (let i = 0; i < 2; i++) {
        await visibility(true);
        await advance(20_000);
        await visibility(false);
    }
    await advance(interval - 40_001);
    expect(attempts(url)).toBe(1);
    await advance(1);
    expect(attempts(url)).toBe(2);
});

test.each(["scheduled", "manual", "manual Send"])("navigation during a deferred %s balance read", async (kind) => {
    const { navigate, walletService } = await mount(1, kind === "manual Send" ? <Send /> : <Dashboard />);
    const resume = deferBalanceTransport(walletService);
    if (kind === "scheduled") await advance(120_000);
    else fireEvent.click(screen.getByRole("button", { name: "Refresh balance, Account 0" }));
    const navigation = navigate(<History />);
    expect(attempts(history)).toBe(1);
    expect(attempts(balance)).toBe(1);
    await resume();
    await navigation;
    expect(attempts(balance)).toBe(kind === "scheduled" ? 1 : 2);
    await navigate(<Dashboard />);
    expect(attempts(balance)).toBe(2);
});

test("immediate focus after a failed scheduled poll respects the retry interval", async () => {
    await mount(1);
    transport.mockRejectedValueOnce(new Error("Request failed with status code 429"));
    await advance(120_000);
    expect(attempts(balance)).toBe(2);
    await visibility(true);
    await visibility(false);
    await advance(119_999);
    expect(attempts(balance)).toBe(2);
    await advance(1);
    expect(attempts(balance)).toBe(3);
});

test("leaving Accounts keeps a queued selection needed by the manual batch", async () => {
    const { navigate, walletService } = await mount(4, <Accounts />);
    const pending = Array.from({ length: 3 }, holdNextRead);
    fireEvent.click(screen.getByRole("button", { name: "Refresh Balances" }));
    const resume = deferBalanceTransport(walletService);
    fireEvent.click(screen.getByTestId("account-card-3"));
    await advance(0);
    const navigation = navigate(<History />);
    for (const finish of pending) await finish();
    await resume();
    await navigation;
    expect(attempts(balance)).toBe(5);
});

test("observer status uses the supplied host, a five-second timeout and HTTP success", async () => {
    const service = new SdkWalletService();
    expect(await service.getObserverStatus("")).toBe(false);
    expect(transport).not.toHaveBeenCalled();
    expect(await service.getObserverStatus(observer)).toBe(true);
    expect(transport).toHaveBeenCalledWith(status, expect.objectContaining({ method: "get", timeout: 5000 }));
    for (const error of ["timeout", "offline"]) {
        transport.mockRejectedValueOnce(new Error(error));
        expect(await service.getObserverStatus(observer)).toBe(false);
    }
});

test.each([150_000, 301_000])("observer keeps its original deadline across %i ms hidden", async (ms) => {
    await mount(1, <Accounts />);
    await visibility(true);
    await advance(ms);
    expect(attempts(status)).toBe(1);
    await visibility(false);
    expect(attempts(status)).toBe(ms < 300_000 ? 1 : 2);
    await advance(Math.max(0, 300_000 - ms));
    expect(attempts(status)).toBe(2);
});

test("returning to the original network does not restart a stopped bulk refresh", async () => {
    const { store, network, settle } = await mount(10, <Accounts />);
    const pending = Array.from({ length: 3 }, holdNextRead);
    fireEvent.click(screen.getByTitle("Refresh Balances"));
    expect(attempts(balance)).toBe(4);
    for (const observerUrl of ["https://other.invalid", observer]) {
        await act(async () => {
            store.dispatch({ type: selectNetwork.fulfilled.type, payload: { ...network, observerUrl } });
        });
    }
    for (const finish of pending) await finish();
    await settle();
    expect(attempts(balance)).toBe(4);
});

test("Send and Deploy check terms on entry, but tab switches do not retry failed terms", async () => {
    const url = "https://validator.invalid/api/status";
    const { store, network, navigate } = await mount(1, <Send />);
    await navigate(<Dashboard />);
    await navigate(<Deploy />);
    await navigate(<Send />);
    expect(attempts(url)).toBe(3);
    await visibility(true);
    await act(async () => {
        store.dispatch({ type: selectNetwork.fulfilled.type, payload: { ...network, validatorUrl: "https://next.invalid" } });
    });
    expect(attempts(url)).toBe(3);
    transport.mockImplementation(async path => {
        if (path === url) throw new Error("429");
        return { ok: true };
    });
    await visibility(false);
    expect(attempts(url)).toBe(4);
    for (let i = 0; i < 3; i++) {
        await visibility(true);
        await visibility(false);
    }
    expect(attempts(url)).toBe(4);
    transport.mockResolvedValue({ ok: true });
    await navigate(<Dashboard />);
    await navigate(<Send />);
    expect(attempts(url)).toBe(5);
});
