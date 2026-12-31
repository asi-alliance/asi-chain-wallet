// Transfer each released slot directly to the oldest waiting operation.
export const createConcurrencyLimiter = (limit: number) => {
    if (!Number.isInteger(limit) || limit < 1) throw new RangeError("Expected a positive concurrency limit");
    const waiting: Array<() => void> = [];
    let active = 0;

    return async <T>(run: () => Promise<T>): Promise<T> => {
        if (active < limit) active++;
        else await new Promise<void>((resume) => waiting.push(resume));

        try {
            return await run();
        } finally {
            const next = waiting.shift();
            if (next) next();
            else active--;
        }
    };
};
