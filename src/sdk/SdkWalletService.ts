import {
    Account,
    Address,
    ApiClientManager,
    Client,
    DEFAULT_PHLO_LIMIT,
    DEFAULT_PHLO_PRICE,
    decodeBase16,
    encodeBase16,
    IDeployRequest,
    IDeployWatchCallbacks,
    IDeployWatchHandle,
    IClientDeployWatchOptions,
    IImportWalletKeyfileOptions,
    IKeyfileAccountsImportResult,
    IKeyfileImportPreview,
    INetworkConfig,
    INetworkRecord,
    INetworksState,
    INetworkUpdate,
    IReservedOperationResult,
    ISignDeployRequest,
    ITransactionReservation,
    ITransactionsHistoryOptions,
    ITransferRequest,
    IWalletKeyfile,
    IWalletMetadata,
    isPhloPrice,
    isRecord,
    isUint256,
    KeysManager,
    Mnemonic,
    MnemonicStrength,
    NetworkId,
    NetworkName,
    PRIVATE_KEY_LENGTH,
    Protocol7Result,
    ClientEvent,
    fromAtomicAmount,
    NATIVE_TOKEN_DECIMALS_AMOUNT,
    SignedResult,
    toAtomicAmount,
    Transaction,
    TUnsubscribe,
    TTransactionReservationRequest,
    ValidatorClient,
    ReadRateLimitError,
    Wallet,
} from "@asichain/asi-wallet-sdk";
import { clearAsiMonitors, getAsiLockMonitor } from "bridge/asiMonitor";
import { asiBridgeSourceKey, BridgeTransfer, readPendingAsiReservations, readPendingBridgeSource, withBridgeSourceLock } from "bridge/activity";
import { bridgeNetworkIds } from "bridge/routes";
import { getNetworkRevision, NETWORK_CONFIGURATION_CHANGED_ERROR } from "utils/networkRevision";
import { toSdkNetworkConfig } from "config/networksEnv";
import { NETWORKS } from "constants/networks";
import { validateAccountName } from "utils/textUtils";
import { protocol7Client, sendNative } from "./protocol7";
import {
    INetworksStateMeta,
    IPhloTerms,
    IUnlockedAccountMeta,
    IUnlockedWalletMeta,
    IWalletMeta,
    Network,
    TCustomNetwork,
    TCustomNetworkRecord,
} from "types/wallet";

export interface NodeStatus {
    connected: boolean;
    body?: unknown;
    lastSuccessAt?: number;
    limit?: Pick<ReadRateLimitError, "resumeAtMs" | "retryAtMs" | "fromResponse">;
}

function assertAccountName(name: string): void {
    const validation = validateAccountName(name);
    if (!validation.isValid) throw new Error(validation.error);
}

export class SdkWalletService {
    private client: Client | null = null;

    public static toDisplayAmount(atomicAmount: bigint): string {
        return fromAtomicAmount(atomicAmount, NATIVE_TOKEN_DECIMALS_AMOUNT);
    }

    public static toAtomicAmount(amount: string | number): bigint {
        return toAtomicAmount(amount, NATIVE_TOKEN_DECIMALS_AMOUNT);
    }

    public attachClient(client: Client): void {
        if (this.client && this.client !== client) clearAsiMonitors(this);
        this.client = client;
    }

    private requireClient(): Client {
        if (!this.client) {
            throw new Error("SDK client is not ready yet");
        }

        return this.client;
    }

    private static mapAccount(account: Account): IUnlockedAccountMeta {
        return {
            id: account.getId(),
            name: account.getName(),
            index: account.getIndex(),
            address: account.getAddress(),
            publicKey: encodeBase16(account.getPublicKey()),
        };
    }

    private static mapWallet(wallet: Wallet): IUnlockedWalletMeta {
        return {
            id: wallet.getId(),
            signerId: wallet.getSigner().getId(),
            isUnlocked: true,
            type: wallet.getType(),
            accounts: wallet.getAccounts().map(SdkWalletService.mapAccount),
        };
    }

