import axios from "axios";
import type { SignedResult } from "@asichain/asi-wallet-sdk";
import { RChainService } from "../rchain";

jest.mock("axios", () => ({
    __esModule: true,
    __request: jest.fn(),
    default: {
        create: jest.fn(),
        post: jest.fn(),
    },
}));

const requestMock = (): jest.Mock =>
    (jest.requireMock("axios") as { __request: jest.Mock }).__request;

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
            request: requestMock(),
        }));
    });

    it("posts the signed deploy as JSON to the validator deploy route", async () => {
        requestMock().mockResolvedValue({
            data: "Success!\nDeployId is: 30440220",
        });

        await createService().submitDeploy(signedDeploy);

        expect(requestMock()).toHaveBeenCalledTimes(1);
        expect(requestMock()).toHaveBeenCalledWith({
            method: "POST",
            url: "/api/deploy",
            data: signedDeploy,
            headers: undefined,
        });
    });

    it("shares an in-flight shard lookup and refreshes it for the next preparation", async () => {
        const get = jest.fn().mockResolvedValueOnce({ data: { shardId: "first", minPhloPrice: "100000000000" } })
            .mockResolvedValueOnce({ data: { shardId: "second", minPhloPrice: "2" } });
        (axios.create as jest.Mock).mockImplementation(() => ({ request: requestMock(), get }));
        requestMock().mockResolvedValue({ data: [{ blockNumber: 8 }] });
        const sign = jest.fn().mockResolvedValue(signedDeploy);
        const service = createService();
        const prepared = await Promise.all([service.prepareDeploy("Nil", sign), service.prepareDeploy("Nil", sign)]);
        expect(prepared.map(tx => tx.webDeploy.data.shardId)).toEqual(["first", "first"]);
        expect(prepared.map(tx => tx.webDeploy.data.phloPrice)).toEqual([100_000_000_000, 100_000_000_000]);
        expect(get).toHaveBeenCalledTimes(1);
        await expect(service.prepareDeploy("Nil", sign)).resolves.toMatchObject({
            webDeploy: { data: { shardId: "second", phloPrice: 2 } },
        });
        expect(get).toHaveBeenCalledTimes(2);
    });

    it("rechecks the validator after falling back to a configured shard", async () => {
        const get = jest.fn().mockRejectedValueOnce(new Error("Status unavailable"))
            .mockResolvedValueOnce({ data: { shardId: "other" } });
        (axios.create as jest.Mock).mockImplementation(() => ({ request: requestMock(), get }));
        requestMock().mockResolvedValue({ data: [{ blockNumber: 8 }] });
        const sign = jest.fn().mockResolvedValue(signedDeploy);
        const service = new RChainService("https://validator.test", undefined, undefined, "root");

        await expect(service.prepareDeploy("Nil", sign)).resolves.toMatchObject({
            webDeploy: { data: { shardId: "root" } },
        });
        await expect(service.prepareDeploy("Nil", sign)).rejects.toThrow(/does not match the configured shard/);
        expect(sign).toHaveBeenCalledTimes(1);
    });

    it("surfaces an HTTP refusal with its status and body", async () => {
        requestMock().mockRejectedValue({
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
        requestMock().mockRejectedValue({
            request: {},
            code: "ERR_NETWORK",
            message: "Network Error",
        });

        await expect(createService().submitDeploy(signedDeploy)).rejects.toThrow(
            /Deploy failed: Server is unreachable/,
        );
    });

    it("rejects an empty acknowledgement instead of a deploy id", async () => {
        requestMock().mockResolvedValue({ data: "" });

        await expect(createService().submitDeploy(signedDeploy)).rejects.toThrow(
            /Server did not return a valid deploy ID/,
        );
    });
});
