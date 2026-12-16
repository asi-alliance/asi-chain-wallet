import { BaseError } from "viem";
import type { Config, Connector } from "wagmi";
import { connect } from "wagmi/actions";

export const evmWalletConnectKey = ["bridge-evm-connect"];
const selectionListeners = new Set<() => void>();
let selectedConnectorUid: string | null | undefined;
let unsubscribeSelectedConnection: (() => void) | undefined;

export function getEvmWalletSelection() {
    return selectedConnectorUid;
}

export function subscribeEvmWalletSelection(onChange: () => void): () => void {
    selectionListeners.add(onChange);
    return () => { selectionListeners.delete(onChange); };
}

function setEvmWalletSelection(uid: string | null): void {
    if (selectedConnectorUid === uid) return;
    selectedConnectorUid = uid;
    selectionListeners.forEach((onChange) => onChange());
}

export function disconnectEvmWallet(): void {
    unsubscribeSelectedConnection?.();
    unsubscribeSelectedConnection = undefined;
    setEvmWalletSelection(null);
}

export function getBridgeEvmConnection(state: Config["state"], uid = getEvmWalletSelection()) {
    return uid && state.status === "connected" ? state.connections.get(uid) : undefined;
}

export async function connectEvmWallet(config: Config, connector: Connector): Promise<void> {
    // Release a cached connection so explicit selection can open the wallet's account chooser.
    if (config.state.connections.has(connector.uid)) connector.emitter.emit("disconnect");
    if (config.state.current === connector.uid) config.setState((state) => ({ ...state, current: null }));
    const { accounts: [account] } = await connect(config, { connector });
    if (!account) throw new Error("No account was selected in the EVM wallet.");

    const [[activeAccount], activeChainId] = await Promise.all([connector.getAccounts(), connector.getChainId()]);
    const address = account.toLowerCase();
    const getConnection = ({ connections }: Config["state"]) => connections.get(connector.uid);
    const connection = getConnection(config.state);
    if (activeAccount?.toLowerCase() !== address || connection?.accounts[0]?.toLowerCase() !== address ||
        connection.chainId !== activeChainId) {
        throw new BaseError("The wallet account or network changed while connecting. Select a wallet to try again.");
    }

    unsubscribeSelectedConnection?.();
    unsubscribeSelectedConnection = config.subscribe((state) => !!getConnection(state)?.accounts[0], (connected) => {
        if (!connected) disconnectEvmWallet();
    });
    setEvmWalletSelection(connector.uid);
}
