import {
    DEPLOY_PENDING_EXPIRATION_TIME, DeployStatus, ReadRateLimitError,
} from "@asichain/asi-wallet-sdk";
import type { SdkWalletService } from "sdk/SdkWalletService";
import type { TAppThunk } from "store/appThunk";
import { AsiOutcome, awaitingSource, BridgeTransfer, recordAsiOutcome } from "./activity";
import { AsiRead, getAsiLockStatus } from "./asi";

const RECHECK_MS = 30_000;

// The SDK shares active watches, but may discard the result as soon as they finish.
// Keep one journal subscriber per operation, independently of the current page.
const sessions = new WeakMap<SdkWalletService, Map<string, AsiLockMonitor>>();

export function clearAsiMonitors(service: SdkWalletService) {
    sessions.get(service)?.forEach((monitor) => monitor.cancel());
    sessions.delete(service);
}

export class AsiLockMonitor {
    private readonly read: AsiRead;
    private cancelWatch?: () => void;
    private outcome?: AsiOutcome;
    private saving?: Promise<AsiOutcome>;
    private verifyObserverFailure = false;
    private nextCheck = 0;
    private deadline: number;
    private inFlight?: ReturnType<typeof getAsiLockStatus>;

    constructor(
        private readonly service: SdkWalletService,
        private readonly networkId: string,
        private readonly item: BridgeTransfer,
        private readonly key: string,
    ) {
        this.read = {
            limiter: service.getReadRateLimiter(), schedule: {}, limits: new Map(),
            rustCanary: item.rustCanary,
            record: (outcome) => this.record(outcome),
        };
        this.deadline = item.createdAt + DEPLOY_PENDING_EXPIRATION_TIME;
        this.outcome = item.asiOutcome;
    }

    cancel() {
        this.cancelWatch?.();
        this.cancelWatch = undefined;
    }

    dispose() {
        this.cancel();
        const session = sessions.get(this.service);
        if (session?.get(this.key) === this) session.delete(this.key);
    }

    private record(outcome: AsiOutcome): Promise<AsiOutcome> {
        this.outcome ??= outcome;
        this.saving ??= recordAsiOutcome(this.item, this.outcome).then((saved) => {
            if (!saved) throw new Error("The ASI journal entry changed.");
            this.outcome = saved;
            this.cancel();
            return saved;
        }).catch((error) => {
            this.saving = undefined;
            throw error;
        });
        return this.saving;
    }

    start(limit?: ReadRateLimitError) {
        const { item, service, networkId } = this;
        if (limit && item.validatorUrl) this.read.limits?.set(item.validatorUrl, limit);
        if (this.cancelWatch || this.outcome || this.inFlight || this.verifyObserverFailure) return true;
        try {
            if (!service.matchesBridgeNetwork(networkId, item)) return false;
            const handle = service.watchDeploy(item.txId, {
                onSnapshot: ({ result: { status }, source, blockHash }) => {
                    let outcome: AsiOutcome | undefined;
                    if (source === "observer" && (status === DeployStatus.FAILED || status === DeployStatus.EXPIRED)) {
                        // Check the observer lifecycle before releasing the journal hold.
                        this.verifyObserverFailure = true;
                    } else if (source === "validator" && (status === DeployStatus.REJECTED || status === DeployStatus.EXPIRED)) {
                        outcome = { status };
                    } else if (source === "observer" && status === DeployStatus.FINALIZED && blockHash?.trim()) {
                        outcome = { status, blockHash };
                    }
                    // Retry failed journal writes on the next activity check.
                    if (outcome) void this.record(outcome).catch(() => undefined);
                },
            }, {
                networkId, startedAtMs: item.createdAt, initialIntervalMs: 5_000,
                timeoutMs: this.deadline - Date.now(),
            });
            this.cancelWatch = handle.cancel;
            const detach = () => {
                if (this.cancelWatch === handle.cancel) this.cancelWatch = undefined;
            };
            void handle.done.then(detach, detach);
            return true;
        } catch (error) {
            if (error instanceof ReadRateLimitError) {
                this.nextCheck = error.resumeAtMs;
                return true;
            }
            return false;
        }
    }

    async check(item: BridgeTransfer) {
        if (this.inFlight) return this.inFlight;
        const now = Date.now();
        const pending = awaitingSource(item.status);
        this.outcome ??= item.asiOutcome;
        const expired = now >= this.deadline;
        if (expired) {
            this.cancel();
            // Only the journal subscription is renewed, never the reservation.
            this.deadline = now + DEPLOY_PENDING_EXPIRATION_TIME;
        }
        const fallback = pending && !this.outcome && !this.start();
        const outcome = this.outcome && (item.asiOutcome ?? await this.record(this.outcome));
        if (outcome && outcome.status !== "Finalized") {
            return { status: "source-failed" as const, detail: `ASI deploy status: ${outcome.status}.` };
        }
        if (now < this.nextCheck || !item.observerUrl) return;
        if (pending && !outcome && !fallback && !expired && !this.verifyObserverFailure) return;

        this.nextCheck = now + RECHECK_MS;
        // A GUID lookup cannot change an already confirmed source verdict.
        const read = pending ? this.read : { ...this.read, record: undefined };
        this.inFlight = getAsiLockStatus(read, item.observerUrl, item.txId, item.deployExpiresAfter,
            outcome?.blockHash, fallback ? item.validatorUrl : undefined);
        try {
            return await this.inFlight;
        } finally {
            this.inFlight = undefined;
        }
    }
}

function monitorKey(item: BridgeTransfer, networkId: string) {
    return JSON.stringify([networkId, item.networkRevision, item.validatorUrl, item.observerUrl, item.txId]);
}

export function getAsiLockMonitor(service: SdkWalletService, item: BridgeTransfer, networkId: string) {
    const session = sessions.get(service) ?? new Map<string, AsiLockMonitor>();
    sessions.set(service, session);
    const key = monitorKey(item, networkId);
    let monitor = session.get(key);
    if (!monitor) {
        monitor = new AsiLockMonitor(service, networkId, item, key);
        session.set(key, monitor);
    }
    return monitor;
}

export const monitorAsiLock = (item: BridgeTransfer, networkId: string): TAppThunk<AsiLockMonitor> =>
    (_dispatch, _state, { walletService }) => getAsiLockMonitor(walletService, item, networkId);

export const stopAsiLock = (item: BridgeTransfer, networkId: string): TAppThunk<void> =>
    (_dispatch, _state, { walletService }) => sessions.get(walletService)?.get(monitorKey(item, networkId))?.dispose();
