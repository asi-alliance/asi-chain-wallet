import axios from "axios";
import { SdkWalletService } from "sdk";
import { WalletPreferencesStorage } from "services/walletPreferences";
import { Client, DeployStatus, DeployVerdictError, IDeployWatchCallbacks, IReadOptions, ReadRateLimiter, WalletTypes } from "@asichain/asi-wallet-sdk";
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
import walletsStore, { networksStateChanged } from "store/WalletsStore";
import { getNetworkRevision } from "store/WalletsStore/helpers";
import { walletReadLifecycle } from "store/WalletsStore/middleware";
import { invalidateAccountReads, walletsApi, WalletsApiTags } from "store/WalletsStore/api";
import { deployContract, selectAccount, sendTransaction, updateAccountName } from "store/WalletsStore/thunks";
import { Deploy } from "pages/Deploy";
import type { Network } from "../../types/wallet";
import { Send } from "pages/Send";
import { ASIAccountBalance } from "components/ASIAccountBalance";
import { useBridgeTerms } from "hooks/useBridgeTerms";
import { Layout } from "components/Layout";
import { Accounts } from "pages/Accounts";
import { History } from "pages/History";
import { Dashboard } from "./Dashboard";

jest.mock("components/DeployProModeWidget", () => ({ DeployProModeWidget: () => null }));

const originalFetch = global.fetch;
const originalObserver = window.IntersectionObserver;
const originalMedia = window.matchMedia;
const originalAdapter = axios.defaults.adapter;
const observer = "https://observer.invalid";
const balance = observer + "/api/explore-deploy";
const status = observer + "/api/status";
const history = "https://indexer.invalid/graphql";
const transport = jest.fn();
const attempts = (url: string) => transport.mock.calls.filter(([path]) => path === url).length;
const networkSnapshot = (selectedNetwork: Network) =>
    networksStateChanged({ networks: [selectedNetwork], selectedNetwork });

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
    window.IntersectionObserver = originalObserver;
    axios.defaults.adapter = originalAdapter;
    jest.restoreAllMocks();
});

const visibility = async (hidden: boolean) => {
    jest.spyOn(document, "hidden", "get").mockReturnValue(hidden);
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
};

const statusService = () => {
    const service = new SdkWalletService();
    const limiter = new ReadRateLimiter();
    service.attachClient({ getReadRateLimiter: () => limiter } as Client);
    return service;
};