    private static toClosedWalletMeta(
        publicWalletMeta: IWalletMetadata,
    ): IWalletMeta {
        return {
            signerId: publicWalletMeta.signerId,
            type: publicWalletMeta.type,
            isUnlocked: false,
            accounts: publicWalletMeta.accounts,
        };
    }

    private static mapNetwork<T extends boolean>(
        record: INetworkRecord & { isDefault: T },
    ): Omit<Network, "isDefault"> & { isDefault: T } {
        const protocol7 = record.isDefault
            ? NETWORKS.find((network) => network.id === record.id)?.protocol7
            : undefined;
        return {
            ...(protocol7 && { protocol7 }),
            id: record.id,
            name: record.name,
            validatorUrl: record.config.ValidatorURL,
            observerUrl: record.config.ReadOnlyURL,
            indexerUrl: record.config.IndexerURL,
            bridgeBackendUrl: record.config.BridgeBackendURL,
            explorerUrl: record.config.ExplorerURL,
            faucetUrl: record.config.FaucetURL,
            nodeApiProfile: record.config.nodeApiProfile,
            shardId: record.config.shardId,
            nativeTokenDecimals: record.config.nativeTokenDecimals,
            isDefault: record.isDefault,
        };
    }

    private static mapNetworksState({
        networks,
        selectedNetwork,
    }: INetworksState): INetworksStateMeta {
        return {
            networks: networks.map(SdkWalletService.mapNetwork),
            selectedNetwork: SdkWalletService.mapNetwork(selectedNetwork),
        };
    }

    public static toNetworkConfig = toSdkNetworkConfig;

    static generateMnemonic(
        strength: MnemonicStrength = MnemonicStrength.TWELVE_WORDS,
    ): string {
        return Mnemonic.generateMnemonic(strength);
    }

    static generatePrivateKeyHex(): string {
        return encodeBase16(KeysManager.generateKeyPair().privateKey);
    }

    static isMnemonicValid(mnemonic: string): boolean {
        return Mnemonic.isMnemonicValid(mnemonic);
    }

    private static normalizePrivateKeyHex(hex: string): string {
        return hex.trim().replace(/^0x/i, "");
    }

    static isPrivateKeyHexValid(hex: string): boolean {
        const clean = SdkWalletService.normalizePrivateKeyHex(hex);

        return (
            clean.length === PRIVATE_KEY_LENGTH * 2 &&
            !/[^0-9a-fA-F]/.test(clean)
        );
    }

    public async createHdWallet({
        name,
        mnemonic,
        password,
    }: {
        name: string;
        mnemonic: string;
        password: string;
    }): Promise<IUnlockedWalletMeta> {
        assertAccountName(name);
        const wallet = await this.requireClient().createHDWallet(
            { mnemonic, accountName: name },
            password,
        );

        return SdkWalletService.mapWallet(wallet);
    }

    public async createPrivateKeyWallet({
        name,
        privateKeyHex,
        password,
    }: {
        name: string;
        privateKeyHex: string;
        password: string;
    }): Promise<IUnlockedWalletMeta> {
        assertAccountName(name);
        const clean = SdkWalletService.normalizePrivateKeyHex(privateKeyHex);

        if (!SdkWalletService.isPrivateKeyHexValid(clean)) {
            throw new Error(
                "Invalid private key: expected 64 hexadecimal characters",
            );
        }

        const wallet = await this.requireClient().createPrivateKeyWallet(
            { privateKey: decodeBase16(clean), accountName: name },
            password,
        );

        return SdkWalletService.mapWallet(wallet);
    }

    public async deriveAccount({
        walletId,
        name,
        password,
    }: {
        walletId: string;
        name: string;
        password: string;
    }): Promise<{ wallet: IUnlockedWalletMeta; accountId: string }> {
        const client: Client = this.requireClient();

        assertAccountName(name);
        const { accountId } = await client.deriveAccount(
            walletId,
            name,
            password,
        );

        const wallet: Wallet | null = client.getWalletManager().get(walletId);

        if (!wallet) {
            throw new Error(
                "SdkWalletService.deriveAccount: wallet not found after derive",
            );
        }

        return { wallet: SdkWalletService.mapWallet(wallet), accountId };
    }

