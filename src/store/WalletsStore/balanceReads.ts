import { createConcurrencyLimiter } from "services/concurrencyLimiter";

export const MAX_BALANCE_READS = 3;
// Pre-submit checks call the service directly and bypass the UI queue.
export const withBalanceSlot = createConcurrencyLimiter(MAX_BALANCE_READS);

// RTK unsubscribes on navigation without cancelling an in-flight query.
// A view or an explicit refresh can own a read while it waits for a slot
// or the Bridge journal. Count owners per account and network revision.
const owners = new Map<string, number>();

export const retainBalance = (key: string) => {
    owners.set(key, (owners.get(key) ?? 0) + 1);
    return () => {
        const count = owners.get(key) ?? 0;
        if (count <= 1) owners.delete(key);
        else owners.set(key, count - 1);
    };
};

export const hasBalanceOwner = (key: string) => owners.has(key);
