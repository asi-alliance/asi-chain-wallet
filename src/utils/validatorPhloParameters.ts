import { parsePositivePrice } from "./deployPrice";

/**
 * The shard the wallet signs deploys for. The SDK deploy signer does not take
 * a shard from the network configuration, so a validator on another shard
 * would reject every deploy at admission.
 */
export const WALLET_SHARD_ID = "root";

const MAX_PHLO_CHARGE: bigint = (1n << 256n) - 1n;

export interface IValidatorPhloParameters {
    minPhloPrice: string;
    maxPhloLimit: string | null;
    shardId: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null;

export const parsePhloLimitCap = (value: unknown): string | null => {
    if (value === null || value === undefined) {
        return null;
    }

    if (typeof value === "number" && !Number.isSafeInteger(value)) {
        throw new Error("Validator returned an invalid Phlo Limit cap");
    }

    if (typeof value !== "string" && typeof value !== "number") {
        throw new Error("Validator returned an invalid Phlo Limit cap");
    }

    const text = String(value);

    if (!/^(0|[1-9]\d*)$/.test(text)) {
        throw new Error("Validator returned an invalid Phlo Limit cap");
    }

    return text;
};

export const parseValidatorShard = (value: unknown): string =>
    typeof value === "string" ? value.trim() : "";

export const parseValidatorPhloParameters = (
    value: unknown,
): IValidatorPhloParameters => {
    if (!isRecord(value)) {
        throw new Error("The validator returned an unreadable status");
    }

    const minPhloPrice = parsePositivePrice(value.minPhloPrice);

    if (!minPhloPrice) {
        throw new Error("Validator returned an invalid minimum Phlo Price");
    }

    return {
        minPhloPrice,
        maxPhloLimit: parsePhloLimitCap(value.maxPhloLimit),
        shardId: parseValidatorShard(value.shardId),
    };
};

export const readValidatorPhloParameters = async (
    validatorUrl: string,
    signal?: AbortSignal,
): Promise<IValidatorPhloParameters> => {
    const url = `${validatorUrl.trim().replace(/\/+$/, "")}/api/status`;
    const response = await fetch(url, { signal, cache: "no-store" });

    if (!response.ok) {
        throw new Error(`Validator status returned HTTP ${response.status}`);
    }

    return parseValidatorPhloParameters(await response.json());
};

export const deployLimitError = (
    limit: number,
    maxPhloLimit: string | null | undefined,
): string | undefined => {
    if (!Number.isSafeInteger(limit) || limit <= 0) {
        return "Enter a whole Phlo Limit greater than zero.";
    }

    if (maxPhloLimit && BigInt(limit) > BigInt(maxPhloLimit)) {
        return `The validator caps the Phlo Limit at ${maxPhloLimit}.`;
    }
};

export const deployShardError = (
    shardId: string | undefined,
    walletShardId: string = WALLET_SHARD_ID,
): string | undefined => {
    const validatorShard = shardId?.trim();

    // A status without a shard is treated as unknown, not as a mismatch.
    if (validatorShard && validatorShard !== walletShardId) {
        return `The validator runs shard "${validatorShard}", but this wallet signs "${walletShardId}" deploys.`;
    }
};

export const deployChargeError = (
    limit: number,
    price: string,
): string | undefined => {
    if (!Number.isSafeInteger(limit) || limit <= 0) {
        return "Enter a whole Phlo Limit greater than zero.";
    }

    const phloPrice = parsePositivePrice(price);

    if (!phloPrice) {
        return "Enter a whole Phlo Price.";
    }

    if (BigInt(limit) * BigInt(phloPrice) > MAX_PHLO_CHARGE) {
        return "The maximum Phlo charge exceeds the network range.";
    }
};

export interface IDeployAdmissionRequest {
    phloLimit: number;
    phloPrice: string;
    parameters: IValidatorPhloParameters;
}

export const deployAdmissionError = ({
    phloLimit,
    phloPrice,
    parameters,
}: IDeployAdmissionRequest): string | undefined =>
    deployChargeError(phloLimit, phloPrice) ??
    deployLimitError(phloLimit, parameters.maxPhloLimit) ??
    deployShardError(parameters.shardId);