const mount = async (count: number, page = <Dashboard />) => {
    const initial = walletsStore(undefined, { type: "init" });
    // Use the fixture SDK unless a test explicitly supplies an indexer.
    const network = { ...initial.selectedNetwork, nodeApiProfile: "rust" as const, observerUrl: observer, indexerUrl: "" };
    const accounts = Array.from({ length: count }, (_, index) => ({
        id: String(index), name: "Account " + index, index,
        address: "1111" + String(index).padStart(48, "2"), publicKey: "test",
    }));
    const status = statusService();
    const walletService = {
        getNodeStatus: (url: string) => status.getNodeStatus(url),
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
    return { store, network, walletService, service: status, settle, navigate: async (next: JSX.Element) => {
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
        store.dispatch(networkSnapshot({ ...network, observerUrl }));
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
        store.dispatch(networkSnapshot({ ...network, observerUrl }));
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

const historyRow = (id: number) => ({
    transfer_id: null, deploy_id: "deploy-" + id, type: "not_transfer",
    block_number: String(id), timestamp: String(1700000000000 - id),
    deployer_address: "1111" + "0".padStart(48, "2"),
    from_address: null, to_address: null, amount_asi: null, status: null,
});
const historyRows = (start: number, count: number) => ({
    ok: true,
    text: async () => JSON.stringify({
        data: { transaction_history_view: Array.from({ length: count }, (_, i) => historyRow(start - i)) },
    }),
});
const mountIndexedHistory = async (respond: () => unknown) => {
    const fixture = await mount(2);
    const network = { ...fixture.network, indexerUrl: history };
    const sdk = jest.spyOn(fixture.walletService, "getTransactionsHistory").mockResolvedValue([]);
    transport.mockImplementation(async (url: string) => url === history ? respond() : { ok: true });
    await act(async () => { fixture.store.dispatch(networkSnapshot(network)); });
    await fixture.navigate(<History />);
    return { ...fixture, network, sdk };
};
const loadMore = () => fireEvent.click(screen.getByText("Load more"));
const historyRowIds = () => within(screen.getByTestId("history-transaction-table"))
    .getAllByRole("row", { hidden: true }).slice(1).map((row) => row.id);

test("History pages in indexer order and keeps displaced rows across a refresh", async () => {
    const respond = jest.fn()
        .mockReturnValueOnce(historyRows(60, 50))
        .mockReturnValueOnce(historyRows(10, 10))
        .mockReturnValueOnce(historyRows(61, 50));
    const { sdk, settle } = await mountIndexedHistory(respond);
    const first = historyRowIds();
    expect(first).toHaveLength(50);
    expect(first[0]).toBe("history-transaction-row-deploy-60");
    loadMore();
    await settle();
    expect(historyRowIds()).toHaveLength(60);
    expect(screen.queryByText("Load more")).toBeNull();
    expect(sdk).toHaveBeenCalledTimes(1);
    expect(sdk).toHaveBeenCalledWith("wallet", "0", { sources: ["pending"] });
    await advance(120_000);
    await settle();
    expect(historyRowIds()).toEqual(Array.from({ length: 61 }, (_, i) =>
        "history-transaction-row-deploy-" + (61 - i)));
    expect(respond).toHaveBeenCalledTimes(3);
    expect(sdk).toHaveBeenCalledTimes(2);
});

test.each(["account", "network"])("ignores an older page after changing %s", async (change) => {
    let finish!: () => void;
    const older = new Promise((resolve) => { finish = () => resolve(historyRows(1, 1)); });
    const respond = jest.fn().mockReturnValueOnce(historyRows(51, 50)).mockReturnValueOnce(older)
        .mockReturnValue(historyRows(101, 1));
    const { store, network, settle } = await mountIndexedHistory(respond);
    loadMore();
    expect(respond).toHaveBeenCalledTimes(2);
    await act(async () => {
        if (change === "account") await store.dispatch(selectAccount("1"));
        else store.dispatch(networkSnapshot({ ...network, observerUrl: "https://next.invalid" }));
    });
    await act(async () => { finish(); });
    await settle();
    expect(historyRowIds()).toEqual(["history-transaction-row-deploy-101"]);
    expect(screen.queryByText(/Could not load older/)).toBeNull();
});

test("only an absent history view uses the capped SDK window", async () => {
    const { sdk } = await mountIndexedHistory(() => ({
        ok: true, text: async () => JSON.stringify({
            errors: [{ message: "field 'transaction_history_view' not found in type: 'query_root'" }],
        }),
    }));
    expect(sdk).toHaveBeenCalledWith("wallet", "0", { pagination: { limit: 50 } });
    expect(screen.getByText(/limited to one page/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
});

test("an indexer outage preserves the last page and allows retrying the cursor", async () => {
    const offline = { ok: false, status: 503 };
    const respond = jest.fn().mockReturnValueOnce(historyRows(51, 50))
        .mockReturnValueOnce(offline).mockReturnValueOnce(offline).mockReturnValueOnce(historyRows(1, 1));
    const { settle, sdk } = await mountIndexedHistory(respond);
    await advance(120_000);
    await settle();
    expect(screen.getByText(/Could not refresh/)).toBeTruthy();
    loadMore();
    await settle();
    expect(screen.getByText(/Could not load older/)).toBeTruthy();
    expect(historyRowIds()).toHaveLength(50);
    loadMore();
    await settle();
    expect(historyRowIds()).toHaveLength(51);
    expect(sdk).toHaveBeenCalledTimes(1);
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
        store.dispatch(networkSnapshot({ ...network, observerUrl }));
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
    const service = statusService();
    expect((await service.getNodeStatus("")).connected).toBe(false);
    expect(transport).not.toHaveBeenCalled();
    expect((await service.getNodeStatus(observer)).connected).toBe(true);
    expect(transport).toHaveBeenCalledWith(status, expect.objectContaining({ method: "get", timeout: 5000 }));
    for (const error of ["timeout", "offline"]) {
        transport.mockRejectedValueOnce(new Error(error));
        expect((await service.getNodeStatus(observer)).connected).toBe(false);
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
            store.dispatch(networkSnapshot({ ...network, observerUrl }));
        });
    }
    for (const finish of pending) await finish();
    await settle();
    expect(attempts(balance)).toBe(4);
});

test("Send and Deploy reuse terms for the same revision, but tab switches do not retry failed terms", async () => {
    const url = "https://validator.invalid/api/status";
    const { store, network, navigate, settle } = await mount(1, <Send />);
    await navigate(<Dashboard />);
    await navigate(<Deploy />);
    await navigate(<Send />);
    expect(attempts(url)).toBe(1);
    await visibility(true);
    await act(async () => {
        store.dispatch(networkSnapshot({ ...network, validatorUrl: "https://next.invalid" }));
    });
    expect(attempts(url)).toBe(1);
    transport.mockImplementation(async path => {
        if (path === url) throw new Error("429");
        return { ok: true };
    });
    await visibility(false);
    expect(attempts(url)).toBe(2);
    for (let i = 0; i < 3; i++) {
        await visibility(true);
        await visibility(false);
    }
    expect(attempts(url)).toBe(2);
    transport.mockResolvedValue({ ok: true });
    fireEvent.click(screen.getByRole("button", { name: "Retry loading transfer fee" }));
    await settle();
    expect(attempts(url)).toBe(3);
    await navigate(<Deploy />);
    expect(attempts(url)).toBe(3);
});

test("hidden Send defers invalidated terms until the tab is visible", async () => {
    const url = "https://validator.invalid/api/status";
    const { store } = await mount(1, <Send />);
    await visibility(true);
    await act(async () => {
        store.dispatch(walletsApi.util.invalidateTags([WalletsApiTags.PHLO_TERMS]));
    });
    expect(attempts(url)).toBe(1);
    await visibility(false);
    expect(attempts(url)).toBe(2);
});

const card = (id: number) => screen.getByTestId("account-card-" + id);
const readsFor = (id: number) =>
    transport.mock.calls.filter(([url, options]) => url === balance && options.body === String(id)).length;

test("the active card keeps its controls but cannot reselect or persist the active ID", async () => {
    const { store, settle } = await mount(2, <Accounts />);
    const save = jest.spyOn(WalletPreferencesStorage, "setSelectedAccountId");
    expect(card(0)).toHaveAttribute("aria-current", "true");
    expect(card(0)).not.toHaveAttribute("tabindex");
    fireEvent.click(card(0));
    for (const key of [" ", "Enter"]) expect(fireEvent.keyDown(card(0), { key })).toBe(true);
    await store.dispatch(selectAccount("0"));
    expect(save).not.toHaveBeenCalled();
    expect(attempts(balance)).toBe(1);
    fireEvent.click(within(card(0)).getByTitle("Refresh balance, Account 0"));
    await settle();
    expect(readsFor(0)).toBe(2);
    fireEvent.click(within(card(0)).getByTitle("Edit Account 0"));
    fireEvent.keyDown(within(card(0)).getByRole("textbox"), { key: "Escape" });
    expect(within(card(0)).getByTitle("Remove account, Account 0")).toBeEnabled();
    expect(save).not.toHaveBeenCalled();
    for (const [id, key] of [[1, "Enter"], [0, " "]] as const) {
        expect(card(id)).toHaveAttribute("tabindex", "0");
        fireEvent.keyDown(card(id), { key });
        await settle();
        expect(save).toHaveBeenLastCalledWith("signer", String(id));
    }
    expect(save).toHaveBeenCalledTimes(2);
});

const observeCards = () => {
    const observed = new Map<Element, IntersectionObserverCallback>();
    const create = jest.fn((callback: IntersectionObserverCallback) => ({
        observe: (element: Element) => observed.set(element, callback),
        unobserve: (element: Element) => observed.delete(element),
        disconnect: () => observed.clear(),
    }));
    window.IntersectionObserver = create as unknown as typeof IntersectionObserver;
    const show = (isIntersecting: boolean, ...ids: number[]) => act(() => {
        for (const id of ids) {
            const target = card(id);
            const callback = observed.get(target);
            if (!callback) throw new Error("Card is not observed: " + id);
            callback([{ target, isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver);
        }
    });
    return { show, observed, create };
};

test.each([1, 10, 100])("only missing balances in the first six cards load with %i accounts", async count => {
    const { show, observed, create } = observeCards();
    await mount(count, <Accounts />);
    expect(create).toHaveBeenCalledTimes(1);
    expect(observed.size).toBe(count - 1);
    expect(observed.has(card(0))).toBe(false);
    const ids = count === 1 ? [] : [1, 2, 3, 4, 5];
    show(true, ...ids);
    await advance(299);
    expect(attempts(balance)).toBe(1);
    await advance(1);
    expect(attempts(balance)).toBe(1 + ids.length);
    show(false, ...ids);
    await advance(31_000);
    show(true, ...ids);
    await advance(300);
    show(false, ...ids);
    await advance(121_000);
    show(true, ...ids);
    await advance(300);
    expect(attempts(balance)).toBe(1 + 2 * ids.length);
    for (const id of ids) expect(within(card(id)).getByTitle(new RegExp("^" + (100 + id) + " "))).toBeInTheDocument();
});

test("a card reuses zero and older balances until eviction, then subscribes again", async () => {
    const { show } = observeCards();
    const { walletService, settle } = await mount(6, <Accounts />);
    const refresh = (id: number) => fireEvent.click(within(card(id)).getByTitle("Refresh balance, Account " + id));
    const read = walletService.getAvailableBalance;
    jest.spyOn(walletService, "getAvailableBalance").mockImplementationOnce(async (...args) => {
        await read(...args);
        return "0";
    });
    refresh(1);
    refresh(2);
    await settle();
    await advance(31_000);
    show(true, 1, 2, 3, 4, 5);
    await advance(300);
    expect(attempts(balance)).toBe(6);
    expect(within(card(1)).getByText("0")).toBeInTheDocument();
    refresh(1);
    await settle();
    show(false, 1);
    await advance(121_000);
    expect(within(card(1)).queryByTitle(/^101 /)).toBeNull();
    expect(readsFor(1)).toBe(2);
    show(true, 1);
    await advance(300);
    expect(readsFor(1)).toBe(3);
    expect(within(card(1)).getByTitle(/^101 /)).toBeInTheDocument();
});

test("scroll, tab switches and navigation cancel unfinished dwell periods", async () => {
    const { show } = observeCards();
    const { navigate } = await mount(4, <Accounts />);
    show(true, 1, 2);
    await advance(299);
    show(false, 1);
    await visibility(true);
    await advance(500);
    await visibility(false);
    show(true, 2);
    await advance(299);
    expect(readsFor(2)).toBe(0);
    await advance(1);
    show(true, 3);
    await navigate(<Dashboard />);
    await advance(300);
    expect([1, 2, 3].map(readsFor)).toEqual([0, 1, 0]);
});

test.each([3, 6])("%i missing visible balances share three slots with 200 ms transport", async count => {
    const { show } = observeCards();
    await mount(count + 1, <Accounts />);
    let active = 0;
    let peak = 0;
    transport.mockImplementation(() => new Promise(resolve => {
        peak = Math.max(peak, ++active);
        setTimeout(() => { active--; resolve({ ok: true }); }, 200);
    }));
    const start = Date.now();
    show(true, ...Array.from({ length: count }, (_, index) => index + 1));
    await advance(300);
    await advance(199);
    expect(within(card(count)).queryByTitle(/^10\d /)).toBeNull();
    await advance(1);
    expect(within(card(count)).queryByTitle(/^10\d /) !== null).toBe(count === 3);
    await advance(count === 6 ? 200 : 0);
    expect(within(card(count)).getByTitle(/^10\d /)).toBeInTheDocument();
    expect([peak, Date.now() - start]).toEqual([3, count === 3 ? 500 : 700]);
});

test("a queued preview loses its slot off screen and can load on return", async () => {
    const { show } = observeCards();
    await mount(5, <Accounts />);
    const pending = Array.from({ length: 3 }, holdNextRead);
    show(true, 1, 2, 3, 4);
    await advance(300);
    show(false, 4);
    for (const finish of pending) await finish();
    expect(readsFor(4)).toBe(0);
    show(true, 4);
    await advance(300);
    expect(readsFor(4)).toBe(1);
});

test.each(["offline", "429"])("a preview failure (%s) waits for manual retry while cached", async error => {
    const { show } = observeCards();
    const { settle } = await mount(2, <Accounts />);
    transport.mockRejectedValueOnce(new Error(error));
    show(true, 1);
    await advance(300);
    show(false, 1);
    await advance(31_000);
    await visibility(true);
    await visibility(false);
    show(true, 1);
    await advance(300);
    expect(readsFor(1)).toBe(1);
    fireEvent.click(within(card(1)).getByTitle("Refresh balance, Account 1"));
    await settle();
    expect(readsFor(1)).toBe(2);
    expect(within(card(1)).getByTitle(/^101 /)).toBeInTheDocument();
});

test("a confirmation invalidates an evicted preview, deferring offscreen work", async () => {
    const { show } = observeCards();
    const fixture = await mount(3, <Accounts />);
    show(true, 1, 2);
    await advance(300);
    show(false, 2);
    await advance(121_000);
    await confirmRead(fixture, "1");
    await confirmRead(fixture, "2");
    expect([1, 2].map(readsFor)).toEqual([2, 1]);
    show(true, 2);
    await advance(300);
    expect([1, 2].map(readsFor)).toEqual([2, 2]);
});

test.each(["row", "batch", "selection"])("a preview shares a pending %s read", async kind => {
    const { show } = observeCards();
    const { settle } = await mount(4, <Accounts />);
    show(true, 1);
    // The batch starts with the selected account. Hold only the previewed row.
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    transport.mockImplementation(async (url, options) => {
        if (url === balance && options.body === "1") await pending;
        return { ok: true };
    });
    if (kind === "selection") {
        await advance(300);
        fireEvent.click(card(1));
    } else {
        fireEvent.click(kind === "row"
            ? within(card(1)).getByTitle("Refresh balance, Account 1")
            : screen.getByTitle("Refresh Balances"));
        await advance(300);
    }
    expect(readsFor(1)).toBe(1);
    await act(async () => { finish(); });
    await settle();
    expect(readsFor(1)).toBe(1);
    expect(attempts(balance)).toBe(kind === "batch" ? 5 : 2);
    expect(within(card(1)).getByTitle(/^101 /)).toBeInTheDocument();
});

test("a visible card stays subscribed and its manual refresh survives scrolling away", async () => {
    const { show } = observeCards();
    const { store, network, walletService } = await mount(2, <Accounts />);
    show(true, 1);
    await advance(300);
    await advance(121_000);
    const read = walletsApi.endpoints.getBalance.select({ accountId: "1", networkRevision: getNetworkRevision(network) });
    expect(read(store.getState()).data).toBe("101");
    const resume = deferBalanceTransport(walletService);
    fireEvent.click(within(card(1)).getByTitle("Refresh balance, Account 1"));
    show(false, 1);
    await resume();
    expect(readsFor(1)).toBe(2);
    await advance(121_000);
    expect(read(store.getState()).isUninitialized).toBe(true);
});

test("an offscreen preview drops ownership while the Bridge journal is pending", async () => {
    const { show } = observeCards();
    const { walletService } = await mount(2, <Accounts />);
    const resume = deferBalanceTransport(walletService);
    show(true, 1);
    await advance(300);
    show(false, 1);
    await resume();
    expect(readsFor(1)).toBe(0);
    show(true, 1);
    await advance(300);
    expect(readsFor(1)).toBe(1);
});

test("confirmation during a visible preview replaces the pending result once", async () => {
    const { show } = observeCards();
    const fixture = await mount(2, <Accounts />);
    const finish = holdNextRead();
    show(true, 1);
    await advance(300);
    await confirmRead(fixture, "1");
    await finish();
    await fixture.settle();
    expect(readsFor(1)).toBe(2);
    expect(within(card(1)).getByTitle(/^101 /)).toBeInTheDocument();
});

test("a network revision drops both cached previews and late results", async () => {
    const { show } = observeCards();
    const { store, network } = await mount(3, <Accounts />);
    show(true, 1);
    await advance(300);
    await advance(121_000);
    const finish = holdNextRead();
    show(true, 2);
    await advance(300);
    const observerUrl = "https://new.invalid";
    await act(async () => {
        store.dispatch(networkSnapshot({ ...network, observerUrl }));
    });
    await finish();
    expect(within(card(1)).queryByTitle(/^101 /)).toBeNull();
    expect(within(card(2)).queryByTitle(/^102 /)).toBeNull();
    show(true, 1, 2);
    await advance(300);
    expect(attempts(observerUrl + "/api/explore-deploy")).toBe(3);
});

test("a wallet change clears cached balances and sign-out cancels preview timers", async () => {
    const { show, observed } = observeCards();
    const { store } = await mount(2, <Accounts />);
    const { open, other, wallet } = sessions(store);
    show(true, 1);
    await advance(300);
    await advance(121_000);
    await open(other);
    await open(wallet);
    expect(within(card(1)).queryByTitle(/^101 /)).toBeNull();
    show(true, 1);
    const before = attempts(balance);
    await act(async () => { await store.dispatch(logout()); });
    await advance(300);
    expect(observed.size).toBe(0);
    expect(attempts(balance)).toBe(before);
    expect(screen.queryByTestId("account-card-1")).toBeNull();
});

test("cache-only mode takes precedence over polling", async () => {
    await mount(1, <ASIAccountBalance
        account={{ id: "0", name: "Account 0", index: 0 }}
        cacheOnly
        pollingInterval={1000}
    />);
    await advance(2000);
    await visibility(true);
    await visibility(false);
    expect(attempts(balance)).toBe(0);
});

test("an offscreen confirmation invalidates an in-flight preview before it can be saved", async () => {
    const { show } = observeCards();
    const fixture = await mount(2, <Accounts />);
    const finish = holdNextRead();
    show(true, 1);
    await advance(300);
    show(false, 1);
    await confirmRead(fixture, "1");
    await finish();
    expect(readsFor(1)).toBe(1);
    expect(within(card(1)).queryByTitle(/^101 /)).toBeNull();
    show(true, 1);
    await advance(300);
    expect(readsFor(1)).toBe(2);
});

test.each(["transfer", "deploy"])("%s retains a synchronous SDK confirmation through fulfilled", async (method) => {
    const { store, walletService } = await mount(1, <Accounts />);
    const unsubscribe = jest.fn();
    const params = { walletId: "wallet", accountId: "0" };
    Object.assign(walletService, { [method]: async () => ({
        deployId: "sync",
        subscribe(callbacks: IDeployWatchCallbacks) {
            callbacks.onConfirmed?.({ deployId: "sync" });
            callbacks.onStatus?.({ status: DeployStatus.DEPLOYING }, "sync");
            return unsubscribe;
        },
    }) });
    await act(async () => {
        if (method === "transfer") {
            await store.dispatch(sendTransaction({ ...params, amount: "2", to: "recipient" })).unwrap();
        } else {
            await store.dispatch(deployContract({ ...params, term: "Nil", phloLimit: 1, phloPrice: "1" })).unwrap();
        }
    });
    expect(store.getState().walletsStore.deployWatches.sync).toEqual({ status: DeployStatus.FINALIZED });
    expect(unsubscribe).toHaveBeenCalledTimes(1);
});

test("a verdict followed by onError settles the subscription only once", async () => {
    const { store, walletService } = await mount(1, <Accounts />);
    const unsubscribe = jest.fn();
    Object.assign(walletService, { transfer: async () => ({
        deployId: "sync",
        subscribe(callbacks: IDeployWatchCallbacks) {
            const verdict = new DeployVerdictError("sync", DeployStatus.REJECTED, "queue verdict");
            callbacks.onStatus?.({ status: DeployStatus.REJECTED }, "sync");
            callbacks.onVerdict?.(verdict);
            callbacks.onError?.(new Error("duplicate error"));
            return unsubscribe;
        },
    }) });
    await act(async () => {
        await store.dispatch(sendTransaction({ walletId: "wallet", accountId: "0", amount: "2", to: "recipient" })).unwrap();
    });
    expect(store.getState().walletsStore.deployWatches.sync).toEqual({
        status: DeployStatus.REJECTED, failedReason: expect.stringContaining("queue verdict"),
    });
    expect(unsubscribe).toHaveBeenCalledTimes(1);
});

const limitedBalances = async (retryAfter = "180") => {
    const fixture = await mount(2, <div />);
    const { service, walletService, network, store } = fixture;
    const limiter = service.getReadRateLimiter();
    const read = jest.fn(async (_wallet: string, account: string, options?: IReadOptions) => {
        await limiter.runRead(balance, () => fetch(balance, { method: "POST", body: account }), options);
        return 100n;
    });
    service.attachClient({
        getReadRateLimiter: () => limiter,
        getCurrentNetwork: () => ({ id: network.id, config: SdkWalletService.toNetworkConfig(network) }),
        getAvailableBalance: read,
    } as unknown as Client);
    walletService.getAvailableBalance = service.getAvailableBalance.bind(service);
    const error = (accountId: string) => walletsApi.endpoints.getBalance.select({
        accountId, networkRevision: getNetworkRevision(network),
    })(store.getState()).error;
    transport.mockResolvedValue({ status: 200 }).mockResolvedValueOnce({ status: 429, headers: { "retry-after": retryAfter } });
    return { ...fixture, limiter, read, error };
};

test("balance refresh, navigation and focus respect the SDK pause without blocking another host", async () => {
    const { navigate, read, error } = await limitedBalances();
    await navigate(<Dashboard />);
    const retryAtMs = Date.now() + 180_000;
    expect(error("0")).toMatchObject({ retryAtMs, resumeAtMs: expect.any(Number) });
    expect(read.mock.calls[0][2]).toMatchObject({ background: true, schedule: {} });
    fireEvent.click(screen.getByRole("button", { name: "Refresh balance, Account 0" }));
    await advance(0);
    expect(read.mock.calls[1][2]).toBeUndefined();
    await navigate(<BridgeTerms />);
    expect(attempts(validator + "/api/status")).toBe(1);
    await navigate(<Send />);
    await visibility(true);
    await advance(90_000);
    await visibility(false);
    await advance(89_999);
    expect(attempts(balance)).toBe(1);
    await advance(1);
    expect(attempts(balance)).toBe(1);
    await advance(1000);
    expect(attempts(balance)).toBe(2);
    expect(error("0")).toBeUndefined();
});

test("each balance loop resumes once at its SDK deadline after an extended pause", async () => {
    const { navigate, limiter, read, error } = await limitedBalances();
    const first = <ASIAccountBalance account={{ id: "0", name: "A", index: 0 }} pollingInterval={60_000} />;
    const second = <ASIAccountBalance account={{ id: "1", name: "B", index: 1 }} pollingInterval={60_000} />;
    const random = jest.spyOn(Math, "random").mockReturnValue(0);
    await navigate(<>{first}</>);
    random.mockReturnValue(0.5);
    await navigate(<>{first}{second}</>);
    const start = Date.now();
    expect(error("0")).toMatchObject({ resumeAtMs: start + 180_001 });
    expect(error("1")).toMatchObject({ resumeAtMs: start + 180_501 });
    await expect(limiter.runWrite(observer, async () => ({ status: 429, headers: { "retry-after": "240" } })))
        .rejects.toMatchObject({ fromResponse: true });
    random.mockReturnValue(0);
    await advance(180_001);
    random.mockReturnValue(0.5);
    await advance(500);
    random.mockRestore();
    expect(attempts(balance)).toBe(1);
    for (const i of [0, 1]) {
        expect(read.mock.calls[i + 2][2]?.schedule).toBe(read.mock.calls[i][2]?.schedule);
    }
    await advance(59_499);
    expect(attempts(balance)).toBe(1);
    await advance(1);
    expect([readsFor(0), readsFor(1)]).toEqual([2, 0]);
    await advance(500);
    expect(attempts(balance)).toBe(3);
    await advance(59_499);
    expect(attempts(balance)).toBe(3);
});

test.each(["0", "1"])("repeated 429 with Retry-After %s does not accelerate Dashboard polling", async delay => {
    const { navigate } = await limitedBalances(delay);
    transport.mockResolvedValue({ status: 429, headers: { "retry-after": delay } });
    await navigate(<Dashboard />);
    for (let i = 0; i < 4; i++) await advance(30_000);
    expect(attempts(balance)).toBe(2);
    await advance(119_999);
    expect(attempts(balance)).toBe(2);
    await advance(1);
    expect(attempts(balance)).toBe(3);
});

test("a 30-day pause does not overflow the timer or spin on local SDK rejections", async () => {
    const { navigate, read } = await limitedBalances("2592000");
    await navigate(<Dashboard />);
    for (let i = 0; i < 10; i++) await advance(1);
    expect(read).toHaveBeenCalledTimes(1);
    expect(attempts(balance)).toBe(1);
});

test("settlement after manual refresh still uses the live Dashboard schedule", async () => {
    const { navigate, store, network, read } = await limitedBalances();
    jest.spyOn(Math, "random").mockReturnValue(0.999);
    await navigate(<Dashboard />);
    window.setTimeout(() => store.dispatch(invalidateAccountReads("0", getNetworkRevision(network))), 180_000);
    fireEvent.click(screen.getByRole("button", { name: "Refresh balance, Account 0" }));
    await advance(0);
    expect(read.mock.calls[1][2]).toBeUndefined();
    await advance(180_000);
    expect(read.mock.calls[2][2]?.schedule).toBe(read.mock.calls[0][2]?.schedule);
    expect(attempts(balance)).toBe(1);
    await advance(1000);
    expect(attempts(balance)).toBe(2);
});

const expireObserverPause = async (limiter: ReadRateLimiter) => {
    await expect(limiter.runRead(observer, async () => ({ status: 429, headers: { "retry-after": "5" } })))
        .rejects.toMatchObject({ fromResponse: true });
    await advance(6000);
};

test("Deploy invalidation does not inherit a previous Dashboard schedule", async () => {
    const { navigate, limiter, store, network, read, error } = await limitedBalances();
    transport.mockReset().mockResolvedValue({ status: 200 });
    await navigate(<Dashboard />);
    await navigate(<Deploy />);
    expect(attempts(balance)).toBe(1);
    await expireObserverPause(limiter);
    await act(async () => { store.dispatch(invalidateAccountReads("0", getNetworkRevision(network))); });
    expect(read.mock.calls[1][2]).toBeUndefined();
    expect(attempts(balance)).toBe(2);
    expect(error("0")).toBeUndefined();
});

test("a new Dashboard opened just after a pause waits only for the SDK jitter", async () => {
    const { navigate, limiter } = await limitedBalances();
    transport.mockReset().mockResolvedValue({ status: 200 });
    jest.spyOn(Math, "random").mockReturnValue(0.499);
    await expireObserverPause(limiter);
    await navigate(<Dashboard />);
    await advance(499);
    expect(attempts(balance)).toBe(0);
    await advance(1);
    expect(attempts(balance)).toBe(1);
});

const validator = "https://validator.invalid";
function BridgeTerms() {
    const terms = useBridgeTerms({
        id: "testnet", name: "Testnet", isDefault: true, nodeApiProfile: "rust", nativeTokenDecimals: 18,
        observerUrl: observer, validatorUrl: validator, indexerUrl: "",
    }, {
        kind: "asi", key: "asi", label: "Testnet", decimals: 18, routeId: 0, networkId: "testnet",
        minPhloPrice: 1n, shardId: "root", bridgeUri: "rho:id:fixture",
    });
    return <>
        <span>{terms.notice || (terms.error as Error)?.message}</span>
        <span>{terms.data ? terms.data.fee.toString() : terms.fee && `Cached ${terms.fee}`}</span>
    </>;
}

function mockNodeStatus(response = () => 200) {
    axios.defaults.adapter = async (config) => {
        const url = axios.getUri(config);
        const isValidator = url.startsWith(validator);
        await transport(url, config);
        const data = { networkId: "ASItestnet", shardId: "root", nativeTokenDecimals: 18, minPhloPrice: "1",
            isValidator, isReadOnly: !isValidator };
        return { config, data, status: isValidator ? 200 : response(), statusText: "OK", headers: { "retry-after": "60" } };
    };
}

test("Layout and Bridge share 12 status attempts per host in an hour, including navigation", async () => {
    mockNodeStatus();
    const { navigate } = await mount(1, <BridgeTerms />);
    expect(screen.getByText("20000000")).toBeVisible();
    await navigate(<Accounts />);
    await navigate(<BridgeTerms />);
    for (let i = 1; i < 12; i++) await advance(300_000);
    await advance(299_999);
    expect([attempts(status), attempts(validator + "/api/status")]).toEqual([12, 12]);
});

test("Layout and Bridge do not bypass a 429 on remount, then resume just the affected host", async () => {
    mockNodeStatus(() => attempts(status) === 1 ? 429 : 200);
    const { navigate } = await mount(1, <BridgeTerms />);
    expect(screen.getByText("Rate limited")).toBeVisible();
    expect(screen.getByText("ASI observer requests are rate limited.")).toBeVisible();
    expect(screen.queryByText(/updated/i)).toBeNull();
    await navigate(<Accounts />);
    await navigate(<BridgeTerms />);
    await visibility(true);
    await visibility(false);
    await advance(59_999);
    expect(attempts(status)).toBe(1);
    await advance(1);
    expect([attempts(status), attempts(validator + "/api/status")]).toEqual([2, 1]);
    expect(screen.getByText("Connected")).toBeVisible();
    expect(screen.getByText("20000000")).toBeVisible();
    expect(screen.queryByText(/rate limited/i)).toBeNull();
});

test("a 429 retains the observer's successful time and display fee until a real outage", async () => {
    mockNodeStatus(() => {
        if (attempts(status) === 3) throw new Error("offline");
        return attempts(status) === 2 ? 429 : 200;
    });
    const updated = new Date().toLocaleTimeString();
    const { navigate } = await mount(1);
    await advance(30_000);
    await navigate(<BridgeTerms />);
    await advance(270_000);
    expect(screen.getByText(`Updated ${updated}`)).toBeVisible();
    expect(screen.getByText(`ASI observer requests are rate limited. Last updated at ${updated}.`)).toBeVisible();
    expect(screen.getByText("Cached 20000000")).toBeVisible();
    await advance(60_000);
    expect(screen.getByText("Disconnected")).toBeVisible();
    expect(screen.getByText("ASI node status is unavailable.")).toBeVisible();
    expect(screen.queryByText(/rate limited/i)).toBeNull();
});

test("repeated short Retry-After responses keep background status probes 30 seconds apart", async () => {
    axios.defaults.adapter = async (config) => {
        await transport(axios.getUri(config), config);
        return { config, data: {}, status: 429, statusText: "", headers: { "retry-after": "1" } };
    };
    await mount(1, <div />);
    for (let i = 1; i < 60; i++) await advance(1000);
    expect(attempts(status)).toBe(2);
});