    public async openWallet(
        signerId: string,
        password: string,
    ): Promise<IUnlockedWalletMeta> {
        const client: Client = this.requireClient();

        // Restored reservations can finish before openWallet resolves. Join their
        // active watches synchronously when the SDK publishes the reservations.
        const pending = await readPendingAsiReservations().catch(() => []);
        const unsubscribe = pending.length ? client.getEventBus().on(ClientEvent.RESERVATIONS_CHANGED, (wallets) => {
            for (const { id, networkId, details } of Object.values(wallets).flat()) {
                const item = pending.find((row) => row.reservationId === id && row.txId === details.deployId &&
                    row.sourceKey === asiBridgeSourceKey(networkId, details.from));
                if (item) getAsiLockMonitor(this, item, networkId).start();
            }
        }) : undefined;
        const wallet: Wallet = await client.openWallet(signerId, password).finally(unsubscribe);
        const openedWalletId: string = wallet.getId();

        [...client.getWalletManager().getAll()].forEach(
            (previousWallet: Wallet) => {
                if (previousWallet.getId() === openedWalletId) {
                    return;
                }

                client.closeWallet(previousWallet.getId());
            },
        );

        return SdkWalletService.mapWallet(wallet);
    }

    public closeSession(): void {
        this.lockAll();
    }

    public async loadWallets(): Promise<IWalletMeta[]> {
        const client: Client = this.requireClient();

        const walletManager = client.getWalletManager();

        const publicWalletsMetadata: IWalletMetadata[] =
            await walletManager.getPublicWalletsMetadata();

        const unlockedBySignerId = new Map<string, Wallet>();

        walletManager.getAll().forEach((wallet: Wallet) => {
            unlockedBySignerId.set(wallet.getSigner().getId(), wallet);
        });

        return publicWalletsMetadata.map(
            (publicWalletMeta: IWalletMetadata): IWalletMeta => {
                const unlockedWallet: Wallet | undefined =
                    unlockedBySignerId.get(publicWalletMeta.signerId);

                if (unlockedWallet) {
                    return SdkWalletService.mapWallet(unlockedWallet);
                }

                return SdkWalletService.toClosedWalletMeta(publicWalletMeta);
            },
        );
    }

    public async getWalletMetaBySignerId(
        signerId: string,
    ): Promise<IWalletMeta> {
        const walletManager = this.requireClient().getWalletManager();

        const openWallet: Wallet | null = walletManager.getBySignerId(signerId);

        if (openWallet) {
            return SdkWalletService.mapWallet(openWallet);
        }

        const publicWalletsMetadata: IWalletMetadata[] =
            await walletManager.getPublicWalletsMetadata();

        const publicWalletMeta: IWalletMetadata | undefined =
            publicWalletsMetadata.find(
                (walletMeta: IWalletMetadata) =>
                    walletMeta.signerId === signerId,
            );

        if (!publicWalletMeta) {
            throw new Error(
                "SdkWalletService.getWalletMetaBySignerId: wallet not found",
            );
        }

        return SdkWalletService.toClosedWalletMeta(publicWalletMeta);
    }

    public getCustomNetworks(): TCustomNetwork[] {
        return this.requireClient()
            .getNetworks()
            .filter(
                (network: INetworkRecord): network is TCustomNetworkRecord =>
                    !network.isDefault,
            )
            .map(SdkWalletService.mapNetwork);
    }

    public getActiveNetwork(): Network {
        return SdkWalletService.mapNetwork(
            this.requireClient().getCurrentNetwork(),
        );
    }

    public getActiveNetworkId(): NetworkId {
        return this.requireClient().getCurrentNetworkId();
    }

    public getNetworksState(): INetworksStateMeta {
        return SdkWalletService.mapNetworksState(
            this.requireClient().getNetworksState(),
        );
    }

