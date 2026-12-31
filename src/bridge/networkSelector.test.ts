import { createElement } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useDispatch, useSelector } from "react-redux";
import { NetworkSelector } from "components/NetworkSelector";
import { selectNetwork } from "store/WalletsStore/thunks";
import { bridgeNetworkIds } from "./routes";

jest.mock("react-redux", () => ({
    useDispatch: jest.fn(),
    useSelector: jest.fn(),
}));

jest.mock("store/WalletsStore", () => ({
    selectNetworks: (state: { networks: unknown }) => state.networks,
    selectSelectedNetwork: (state: { selectedNetwork: unknown }) => state.selectedNetwork,
}));

jest.mock("store/WalletsStore/thunks", () => ({
    selectNetwork: jest.fn(),
}));

jest.mock("store/NetworkActivity", () => ({
    selectBusyNetworkIds: (state: { busyNetworkIds: string[] }) => state.busyNetworkIds,
    selectIsNetworkOperationPending: () => false,
}));

jest.mock("components/Select", () => {
    const { createElement: element } = jest.requireActual("react");
    return {
        AdaptiveSelect: ({ options, value, onChange }: {
            options: { value: string; label: string; disabled: boolean }[];
            value: string;
            onChange: (value: string) => void;
        }) => element("select", {
            value,
            onChange: (event: { target: { value: string } }) => onChange(event.target.value),
        }, options.map((option) => element("option", {
            key: option.value, value: option.value, disabled: option.disabled,
        }, option.label))),
    };
});

const publicTestnet = { id: "testnet", name: "ASI Testnet", isDefault: true };
const internalDev = { id: "internal-dev", name: "ASI Internal Dev", isDefault: true };

function mockWallet(busyNetworkIds: string[] = []) {
    const state = {
        networks: [publicTestnet, internalDev, { id: "DevNet", name: "Devnet", isDefault: true }],
        selectedNetwork: publicTestnet,
        busyNetworkIds,
    };
    (useSelector as jest.Mock).mockImplementation((selector) => selector(state));
    (selectNetwork as unknown as jest.Mock).mockImplementation((payload) => ({ type: "selectNetwork", payload }));
    const dispatch = jest.fn().mockReturnValue({ unwrap: () => Promise.resolve(internalDev) });
    (useDispatch as jest.Mock).mockReturnValue(dispatch);
    return dispatch;
}

test("offers both bridge environments and switches the actual wallet network", () => {
    const dispatch = mockWallet();
    render(createElement(NetworkSelector, { builtinNetworkIds: bridgeNetworkIds }));
    expect(screen.getByRole("combobox")).toHaveValue("testnet");
    expect(screen.queryByRole("option", { name: "Devnet" })).toBeNull();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "internal-dev" } });
    expect(selectNetwork).toHaveBeenCalledWith({ id: "internal-dev" });
    expect(dispatch).toHaveBeenCalledWith({ type: "selectNetwork", payload: { id: "internal-dev" } });
});

test("preserves the wallet's busy guard and reports a rejected network switch", async () => {
    const dispatch = mockWallet(["internal-dev"]);
    const onSwitchError = jest.fn();
    const view = render(createElement(NetworkSelector, { builtinNetworkIds: bridgeNetworkIds, onSwitchError }));
    expect(screen.getByRole("option", { name: "ASI Internal Dev" })).toBeDisabled();

    mockWallet();
    (useDispatch as jest.Mock).mockReturnValue(dispatch);
    dispatch.mockReturnValue({ unwrap: () => Promise.reject("Network is busy") });
    view.rerender(createElement(NetworkSelector, { builtinNetworkIds: bridgeNetworkIds, onSwitchError }));
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "internal-dev" } });
    await waitFor(() => expect(onSwitchError).toHaveBeenCalledWith("Network is busy"));
});
