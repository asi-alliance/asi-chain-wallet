import { stringifyWithBigInt } from "./helpers";

describe("wallet data helpers", () => {
  it("serializes nested atomic amounts without losing integer precision", () => {
    const value = {
      amount: 9007199254740993123456789n,
      entries: [{ fee: 1n }, { adjustment: -2n }],
      count: 2,
    };

    expect(JSON.parse(stringifyWithBigInt(value))).toEqual({
      amount: "9007199254740993123456789",
      entries: [{ fee: "1" }, { adjustment: "-2" }],
      count: 2,
    });
  });
});