    public async getPhloTerms(canRefreshSession: () => boolean): Promise<IPhloTerms> {
        const client: Client = this.requireClient();
        const network = this.getActiveNetwork();
        if (network.protocol7) {
            const allowance = await protocol7Client(network).getFeeAllowance();
            return {
                minPhloPrice: network.protocol7.phloPrice,
                maxPhloLimit: String(network.protocol7.phloLimit),
                transferGasReserve: allowance.toString(),
            };
        }
        const api = ApiClientManager.getInstance();
        let session = api.getNetworkSession();
        const validator = api.getValidatorClient();
        // SDK 2.2.0 exposes 1 for both a loaded price of 1 and an unset price.
        // Its cached field lets us reuse a successful load without a second request.
        const hadCachedPrice = typeof session["minPhloPrice"] === "bigint";
        let bounds = await session.getPhloBounds();

        if (
            bounds.minPhloPrice === BigInt(DEFAULT_PHLO_PRICE) &&
            (hadCachedPrice || typeof session["minPhloPrice"] !== "bigint")
        ) {
            const status = await validator.getApiStatus();
            if (!isRecord(status) || Array.isArray(status)) {
                throw new Error("Invalid validator status");
            }

            const { minPhloPrice, maxPhloLimit } = status;
            if (minPhloPrice !== undefined && !isPhloPrice(minPhloPrice)) {
                throw new Error("Invalid validator minimum phlo price");
            }

            const reportedPrice = isPhloPrice(minPhloPrice)
                ? BigInt(minPhloPrice)
                : bounds.minPhloPrice;
            const reportedLimit =
                isUint256(maxPhloLimit) && BigInt(maxPhloLimit) > 0n
                    ? BigInt(maxPhloLimit)
                    : bounds.maxPhloLimit;

            if (
                bounds.minPhloPrice !== reportedPrice ||
                bounds.maxPhloLimit !== reportedLimit
            ) {
                if (api.getNetworkSession() !== session) {
                    throw new Error("The network changed while loading phlo terms");
                }

                if (typeof session["minPhloPrice"] === "bigint") {
                    const networkId = api.getCurrentNetworkId();
                    if (!canRefreshSession() || api.isNetworkBusy(networkId)) {
                        throw new Error("The network is busy. Please retry.");
                    }
                    api.switchNetwork(networkId);
                    session = api.getNetworkSession();
                }

                bounds = await session.getPhloBounds();
                if (
                    bounds.minPhloPrice !== reportedPrice ||
                    bounds.maxPhloLimit !== reportedLimit
                ) {
                    throw new Error("Validator phlo terms changed. Please retry.");
                }
            }
        }

        if (api.getNetworkSession() !== session) {
            throw new Error("The network changed while loading phlo terms");
        }

        return {
            minPhloPrice: bounds.minPhloPrice.toString(),
            maxPhloLimit: bounds.maxPhloLimit?.toString() ?? null,
            transferGasReserve: client.getTransferGasReserve().toString(),
        };
    }

    public getNetworkNativeTokenDecimals(networkId: NetworkId): number {
        return this.requireClient().getNetwork(networkId).config
            .nativeTokenDecimals;
    }

    public async addCustomNetwork(
        name: NetworkName,
        config: INetworkConfig,
    ): Promise<void> {
        await this.requireClient().addNetwork(name, config);
    }

    public updateCustomNetwork(
        id: NetworkId,
        update: INetworkUpdate,
    ): Promise<void> {
        return this.requireClient().updateNetwork(id, update);
    }

    public async removeCustomNetwork(id: NetworkId): Promise<void> {
        const client = this.requireClient();

        await client.removeNetwork(id);
    }

    public lockAll(): void {
        clearAsiMonitors(this);
        this.requireClient().closeAllWallets();
    }

    public removeWallet(walletId: string): Promise<Wallet> {
        return this.requireClient().removeWallet(walletId);
    }

