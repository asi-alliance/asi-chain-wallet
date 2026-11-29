import { BALANCE_PLACEHOLDER, formatBalanceFullAmount } from "../balanceUtils";

// The SDK ships an ESM build that Jest does not transform. This test only
// covers the display formatting, so the SDK functions are stubbed out.
// Jest hoists this call above the imports.
jest.mock("@asichain/asi-wallet-sdk", () => ({
    fromAtomicAmount: jest.fn(),
    isUint256: jest.fn(),
    MAX_UINT256: 0n,
    NON_NEGATIVE_DECIMAL_REGEX: /^\d+(?:\.\d+)?$/,
    toExactAtomicAmount: jest.fn(),
}));

describe("formatBalanceFullAmount", () => {
    it("pads the amount with zeros to the network precision", () => {
        expect(formatBalanceFullAmount("1.5", 18)).toBe(
            "1.500000000000000000",
        );
        expect(formatBalanceFullAmount("0", 18)).toBe("0.000000000000000000");
        expect(formatBalanceFullAmount("1000", 18)).toBe(
            "1000.000000000000000000",
        );
    });

    it("keeps every significant fraction digit", () => {
        expect(formatBalanceFullAmount("12.000000000000000001", 18)).toBe(
            "12.000000000000000001",
        );
        expect(formatBalanceFullAmount("0.000000000000000001", 18)).toBe(
            "0.000000000000000001",
        );
    });

    it("follows the network decimals", () => {
        expect(formatBalanceFullAmount("2.5", 8)).toBe("2.50000000");
        expect(formatBalanceFullAmount("2.5", 6)).toBe("2.500000");
        expect(formatBalanceFullAmount("2.5", 0)).toBe("2");
    });

    it("returns the placeholder for invalid input", () => {
        expect(formatBalanceFullAmount("", 18)).toBe(BALANCE_PLACEHOLDER);
        expect(formatBalanceFullAmount("abc", 18)).toBe(BALANCE_PLACEHOLDER);
        expect(formatBalanceFullAmount("-1", 18)).toBe(BALANCE_PLACEHOLDER);
    });
});
