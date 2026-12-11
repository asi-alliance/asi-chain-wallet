import {
    formatGroupedInteger,
    parseGroupedInteger,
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
        expect(parseGroupedInteger("20,000,000")).toBe("20000000");
        expect(parseGroupedInteger("0100,000,000,000")).toBe("100000000000");
        expect(parseGroupedInteger("1 000 000")).toBe("1000000");
        expect(parseGroupedInteger("1\u202f000\u202f000")).toBe("1000000");
        expect(parseGroupedInteger(" 1 000 000 ")).toBe("1000000");
    });

    it.each(["1.5", "1,5", "1 234,567", "12,345 678", "2e7", "-20000000", "abc", "2 50"])(
        "preserves and rejects invalid input %s",
        (value) => {
            expect(parseGroupedInteger(value)).toBeNull();
            expect(formatGroupedInteger(value)).toBe(value);
        },
    );

    it("rejects a zero first group without rejecting ungrouped leading zeros", () => {
        expect(parseGroupedInteger("0,125")).toBeNull();
        expect(parseGroupedInteger("00,125")).toBeNull();
        expect(parseGroupedInteger("0 125")).toBeNull();
        expect(parseGroupedInteger("000125")).toBe("125");
        expect(parseGroupedInteger("1,000")).toBe("1000");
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
