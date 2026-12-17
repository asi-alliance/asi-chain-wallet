import {
    Address,
    DeployStatus,
    INetworkRecord,
    NodeApiProfile,
    WalletTypes,
} from "@asichain/asi-wallet-sdk";

export interface Account {
    id: string;
    name: string;
    address: string;
    revAddress: string;
    ethAddress: string;
    publicKey: string;
    privateKey?: string;
    balance: string;
    isMetamask?: boolean;
    networkId?: string;
    createdAt: Date;
}

export interface Deploy {
    term: string;
    phloLimit: number;
    phloPrice: number;
    validAfterBlockNumber: number;
    timestamp: number;
}

export interface INetworkSettings {
    validatorUrl: string;
    observerUrl: string;
    indexerUrl: string;
    bridgeBackendUrl?: string;
    explorerUrl?: string;
    faucetUrl?: string;
    nodeApiProfile: NodeApiProfile;
    shardId?: string;
    nativeTokenDecimals: number;
}

export interface Network extends INetworkSettings {
    id: string;
    name: string;
    isDefault: boolean;
}

export type TCustomNetworkRecord = Omit<INetworkRecord, "isDefault"> & {
    isDefault: false;
};

export type TCustomNetwork = Omit<Network, "isDefault"> & {
    isDefault: false;
};

export interface IPhloTerms {
    minPhloPrice: string;
    maxPhloLimit: string | null;
    transferGasReserve: string;
}

export interface IDeployWatchState {
    status: DeployStatus;
    unresolvedReason?: string;
    failedReason?: string;
}

export interface WalletStoreState {
    wallets: IWalletMeta[];
    selectedAccountId: string | null;
    networks: Network[];
    selectedNetwork: Network;
    sessionRevision: number;
    // Unlike the cache key, this changes even when switching A → B → A.
    networkGeneration: number;
    deployWatches: Record<string, IDeployWatchState>;
    balanceInvalidations: Record<string, number>;
    balanceRefreshRequests: Record<string, string | null | undefined>;
    isLoading: boolean;
    isInitialLoadComplete: boolean;
}

export interface IAccountMeta {
    id: string;
    name: string;
    index: number | null;
}

export interface IUnlockedAccountMeta extends IAccountMeta {
    address: Address;
    publicKey: string;
}

interface IWalletMetaBase {
    signerId: string;
    type: WalletTypes;
}

export interface ILockedWalletMeta extends IWalletMetaBase {
    id?: undefined;
    isUnlocked: false;
    accounts: IAccountMeta[];
}

export interface IUnlockedWalletMeta extends IWalletMetaBase {
    id: string;
    isUnlocked: true;
    accounts: IUnlockedAccountMeta[];
}

export type IWalletMeta = ILockedWalletMeta | IUnlockedWalletMeta;

export interface IActiveWalletSession {
    wallet: IUnlockedWalletMeta;
    selectedAccountId: string | null;
}

export enum WalletActions {
    CREATE_WALLET = "create-wallet",
}
