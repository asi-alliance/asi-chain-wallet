import axios from "axios";
import { Buffer } from "buffer";
import { SignerService, type SignedResult } from "@asichain/asi-wallet-sdk";
import { RChainService } from "../rchain";

// Use the browser Buffer polyfill so SDK byte arrays belong to the same realm as jsdom's Uint8Array.
jest.mock("buffer", () => jest.requireActual("buffer/"));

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

    it("submits only the verified canary wire fields and refuses a changed deploy ID", async () => {
        // The SDK's public canary-signing-vectors.json fixture for Nil.
        const deployer = "040556bbb6089a1452155255e7561603222a118969dd00a5f38b8a9c4d75adfde81ddd3dcf5983d9130a7ed0aef23edc61ab1a5a103956aa40c7b04cd243c8b44f";
        const signature = "3044022001fb8314a1bf58811125bbfcf3203903cf0db7184273a278a35e6fb5abeecc75022048f9ef35b6ce95e72d05c41cb216eb3ff2d189228e9c3a0b1971b0e826de2688";
        const data = {
            term: "Nil", phloPrice: "1", phloLimit: 500000, timestamp: 1800000000000,
            validAfterBlockNumber: 42, shardId: "root", expiration_timestamp: null,
        };
        const signed = SignerService.finishDeploy(data, Buffer.from(deployer, "hex"), Buffer.from(signature, "hex"));
        postMock().mockResolvedValue({ data: signature });
        await createService().submitDeploy(signed);
        expect(postMock()).toHaveBeenCalledWith("/api/deploy", { data, deployer, signature, sigAlgorithm: "secp256k1" });
        await expect(createService().submitDeploy({ ...signed, deployId: "00" })).rejects.toThrow(/identity/);
        expect(postMock()).toHaveBeenCalledTimes(1);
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
