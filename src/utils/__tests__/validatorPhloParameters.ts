import {
    deployAdmissionError,
    deployChargeError,
    deployLimitError,
    deployShardError,
    parsePhloLimitCap,
    parseValidatorPhloParameters,
    WALLET_SHARD_ID,
} from "../validatorPhloParameters";

const minimum = "100000000000";
const maximumCharge = (1n << 256n) - 1n;

describe("validator Phlo parameters", () => {
    it("reads the minimum, cap and shard from the status response", () => {
        expect(
            parseValidatorPhloParameters({
                minPhloPrice: minimum,
                maxPhloLimit: 20000000,
                shardId: "root",
            }),
        ).toEqual({
            minPhloPrice: minimum,
            maxPhloLimit: "20000000",
            shardId: "root",
        });
        expect(
            parseValidatorPhloParameters({
                minPhloPrice: minimum,
                maxPhloLimit: null,
            }),
        ).toEqual({ minPhloPrice: minimum, maxPhloLimit: null, shardId: "" });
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

describe("deploy admission guard", () => {
    const parameters = {
        minPhloPrice: minimum,
        maxPhloLimit: "20000000",
        shardId: WALLET_SHARD_ID,
    };

    it("allows the root shard and an unknown shard", () => {
        expect(deployShardError("root")).toBeUndefined();
        expect(deployShardError("")).toBeUndefined();
        expect(deployShardError(undefined)).toBeUndefined();
    });

    it("refuses a foreign shard", () => {
        expect(deployShardError("other")).toContain('shard "other"');
        expect(deployShardError(" other ")).toContain('shard "other"');
    });

    it("refuses a Phlo charge above uint256", () => {
        expect(
            deployChargeError(20000000, "100000000000"),
        ).toBeUndefined();
        expect(
            deployChargeError(Number.MAX_SAFE_INTEGER, "9007199254740993"),
        ).toBeUndefined();
        expect(
            deployChargeError(
                Number.MAX_SAFE_INTEGER,
                maximumCharge.toString(),
            ),
        ).toContain("exceeds the network range");
        expect(deployChargeError(20000000, "1e11")).toContain(
            "Enter a whole Phlo Price",
        );
        expect(deployChargeError(0, "1")).toContain("greater than zero");
    });

    it("runs the charge, cap and shard checks in order", () => {
        expect(
            deployAdmissionError({
                phloLimit: 20000000,
                phloPrice: minimum,
                parameters,
            }),
        ).toBeUndefined();
        expect(
            deployAdmissionError({
                phloLimit: 20000001,
                phloPrice: minimum,
                parameters,
            }),
        ).toContain("caps the Phlo Limit");
        expect(
            deployAdmissionError({
                phloLimit: 20000000,
                phloPrice: maximumCharge.toString(),
                parameters,
            }),
        ).toContain("exceeds the network range");
        expect(
            deployAdmissionError({
                phloLimit: 20000000,
                phloPrice: minimum,
                parameters: { ...parameters, shardId: "other" },
            }),
        ).toContain('shard "other"');
        expect(
            deployAdmissionError({
                phloLimit: 20000000,
                phloPrice: minimum,
                parameters: { ...parameters, shardId: "" },
            }),
        ).toBeUndefined();
    });
});