    public removeAccount(
        walletId: string,
        accountId: string,
    ): Promise<Account> {
        return this.requireClient().removeAccount(walletId, accountId);
    }

    public async renameAccount(
        walletId: string,
        accountId: string,
        name: string,
    ): Promise<void> {
        assertAccountName(name);
        return this.requireClient().renameAccount(walletId, accountId, name);
    }

    public setNetwork(networkId: string): void {
        return this.requireClient().setNetwork(networkId);
    }

    public async getNodeStatus(baseUrl: string): Promise<NodeStatus> {
        if (!baseUrl) return { connected: false };
        try {
            const node = new ValidatorClient({
                baseUrl, axiosConfig: { timeout: 5000 }, readRateLimiter: this.getReadRateLimiter(),
            });
            return { connected: true, body: await node.getApiStatus(), lastSuccessAt: Date.now() };
        } catch (error) {
            if (error instanceof ReadRateLimitError) {
                const { retryAtMs, resumeAtMs, fromResponse } = error;
                return { connected: false, limit: { retryAtMs, resumeAtMs, fromResponse } };
            }
            return { connected: false };
        }
    }

    public async getBalance(address: string): Promise<string> {
        const client = this.requireClient();
        const network = this.getActiveNetwork();
        const { nativeTokenDecimals } = network;
        const atomicBalance = network.protocol7
            ? await protocol7Client(network).getBalance(address)
            : await client.getBalance(address as Address);

        return fromAtomicAmount(atomicBalance, nativeTokenDecimals);
    }

    public async getAvailableBalance(
        walletId: string,
        accountId: string,
        beforeRead?: (revision: string) => void,
        schedule?: object,
    ): Promise<string> {
        const client = this.requireClient();
        const network = client.getCurrentNetwork();
        const current = SdkWalletService.mapNetwork(network);
        const revision = getNetworkRevision(current);
        if (current.protocol7) {
            beforeRead?.(revision);
            return this.getBalance(client.getAccount(walletId, accountId).getAddress());
        }
        const sourceKey = this.getBridgeSourceKey(client, network, walletId, accountId);
        // An unresolved ASI lock can outlive its SDK reservation. The journal
        // keeps that amount unavailable until the source outcome is known.
        const pending = sourceKey ? await readPendingBridgeSource(sourceKey) : [];

        // The SDK resolves its network at call time, after the journal await.
        if (client !== this.client || (sourceKey && revision !== getNetworkRevision(this.getActiveNetwork()))) {
            throw new Error(NETWORK_CONFIGURATION_CHANGED_ERROR);
        }
        beforeRead?.(revision);
        const atomicBalance = await this.getSpendableBalance(client, network.id, walletId, accountId, pending, schedule);
        const { nativeTokenDecimals } = network.config;
        return fromAtomicAmount(atomicBalance, nativeTokenDecimals);
    }

    private getBridgeSourceKey(client: Client, network: INetworkRecord, walletId: string, accountId: string) {
        if (!network.isDefault || network.config.nodeApiProfile !== "rust" || network.config.nativeTokenDecimals !== 18 ||
            !bridgeNetworkIds.includes(network.id)) return;
        return asiBridgeSourceKey(network.id, client.getAccount(walletId, accountId).getAddress());
    }

    private async getSpendableBalance(
        client: Client, networkId: string, walletId: string, accountId: string, pending: BridgeTransfer[],
        schedule?: object,
    ): Promise<bigint> {
        const options = schedule ? { background: true, schedule } : undefined;
        const balance = await client.getAvailableBalance(walletId, accountId, options);
        if (!pending.length) return balance;
        // Count journal holds whose matching SDK reservation has already expired or settled locally.
        const sdkReservations = await client.getReservations(walletId);
        const covered = new Set(sdkReservations.filter((item) => item.networkId === networkId && item.accountId === accountId)
            .map((item) => item.details.deployId));
        const held = pending.reduce((total, item) => covered.has(item.txId)
            ? total : total + BigInt(item.reservedAmount ?? item.amount), 0n);
        return balance > held ? balance - held : 0n;
    }

