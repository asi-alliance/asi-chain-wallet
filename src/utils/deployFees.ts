import {
    CANONICAL_INTEGER_REGEX,
    fromAtomicAmount,
    IPhloPriceBounds,
    MAX_CLASSIC_PHLO_PRICE,
    MAX_UINT256,
    NodeApiProfile,
    RUST_CANARY_PHLO_LIMIT,
    validatePhloSettings,
} from "@asichain/asi-wallet-sdk";
import { IPhloTerms } from "types/wallet";
import { compareDecimalAmounts, TDecimalAmountOrder } from "./decimalAmounts";

const MAX_PHLO_PRICE_BY_PROFILE: Readonly<Record<NodeApiProfile, bigint>> = {
    [NodeApiProfile.RUST]: MAX_UINT256,
    [NodeApiProfile.SCALA]: MAX_CLASSIC_PHLO_PRICE,
};

export const getDefaultDeployPhloLimit = (rustCanary: boolean, maximum?: string | null): string => {
    if (!rustCanary) return "20000000";
    return maximum && BigInt(maximum) < BigInt(RUST_CANARY_PHLO_LIMIT)
        ? maximum
        : RUST_CANARY_PHLO_LIMIT.toString();
};

const toPhloPriceBounds = (
    { minPhloPrice, maxPhloLimit }: IPhloTerms,
    nodeApiProfile: NodeApiProfile,
): IPhloPriceBounds => ({
    maxPhloPrice: MAX_PHLO_PRICE_BY_PROFILE[nodeApiProfile],
    minPhloPrice: BigInt(minPhloPrice),
    maxPhloLimit: maxPhloLimit === null ? null : BigInt(maxPhloLimit),
});

export const getPhloLimitError = (
    phloLimit: string,
    phloTerms: IPhloTerms,
    nodeApiProfile: NodeApiProfile,
): string | undefined =>
    validatePhloSettings(
        { phloLimit: Number(phloLimit.trim()) },
        toPhloPriceBounds(phloTerms, nodeApiProfile),
    ).error;

export const getPhloPriceError = (
    phloPrice: string,
    phloTerms: IPhloTerms,
    nodeApiProfile: NodeApiProfile,
): string | undefined =>
    validatePhloSettings(
        { phloPrice: phloPrice.trim() },
        toPhloPriceBounds(phloTerms, nodeApiProfile),
    ).error;

const parsePhloValue = (value: string | number): bigint | null => {
    if (typeof value === "number" && !Number.isSafeInteger(value)) {
        return null;
    }

    const text: string = String(value).trim();

    if (!CANONICAL_INTEGER_REGEX.test(text)) {
        return null;
    }

    return BigInt(text);
};

export const getDeployCostAtomic = (
    phloLimit: string | number,
    phloPrice: string | number,
): bigint | null => {
    const limit: bigint | null = parsePhloValue(phloLimit);
    const price: bigint | null = parsePhloValue(phloPrice);

    if (limit === null || limit <= 0n || price === null) {
        return null;
    }

    const cost = limit * price;
    return cost <= MAX_UINT256 ? cost : null;
};

export const getPhloSettingsError = (
    phloLimit: string,
    phloPrice: string,
    phloTerms: IPhloTerms,
    nodeApiProfile: NodeApiProfile,
): string | undefined =>
    getPhloLimitError(phloLimit, phloTerms, nodeApiProfile) ??
    getPhloPriceError(phloPrice, phloTerms, nodeApiProfile) ??
    (getDeployCostAtomic(Number(phloLimit.trim()), phloPrice) === null
        ? "The maximum fee is too large. Reduce the Phlo Limit or Phlo Price."
        : undefined);

export const canCoverDeployCost = (
    balance: string,
    cost: bigint,
    decimals: number,
): boolean => {
    if (cost < 0n || compareDecimalAmounts(balance, "0") !== 1) {
        return false;
    }

    const order: TDecimalAmountOrder | null = compareDecimalAmounts(
        balance,
        fromAtomicAmount(cost, decimals),
    );

    return order === 0 || order === 1;
};
