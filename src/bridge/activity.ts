import { AsiBridgeChain, BridgeChain, BridgeEnvironment, BridgeRoute, EvmBridgeChain, bridgeRouteById, routeBinding, withAsiShard } from "./routes";

export type BridgeTransferStatus =
    | "prepared" | "pending" | "unknown" | "source-unverified" | "source-confirmed" | "source-failed"
    | "processing" | "relay-error" | "delivered";

type StoredChain = (Omit<AsiBridgeChain, "txUrl"> | Omit<EvmBridgeChain, "txUrl">) & { txUrlPrefix?: string };
type StoredRoute = Omit<BridgeRoute, "source" | "destination"> & {
    source: StoredChain;
    destination: StoredChain;
};

export type AsiOutcome =
    | { status: "Finalized"; blockHash: string }
    | { status: "Rejected" | "Expired" | "Failed" };

export interface BridgeTransfer {
    id: string;
    owner: string;
    sourceKey: string;
    routeId: string;
    environment?: BridgeEnvironment;
    binding: string;
    routeSnapshot?: StoredRoute;
    amount: string;
    sender: string;
    recipient: string;
    txId: string;
    bridgeGuid?: string;
    destinationTx?: string;
    status: BridgeTransferStatus;
    createdAt: number;
    detail?: string;
    networkRevision?: string;
    rustCanary?: boolean;
    observerUrl?: string;
    validatorUrl?: string;
    reservationId?: string;
    reservedAmount?: string;
    deployExpiresAfter?: number;
    asiOutcome?: AsiOutcome;
    evmNonce?: number;
    evmStartBlock?: string;
}

const STORE = "transfers";
const DATABASE = "asi-wallet-bridge";
export const bridgeActivityEvent = "asi-wallet:bridge-activity";

export function terminalTransfer(item: BridgeTransfer): boolean {
    return item.status === "source-failed" || (item.status === "delivered" && !!item.destinationTx);
}

export function awaitingSource(status: BridgeTransferStatus): boolean {
    return status === "prepared" || status === "pending" || status === "unknown" || status === "source-unverified";
}

function storeChain({ txUrl, ...chain }: BridgeChain): StoredChain {
    return { ...chain, txUrlPrefix: txUrl?.("") };
}

function restoreChain({ txUrlPrefix, ...chain }: StoredChain): BridgeChain {
    return { ...chain, txUrl: txUrlPrefix ? (id) => txUrlPrefix + encodeURIComponent(id) : undefined };
}

export function transferRoute(item: BridgeTransfer): BridgeRoute | undefined {
    const stored = item.routeSnapshot;
    if (stored) return { ...stored, source: restoreChain(stored.source), destination: restoreChain(stored.destination) };
    const current = bridgeRouteById(item.environment ?? "public-testnet", item.routeId);
    if (!current) return;
    if (item.binding === routeBinding(current)) return current;
    // Entries written before route snapshots may still reference the legacy default.
    const legacy = withAsiShard(current, "root");
    if (item.binding === routeBinding(legacy)) return legacy;
}

function environmentKey(environment: BridgeEnvironment, key: string): string {
    return environment === "internal-dev" ? `internal-dev:${key}` : key;
}

export function bridgeSourceKey(route: BridgeRoute, sender: string): string {
    const { source } = route;
    if (source.kind === "evm") return `${source.chainId}:${sender.toLowerCase()}`;
    return asiBridgeSourceKey(source.networkId, sender);
}

export function asiBridgeSourceKey(networkId: string, sender: string): string {
    return environmentKey(networkId === "internal-dev" ? "internal-dev" : "public-testnet", `${networkId}:${sender}`);
}

export function newBridgeTransfer(
    route: BridgeRoute, owner: string, amount: bigint, sender: string, recipient: string, txId: string,
): BridgeTransfer {
    return {
        id: environmentKey(route.environment, `${route.source.key}:${txId || crypto.randomUUID()}`), owner,
        sourceKey: bridgeSourceKey(route, sender), environment: route.environment,
        routeId: route.id, binding: routeBinding(route), amount: amount.toString(), sender, recipient, txId,
        routeSnapshot: { ...route, source: storeChain(route.source), destination: storeChain(route.destination) },
        status: "pending", createdAt: Date.now(),
    };
}

async function database(create: boolean): Promise<IDBDatabase | undefined> {
    // A wallet that has never submitted a bridge transfer has no journal or holds.
    if (!create && typeof indexedDB.databases === "function") {
        const databases = await indexedDB.databases().catch(() => undefined);
        if (databases && !databases.some(({ name }) => name === DATABASE)) return;
    }
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DATABASE, 1);
        let absent = false;
        let blocked = false;
        request.onupgradeneeded = () => {
            if (!create) {
                absent = true;
                request.transaction?.abort();
                return;
            }
            const store = request.result.createObjectStore(STORE, { keyPath: "id" });
            store.createIndex("owner", "owner");
            store.createIndex("sourceKey", "sourceKey");
        };
        request.onsuccess = () => {
            if (blocked) request.result.close();
            else resolve(request.result);
        };
        request.onblocked = () => {
            blocked = true;
            reject(new Error("Bridge activity storage is blocked by another tab."));
        };
        request.onerror = () => {
            if (absent) resolve(undefined);
            else reject(request.error);
        };
    });
}

