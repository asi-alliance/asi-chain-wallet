import { getTokenDisplayName } from "constants/token";
import {
    compareDecimalAmounts,
    formatDecimalAmount,
    formatExactDecimalAmount,
} from "./decimalAmounts";

const TRANSACTION_AMOUNT_DISPLAY_FRACTION_DIGITS = 8;

export const formatTransactionAmount = (
    amount: string,
    nativeTokenDecimals: number,
): string => {
    if (!amount) {
        return "-";
    }

    const formattedAmount: string | null = formatExactDecimalAmount(
        amount,
        Math.min(TRANSACTION_AMOUNT_DISPLAY_FRACTION_DIGITS, nativeTokenDecimals),
    );

    return `${formattedAmount ?? amount} ${getTokenDisplayName()}`;
};

export const formatCompactTransactionAmount = (
    amount: string,
    nativeTokenDecimals: number,
): string => {
    const fractionDigits = Math.min(
        TRANSACTION_AMOUNT_DISPLAY_FRACTION_DIGITS,
        nativeTokenDecimals,
    );
    const compactAmount = formatDecimalAmount(amount, 0, fractionDigits);

    if (compactAmount === null) {
        return formatTransactionAmount(amount, nativeTokenDecimals);
    }

    const approximation =
        compareDecimalAmounts(amount, compactAmount) === 0 ? "" : "~";

    return `${approximation}${compactAmount} ${getTokenDisplayName()}`;
};