    private async submitWithBridgeReservations(
        walletId: string, accountId: string, required: (client: Client) => bigint | Promise<bigint>,
        submit: (client: Client) => Promise<IReservedOperationResult>,
    ): Promise<IReservedOperationResult> {
        const client = this.requireClient();
        const network = client.getCurrentNetwork();
        const sourceKey = this.getBridgeSourceKey(client, network, walletId, accountId);
        if (!sourceKey) return submit(client);
        return withBridgeSourceLock(sourceKey, async () => {
            const pending = await readPendingBridgeSource(sourceKey);
            const balance = pending.length ? await this.getSpendableBalance(client, network.id, walletId, accountId, pending) : undefined;
            if (client.getCurrentNetworkId() !== network.id) throw new Error("The ASI network changed. Review the transaction and try again.");
            const requiredBalance = balance === undefined ? undefined : await required(client);
            if (client.getCurrentNetworkId() !== network.id) throw new Error("The ASI network changed. Review the transaction and try again.");
            if (balance !== undefined && requiredBalance !== undefined && balance < requiredBalance) {
                throw new Error("Insufficient ASI balance after reserving pending bridge transfers.");
            }
            return submit(client);
        });
    }

    public getTransactionsHistory(
        walletId: string,
        accountId: string,
        options?: ITransactionsHistoryOptions,
    ): Promise<Transaction[]> {
        if (this.getActiveNetwork().protocol7) {
            return Promise.reject(new Error("Native transfer history is unavailable on Protocol 7."));
        }
        return this.requireClient().getTransactionsHistory(
            walletId,
            accountId,
            options,
        );
    }

    public async signBridgeDeploy(
        networkId: NetworkId,
        request: ISignDeployRequest & { shardId: string },
        password?: string,
    ): Promise<SignedResult> {
        const client = this.requireClient();
        if (client.getCurrentNetworkId() !== networkId || this.getActiveNetwork().protocol7) {
            throw new Error("The ASI network changed. Review the transfer and try again.");
        }
        const api = ApiClientManager.getInstance();
        // Keep an active SDK operation on its current session. Signing still checks the requested shard.
        if (!api.isNetworkBusy(networkId)) {
            api.switchNetwork(networkId);
        }
        return client.signDeploy(request, password);
    }

    public addTransactionReservation(
        request: TTransactionReservationRequest,
        password?: string,
    ): Promise<ITransactionReservation> {
        return this.requireClient().addTransactionReservation(request, password, { deferMonitoring: true });
    }

    public startReservationMonitoring(walletId: string, reservationId: string): void {
        this.requireClient().startReservationMonitoring(walletId, reservationId);
    }

    public getReadRateLimiter() {
        return this.requireClient().getReadRateLimiter();
    }

    public matchesBridgeNetwork(networkId: string, item: BridgeTransfer): boolean {
        const network = SdkWalletService.mapNetwork(this.requireClient().getNetwork(networkId));
        return !network.protocol7 && network.nodeApiProfile === "rust" && network.observerUrl === item.observerUrl &&
            network.validatorUrl === item.validatorUrl &&
            (!item.networkRevision || item.networkRevision === getNetworkRevision(network));
    }

    public removeTransactionReservation(
        walletId: string,
        reservationId: ITransactionReservation["id"],
    ): Promise<ITransactionReservation> {
        return this.requireClient().removeTransactionReservation(
            walletId,
            reservationId,
        );
    }

    public isWalletUnlocked(walletId: string): boolean {
        return this.client?.isWalletUnlocked(walletId) ?? false;
    }

