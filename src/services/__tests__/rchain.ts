import axios from "axios";
import type { SignedResult } from "@asichain/asi-wallet-sdk";
import { RChainService } from "../rchain";

jest.mock("axios", () => ({
    __esModule: true,
    __post: jest.fn(),
    default: {
        create: jest.fn(),
    },
}));

const postMock = (): jest.Mock =>
    (jest.requireMock("axios") as { __post: jest.Mock }).__post;

const signedDeploy = {
    data: {
        term: "new x in { x!(1) }",
        phloLimit: 500000,
        phloPrice: "100000000000",
        validAfterBlockNumber: 7,
        timestamp: 1,
        shardId: "root",
    },
    deployer: "02" + "11".repeat(32),
    signature: "30440220" + "22".repeat(32),
    sigAlgorithm: "secp256k1",
} as SignedResult;

const createService = (): RChainService =>
    new RChainService("https://validator.test", "https://observer.test");

describe("RChainService deploy submission on axios 1.x", () => {
    beforeEach(() => {
        // CRA resets mock implementations before every test.
        (axios.create as jest.Mock).mockImplementation(() => ({
            post: postMock(),
        }));
    });

    it("posts the signed deploy as JSON to the validator deploy route", async () => {
        postMock().mockResolvedValue({
            data: "Success!\nDeployId is: 30440220",
        });

        await createService().submitDeploy(signedDeploy);

        expect(postMock()).toHaveBeenCalledTimes(1);
        expect(postMock()).toHaveBeenCalledWith("/api/deploy", signedDeploy);
    });

    it("surfaces an HTTP refusal with its status and body", async () => {
        postMock().mockRejectedValue({
            response: {
                status: 400,
                data: {
                    error: "illegal_argument",
                    message:
                        "Phlo price 1 is less than minimum price 100000000000.",
                },
            },
        });

        await expect(createService().submitDeploy(signedDeploy)).rejects.toThrow(
            /Deploy failed: RNode API Error: 400 .*illegal_argument/,
        );
    });

    it("reports an unreachable validator as a network error", async () => {
        postMock().mockRejectedValue({
            request: {},
            code: "ERR_NETWORK",
            message: "Network Error",
        });

        await expect(createService().submitDeploy(signedDeploy)).rejects.toThrow(
            /Deploy failed: Server is unreachable/,
        );
    });

    it("rejects an empty acknowledgement instead of a deploy id", async () => {
        postMock().mockResolvedValue({ data: "" });

        await expect(createService().submitDeploy(signedDeploy)).rejects.toThrow(
            /Server did not return a valid deploy ID/,
        );
    });
});
