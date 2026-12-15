export const MAX_BALANCE_READS = 3;

interface BalanceQueue {
    active: number;
    waiting: Array<() => void>;
}

// UI reads share a limit per wallet service. Mandatory pre-submit checks
// go directly through the service and never wait for this queue.
const queues = new WeakMap<object, BalanceQueue>();

export const withBalanceSlot = async <T>(service: object, read: () => Promise<T>): Promise<T> => {
    let queue = queues.get(service);
    if (!queue) {
        queue = { active: 0, waiting: [] };
        queues.set(service, queue);
    }
    if (queue.active < MAX_BALANCE_READS) {
        queue.active++;
    } else {
        const { waiting } = queue;
        await new Promise<void>((resume) => waiting.push(resume));
    }
    try {
        return await read();
    } finally {
        const next = queue.waiting.shift();
        if (next) next();
        else queue.active--;
    }
};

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
