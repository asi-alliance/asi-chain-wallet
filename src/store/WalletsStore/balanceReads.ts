import { createConcurrencyLimiter } from "services/concurrencyLimiter";

export const MAX_BALANCE_READS = 3;
// Pre-submit checks call the service directly and bypass the UI queue.
export const withBalanceSlot = createConcurrencyLimiter(MAX_BALANCE_READS);

// RTK unsubscribes on navigation without cancelling an in-flight query.
// A view or an explicit refresh can own a read while it waits for a slot
// or the Bridge journal. Scope ownership to the store and the cache key.
const owners = new WeakMap<object, Map<string, number>>();

export const retainBalance = (store: object, key: string) => {
    const counts = owners.get(store) ?? new Map<string, number>();
    owners.set(store, counts);
    counts.set(key, (counts.get(key) ?? 0) + 1);
    return () => {
        const count = counts.get(key) ?? 0;
        if (count <= 1) counts.delete(key);
        else counts.set(key, count - 1);
    };
};

export const hasBalanceOwner = (store: object, key: string) =>
    owners.get(store)?.has(key) ?? false;
