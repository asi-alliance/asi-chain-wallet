import {
    formatGroupedInteger,
    stripIntegerGrouping,
} from "../formatNumbers";

describe("integer grouping", () => {
    it("groups long Phlo values in threes", () => {
        expect(formatGroupedInteger("20000000")).toBe("20,000,000");
        expect(formatGroupedInteger("100000000000")).toBe("100,000,000,000");
        expect(formatGroupedInteger("1")).toBe("1");
        expect(formatGroupedInteger("999")).toBe("999");
        expect(formatGroupedInteger("1000")).toBe("1,000");
        expect(formatGroupedInteger(20000000)).toBe("20,000,000");
    });

    it("keeps the grouped input value parseable", () => {
        expect(stripIntegerGrouping("20,000,000")).toBe("20000000");
        expect(stripIntegerGrouping("100,000,000,000")).toBe("100000000000");
        expect(stripIntegerGrouping(" 1 000 000 ")).toBe("1000000");
        expect(stripIntegerGrouping("abc")).toBe("");
    });

    it("is idempotent and drops leading zeros", () => {
        expect(formatGroupedInteger(formatGroupedInteger("1000000"))).toBe(
            "1,000,000",
        );
        expect(formatGroupedInteger("0002000")).toBe("2,000");
        expect(formatGroupedInteger("0")).toBe("0");
        expect(formatGroupedInteger("")).toBe("");
    });
});
