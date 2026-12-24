import { BALANCE_PLACEHOLDER, formatBalanceFullAmount } from "../balanceUtils";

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
        expect(formatBalanceFullAmount("2", 0)).toBe("2");
        expect(formatBalanceFullAmount("2.5", 0)).toBe("2.5");
        expect(formatBalanceFullAmount("0.000000001", 8)).toBe("0.000000001");
    });

    it("returns the placeholder for invalid input", () => {
        expect(formatBalanceFullAmount("", 18)).toBe(BALANCE_PLACEHOLDER);
        expect(formatBalanceFullAmount("abc", 18)).toBe(BALANCE_PLACEHOLDER);
        expect(formatBalanceFullAmount("-1", 18)).toBe(BALANCE_PLACEHOLDER);
    });
});
