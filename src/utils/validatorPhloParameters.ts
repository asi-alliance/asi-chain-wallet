import { parsePositivePrice } from "./deployPrice";

export interface IValidatorPhloParameters {
    minPhloPrice: string;
    maxPhloLimit: string | null;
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
