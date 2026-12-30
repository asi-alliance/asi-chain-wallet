import { isValidUrl } from "@asichain/asi-wallet-sdk";
import { WalletPreferencesStorage } from "services/walletPreferences";
import { NETWORKS } from "constants/networks";
import { getNetworkRevision } from "utils/networkRevision";
import {
    IAccountMeta,
    IActiveWalletSession,
    ILockedWalletMeta,
    INetworksStateMeta,
    IUnlockedAccountMeta,
    IUnlockedWalletMeta,
    IWalletMeta,
    Network,
    WalletStoreState,
} from "types/wallet";

export interface IUnlockedWalletAndAccountPathFromMeta {
    wallet: IUnlockedWalletMeta;
    account: IUnlockedAccountMeta;
}

export { getNetworkRevision };

export const getNetworkExternalLinks = (
    explorerUrl?: string,
    faucetUrl?: string,
): { label: string; path: string }[] => {
    const links: { label: string; path: string }[] = [];

    if (typeof explorerUrl === "string" && isValidUrl(explorerUrl)) {
        links.push({ label: "Explorer", path: explorerUrl });
    }

    if (typeof faucetUrl === "string" && isValidUrl(faucetUrl)) {
        links.push({ label: "Faucet", path: faucetUrl });
    }

    return links;
};

export const getUnlockedWalletAndAccountFromWalletsMeta = (
    walletsMeta: IWalletMeta[],
    accountId: string,
): IUnlockedWalletAndAccountPathFromMeta | null => {
    for (const walletMeta of walletsMeta) {
        if (!walletMeta.isUnlocked) {
            continue;
        }

        const targetAccount: IUnlockedAccountMeta | undefined =
            walletMeta.accounts.find(
                (accountMeta: IUnlockedAccountMeta) =>
                    accountMeta.id === accountId,
            );

        if (!targetAccount) {
            continue;
        }

        return { wallet: walletMeta, account: targetAccount };
    }

    return null;
};

export const getUnlockedAccountFromWalletsMeta = (
    walletsMeta: IWalletMeta[],
    accountId: string,
): IUnlockedAccountMeta | null =>
    getUnlockedWalletAndAccountFromWalletsMeta(walletsMeta, accountId)
        ?.account ?? null;

export const addWalletToWalletsStore = (
    wallets: IWalletMeta[],
    wallet: IWalletMeta,
): void => {
    const index = wallets.findIndex(
        (walletMeta) => walletMeta.signerId === wallet.signerId,
    );

    if (index === -1) {
        wallets.push(wallet);

        return;
    }

    wallets[index] = wallet;
};

export const toLockedWalletMeta = ({
    signerId,
    type,
    accounts,
}: IWalletMeta): ILockedWalletMeta => ({
    signerId,
    type,
    isUnlocked: false,
    accounts: accounts.map(({ id, name, index }: IAccountMeta) => ({
        id,
        name,
        index,
    })),
});

export const lockOtherWallets = (
    wallets: IWalletMeta[],
    activeSignerId: string,
): void => {
    wallets.forEach((walletMeta: IWalletMeta, index: number) => {
        if (walletMeta.signerId === activeSignerId) {
            return;
        }

        wallets[index] = toLockedWalletMeta(walletMeta);
    });
};

export const applyActiveWalletSession = (
    state: WalletStoreState,
    { wallet, selectedAccountId }: IActiveWalletSession,
): void => {
    const active = state.wallets.find((item) => item.isUnlocked);
    if (active && (active.id !== wallet.id || active.signerId !== wallet.signerId)) {
        state.sessionRevision += 1;
        state.balanceRefreshRequests = {};
    }
    addWalletToWalletsStore(state.wallets, wallet);
    lockOtherWallets(state.wallets, wallet.signerId);
    state.selectedAccountId = selectedAccountId;
};

const restoreSelectedAccountId = (
    wallet: IUnlockedWalletMeta,
): string | null => {
    const storedAccountId: string | null =
        WalletPreferencesStorage.getSelectedAccountId(wallet.signerId);

    const selectedAccountId: string | null =
        wallet.accounts.find(
            (accountMeta: IUnlockedAccountMeta) =>
                accountMeta.id === storedAccountId,
        )?.id ??
        wallet.accounts[0]?.id ??
        null;

    if (selectedAccountId && selectedAccountId !== storedAccountId) {
        WalletPreferencesStorage.setSelectedAccountId(
            wallet.signerId,
            selectedAccountId,
        );
    }

    return selectedAccountId;
};

const isSameNetwork = (network: Network, otherNetwork: Network): boolean =>
    network.name === otherNetwork.name &&
    network.isDefault === otherNetwork.isDefault &&
    network.bridgeBackendUrl === otherNetwork.bridgeBackendUrl &&
    network.explorerUrl === otherNetwork.explorerUrl &&
    network.faucetUrl === otherNetwork.faucetUrl &&
    getNetworkRevision(network) === getNetworkRevision(otherNetwork);

const withConfiguredNetworkName = (network: Network): Network => {
    if (!network.isDefault) {
        return network;
    }

    const configuredNetwork: Network | undefined = NETWORKS.find(
        (networkMeta: Network) => networkMeta.id === network.id,
    );

    return configuredNetwork
        ? { ...network, name: configuredNetwork.name }
        : network;
};

const reuseUnchangedNetwork = (
    currentNetworks: Network[],
    network: Network,
): Network =>
    currentNetworks.find((currentNetwork: Network) =>
        isSameNetwork(currentNetwork, network),
    ) ?? network;

export const applyNetworksState = (
    state: WalletStoreState,
    { networks, selectedNetwork }: INetworksStateMeta,
): void => {
    const nextNetworks: Network[] = networks.map((network: Network) =>
        reuseUnchangedNetwork(
            state.networks,
            withConfiguredNetworkName(network),
        ),
    );

    const nextSelectedNetwork = reuseUnchangedNetwork(
        nextNetworks,
        withConfiguredNetworkName(selectedNetwork),
    );

    if (
        nextNetworks.length !== state.networks.length ||
        nextNetworks.some((network, index) => network !== state.networks[index])
    ) {
        state.networks = nextNetworks;
    }

    if (isSameNetwork(state.selectedNetwork, nextSelectedNetwork)) {
        return;
    }

    if (
        getNetworkRevision(state.selectedNetwork) !==
        getNetworkRevision(nextSelectedNetwork)
    ) {
        state.networkGeneration += 1;
    }

    state.selectedNetwork = nextSelectedNetwork;
};

export const toActiveWalletSession = (
    wallet: IUnlockedWalletMeta,
): IActiveWalletSession => ({
    wallet,
    selectedAccountId: restoreSelectedAccountId(wallet),
});
