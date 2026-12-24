import { createConcurrencyLimiter } from "services/concurrencyLimiter";

export const MAX_BALANCE_READS = 3;
// Pre-submit checks call the service directly and bypass the UI queue.
export const withBalanceSlot = createConcurrencyLimiter(MAX_BALANCE_READS);

// RTK unsubscribes on navigation without cancelling an in-flight query.
// A view or an explicit refresh can own a read while it waits for a slot
// or the Bridge journal. Count owners per account and network revision.
type BalanceOwner = { schedule?: object; manual?: boolean };
const owners = new Map<string, Set<BalanceOwner>>();

export const retainBalance = (key: string, owner: BalanceOwner = {}) => {
    const active = owners.get(key) ?? new Set<BalanceOwner>();
    active.add(owner);
    owners.set(key, active);
    return () => {
        active.delete(owner);
        if (!active.size) owners.delete(key);
    };
};

export const hasBalanceOwner = (key: string) => owners.has(key);

// RTK replays the last request's arguments on invalidation. Only a live
// polling view can own a background schedule, even after a manual refresh.
export const getBalanceSchedule = (key: string) => {
    let schedule: object | undefined;
    for (const owner of owners.get(key) ?? []) {
        if (owner.manual) return undefined;
        schedule ??= owner.schedule;
    }
    return schedule;
};
