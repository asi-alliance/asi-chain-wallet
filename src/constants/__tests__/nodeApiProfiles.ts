import {
    DEFAULT_WALLET_NODE_API_PROFILE,
    NODE_API_PROFILE_OPTIONS,
} from "../nodeApiProfiles";

jest.mock("@asichain/asi-wallet-sdk", () => ({
    NodeApiProfile: { SCALA: "scala", RUST: "rust" },
}));

describe("node API profile defaults", () => {
    it("defaults new networks to the Rust node API", () => {
        expect(DEFAULT_WALLET_NODE_API_PROFILE).toBe("rust");
    });

    it("lists Rust first as stable and Scala as legacy", () => {
        expect(NODE_API_PROFILE_OPTIONS).toEqual([
            {
                id: "rust",
                value: "rust",
                label: "Rust node",
                additionalLabel: "stable",
            },
            {
                id: "scala",
                value: "scala",
                label: "Scala node",
                additionalLabel: "legacy",
            },
        ]);
    });
});
