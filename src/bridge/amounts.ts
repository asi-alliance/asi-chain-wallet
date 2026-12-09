export const MAX_BRIDGE_AMOUNT = (1n << 256n) - 1n;
export const SHARED_BRIDGE_DECIMALS = 18;

export function readBridgeAmount(value: unknown): bigint {
    if (
        (typeof value !== "string" || !/^(0|[1-9]\d{0,77})$/.test(value)) &&
        (typeof value !== "number" || !Number.isSafeInteger(value)) &&
        typeof value !== "bigint"
    ) {
        throw new Error("Bridge returned an invalid atomic amount.");
    }
    const amount = BigInt(value as string | number | bigint);
    if (amount < 0n || amount > MAX_BRIDGE_AMOUNT) {
        throw new Error("Amount exceeds the bridge limit.");
    }
    return amount;
}

export function exactBridgeAmounts(amount: bigint, sourceDecimals: number, destinationDecimals: number) {
    const shared = readBridgeAmount(amount * 10n ** BigInt(SHARED_BRIDGE_DECIMALS - sourceDecimals));
    const divisor = 10n ** BigInt(SHARED_BRIDGE_DECIMALS - destinationDecimals);
    if (amount <= 0n || shared % divisor !== 0n) {
        throw new Error("Amount cannot be transferred at the destination precision.");
    }
    return { shared, destination: shared / divisor };
}