async function transaction<T>(
    mode: IDBTransactionMode,
    operation: (store: IDBObjectStore, finish: (value: T) => void) => void,
    ifAbsent?: () => T,
): Promise<T> {
    const db = await database(!ifAbsent);
    if (!db && ifAbsent) return ifAbsent();
    if (!db) throw new Error("Bridge activity storage is unavailable.");
    try {
        return await new Promise<T>((resolve, reject) => {
            const tx = db.transaction(STORE, mode);
            let result: T;
            tx.oncomplete = () => resolve(result);
            tx.onabort = () => reject(tx.error ?? new Error("Could not save bridge activity."));
            operation(tx.objectStore(STORE), (value) => { result = value; });
        });
    } finally {
        db.close();
    }
}

export function readBridgeTransfers(owner: string, environment: BridgeEnvironment): Promise<BridgeTransfer[]> {
    return transaction<BridgeTransfer[]>("readonly", (store, finish) => {
        const request = store.index("owner").getAll(owner);
        request.onsuccess = () => finish(
            (request.result as BridgeTransfer[])
                .filter((item) => (item.environment ?? "public-testnet") === environment)
                .sort((a, b) => b.createdAt - a.createdAt),
        );
    }, () => []);
}

function sourceHasPending(store: IDBObjectStore, sourceKey: string, finish: (pending: boolean) => void) {
    pendingForSource(store, sourceKey, (items) => finish(items.length > 0));
}

function pendingForSource(store: IDBObjectStore, sourceKey: string, finish: (items: BridgeTransfer[]) => void) {
    const index = store.index("sourceKey");
    const pending = (request: IDBRequest<BridgeTransfer[]>) => request.result.filter((item) => awaitingSource(item.status));
    const request = index.getAll(sourceKey);
    request.onsuccess = () => {
        const items = pending(request);
        if (!/^\d+:/.test(sourceKey)) {
            finish(items);
            return;
        }
        // Older Internal Dev records scoped the same EVM sender's nonce to the environment.
        const legacy = index.getAll(`internal-dev:${sourceKey}`);
        legacy.onsuccess = () => finish([...items, ...pending(legacy)]);
    };
}

export function readPendingBridgeSource(sourceKey: string): Promise<BridgeTransfer[]> {
    return transaction<BridgeTransfer[]>("readonly", (store, finish) => pendingForSource(store, sourceKey, finish), () => []);
}

export function readPendingAsiReservations(): Promise<BridgeTransfer[]> {
    return transaction<BridgeTransfer[]>("readonly", (store, finish) => {
        const request = store.getAll();
        request.onsuccess = () => finish(request.result.filter((item: BridgeTransfer) =>
            item.reservationId && !item.asiOutcome && awaitingSource(item.status) && item.status !== "prepared"));
    }, () => []);
}

export async function saveBridgeTransfer(transfer: BridgeTransfer, exclusiveSource = false) {
    const saved = await transaction<boolean>("readwrite", (store, finish) => {
        if (!exclusiveSource) {
            store.add(transfer);
            finish(true);
            return;
        }
        sourceHasPending(store, transfer.sourceKey, (pending) => {
            if (!pending) store.add(transfer);
            finish(!pending);
        });
    });
    if (!saved) throw new Error("Check the pending source transaction before sending another transfer.");
    window.dispatchEvent(new Event(bridgeActivityEvent));
}

// The SDK can finish while the submitter is still saving its acknowledgement.
// Store only the first verdict, independently of the UI and delivery status.
export function recordAsiOutcome(item: BridgeTransfer, outcome: AsiOutcome): Promise<AsiOutcome | undefined> {
    return transaction("readwrite", (store, finish) => {
        const request = store.get(item.id);
        request.onsuccess = () => {
            const current = request.result as BridgeTransfer | undefined;
            if (!current || current.txId !== item.txId || current.networkRevision !== item.networkRevision ||
                current.validatorUrl !== item.validatorUrl || current.observerUrl !== item.observerUrl) {
                finish(undefined);
                return;
            }
            if (!current.asiOutcome) store.put({ ...current, asiOutcome: outcome });
            finish(current.asiOutcome ?? outcome);
        };
    });
}

export function updateBridgeTransfer(
    transfer: BridgeTransfer,
    changes: Partial<Pick<BridgeTransfer, "status" | "txId" | "bridgeGuid" | "detail" | "destinationTx" | "reservationId">>,
    notify = true,
    guard?: (current: BridgeTransfer) => boolean,
): Promise<boolean> {
    return transaction<boolean>("readwrite", (store, finish) => {
        const request = store.get(transfer.id);
        request.onsuccess = () => {
            const current = request.result as BridgeTransfer | undefined;
            // A slower lookup from another tab must not overwrite a newer observation.
            if (current?.status === transfer.status && current.txId === transfer.txId &&
                current.detail === transfer.detail && current.bridgeGuid === transfer.bridgeGuid &&
                current.destinationTx === transfer.destinationTx && (!guard || guard(current))) {
                store.put({ ...current, ...changes });
                finish(true);
            } else {
                finish(false);
            }
        };
    }).then((updated) => {
        if (updated && notify) window.dispatchEvent(new Event(bridgeActivityEvent));
        return updated;
    });
}

export async function requireClearBridgeSource(sourceKey: string): Promise<void> {
    const pending = await transaction<boolean>("readonly", (store, finish) => sourceHasPending(store, sourceKey, finish), () => false);
    if (pending) throw new Error("Check the pending source transaction before sending another transfer.");
}

export async function withBridgeSourceLock<T>(sourceKey: string, action: () => Promise<T>): Promise<T> {
    if (!navigator.locks) return action();
    return navigator.locks.request(`asi-wallet:bridge:${sourceKey}`, { ifAvailable: true }, (lock: Lock | null) => {
        if (!lock) throw new Error("This source account is submitting a transfer in another tab.");
        return action();
    });
}
