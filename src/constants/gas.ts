import { fromAtomicAmount, GasFee } from "@asichain/asi-wallet-sdk";

export const getGasFeeRangeLabel = (
    maxFee: bigint,
    decimals: number,
): string => {
    const min = fromAtomicAmount(GasFee.MIN, decimals);
    const max = fromAtomicAmount(maxFee, decimals);

    return `~${min}-${max}`;
};
