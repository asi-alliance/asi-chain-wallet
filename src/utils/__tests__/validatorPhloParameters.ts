import {
    deployLimitError,
    parsePhloLimitCap,
    parseValidatorPhloParameters,
} from "../validatorPhloParameters";

const minimum = "100000000000";

describe("validator Phlo parameters", () => {
    it("reads the minimum and an optional cap from the status response", () => {
        expect(
            parseValidatorPhloParameters({
                minPhloPrice: minimum,
                maxPhloLimit: 20000000,
            }),
        ).toEqual({ minPhloPrice: minimum, maxPhloLimit: "20000000" });
        expect(
            parseValidatorPhloParameters({
                minPhloPrice: minimum,
                maxPhloLimit: null,
            }),
        ).toEqual({ minPhloPrice: minimum, maxPhloLimit: null });
    });

    it("treats an absent or zero cap as reported and rejects malformed caps", () => {
        expect(parsePhloLimitCap(null)).toBeNull();
        expect(parsePhloLimitCap(undefined)).toBeNull();
        expect(parsePhloLimitCap("0")).toBe("0");
        expect(parsePhloLimitCap(20000000)).toBe("20000000");
        expect(() => parsePhloLimitCap("01")).toThrow();
        expect(() => parsePhloLimitCap("-1")).toThrow();
        expect(() => parsePhloLimitCap(Number.MAX_SAFE_INTEGER + 1)).toThrow();
    });

    it("refuses a limit above the validator cap before signing", () => {
        expect(deployLimitError(20000000, "20000000")).toBeUndefined();
        expect(deployLimitError(19999999, "20000000")).toBeUndefined();
        expect(deployLimitError(20000001, "20000000")).toContain(
            "caps the Phlo Limit at 20000000",
        );
        expect(deployLimitError(5000000000, "20000000")).toContain(
            "caps the Phlo Limit",
        );
        expect(deployLimitError(5000000000, null)).toBeUndefined();
    });

    it("rejects a non-positive or unsafe limit", () => {
        expect(deployLimitError(0, "20000000")).toContain("greater than zero");
        expect(deployLimitError(-1, "20000000")).toContain("greater than zero");
        expect(
            deployLimitError(Number.MAX_SAFE_INTEGER + 1, "20000000"),
        ).toContain("greater than zero");
    });
});