    public async transfer(
        {
            walletId,
            accountId,
            to,
            amount,
        }: Omit<ITransferRequest, "amount"> & { amount: string },
        password?: string,
    ): Promise<IReservedOperationResult | Protocol7Result> {
        const client = this.requireClient();
        const network = this.getActiveNetwork();
        if (network.protocol7) {
            const revision = getNetworkRevision(network);
            return sendNative(client, network, { walletId, accountId, to, amount }, () => {
                if (client !== this.client || getNetworkRevision(this.getActiveNetwork()) !== revision) {
                    throw new Error(NETWORK_CONFIGURATION_CHANGED_ERROR);
                }
            }, password);
        }
        const atomicAmount = client.toExactAtomicAmount(amount);
        return this.submitWithBridgeReservations(walletId, accountId,
            (client) => atomicAmount + client.getTransferGasReserve(),
            (client) => client.transfer({ walletId, accountId, to, amount: atomicAmount }, password),
        );
    }

    public deploy(
        { walletId, accountId, term, phloLimit, phloPrice }: IDeployRequest,
        password?: string,
    ): Promise<IReservedOperationResult> {
        if (this.getActiveNetwork().protocol7) {
            return Promise.reject(new Error("Contract deployment is unavailable on Protocol 7."));
        }
        return this.submitWithBridgeReservations(
            walletId,
            accountId,
            async (client) => {
                const price = phloPrice ?? await client.getMinPhloPrice();
                const maxLimit = phloLimit === undefined ? await client.getMaxPhloLimit() : null;
                const limit = phloLimit ?? (maxLimit === null || maxLimit >= BigInt(DEFAULT_PHLO_LIMIT)
                    ? DEFAULT_PHLO_LIMIT
                    : Number(maxLimit));
                return BigInt(limit) * BigInt(price);
            },
            (client) => client.deploy({ walletId, accountId, term, phloLimit, phloPrice }, password),
        );
    }

    public exploreDeploy(term: string): Promise<unknown> {
        return this.requireClient().exploreDeploy(term);
    }

    public watchDeploy(
        deployId: string,
        callbacks?: IDeployWatchCallbacks,
        options?: IClientDeployWatchOptions,
    ): IDeployWatchHandle {
        return this.requireClient().watchDeploy(deployId, callbacks, options);
    }

    public exportWalletKeyfile(
        walletId: string,
        password: string,
    ): Promise<IWalletKeyfile> {
        return this.requireClient().exportWalletKeyfile(walletId, password);
    }

    public previewWalletKeyfileImport(
        source: string,
        password: string,
    ): Promise<IKeyfileImportPreview> {
        return this.requireClient().previewWalletKeyfileImport(source, password);
    }

    public async importWalletKeyfile(
        source: string,
        password: string,
        options?: IImportWalletKeyfileOptions,
    ): Promise<IUnlockedWalletMeta> {
        const wallet: Wallet = await this.requireClient().importWalletKeyfile(
            source,
            password,
            options,
        );

        return SdkWalletService.mapWallet(wallet);
    }

    public importKeyfileAccounts(
        source: string,
        password: string,
        options?: IImportWalletKeyfileOptions,
    ): Promise<IKeyfileAccountsImportResult> {
        return this.requireClient().importKeyfileAccounts(
            source,
            password,
            options,
        );
    }

    public async hasStoredWallets(): Promise<boolean> {
        return (
            (await this.requireClient().getWalletManager().countInStorage()) > 0
        );
    }

    public getBusyNetworkIds(): NetworkId[] {
        const client: Client = this.requireClient();

        return client
            .getNetworks()
            .filter(({ id }: INetworkRecord) => client.isNetworkBusy(id))
            .map(({ id }: INetworkRecord) => id);
    }

    public onNetworkBusyChanged(
        listener: (networkId: NetworkId, busy: boolean) => void,
    ): TUnsubscribe {
        return this.requireClient()
            .getEventBus()
            .on(ClientEvent.NETWORK_BUSY_CHANGED, listener);
    }

    public onNetworksChanged(
        listener: (networksState: INetworksStateMeta) => void,
    ): TUnsubscribe {
        return this.requireClient()
            .getEventBus()
            .on(
                ClientEvent.NETWORKS_CHANGED,
                (networksState: INetworksState) =>
                    listener(SdkWalletService.mapNetworksState(networksState)),
            );
    }
}
