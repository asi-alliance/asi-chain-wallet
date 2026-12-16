import { Wallets } from "@asichain/asi-wallet-sdk";
import { Wallet, utils } from "ethers";
import {
    AsiNameResolutionError,
    IAsiNameProvider,
    deriveAsiAddressFromEthAddress,
    isAsiName,
    resolveAsiName,
} from "./asiNames";

// x402.asi on Ethereum mainnet; its key-derived ASI Chain address passes the SDK's validateAddress.
const X402_ETH = "0x0104c88Ea4f55c26df89F5cd3eC62F3C8288D69b";
const X402_ASI = "11112pDPJE5MXDERDQKLgqhvJBtBfwoFGfucxwHEgMPYdnP5S96Ndt";

const provider = (
    address: string | null,
    code = "0x",
): IAsiNameProvider & { resolveName: jest.Mock; getCode: jest.Mock } => ({
    resolveName: jest.fn().mockResolvedValue(address),
    getCode: jest.fn().mockResolvedValue(code),
});

describe("isAsiName", () => {
    test.each(["x402.asi", "Alice.ASI", " pay.alice.asi ", "a.asi"])(
        "accepts %p",
        (value) => expect(isAsiName(value)).toBe(true),
    );

    test.each([
        "",
        ".asi",
        "asi",
        "alice.eth",
        "alice .asi",
        ".alice.asi",
        "alice..asi",
        X402_ASI,
        X402_ETH,
    ])("rejects %p", (value) => expect(isAsiName(value)).toBe(false));
});

describe("deriveAsiAddressFromEthAddress", () => {
    test("derives the ASI Chain address of x402.asi", () => {
        expect(deriveAsiAddressFromEthAddress(X402_ETH)).toBe(X402_ASI);
        expect(deriveAsiAddressFromEthAddress(X402_ETH.toLowerCase())).toBe(X402_ASI);
    });

    test("matches the SDK derivation from the private key", () => {
        for (let i = 0; i < 10; i += 1) {
            const wallet = Wallet.createRandom();
            const fromKey = Wallets.deriveAddressFromPrivateKey(
                utils.arrayify(wallet.privateKey),
            );
            expect(deriveAsiAddressFromEthAddress(wallet.address)).toBe(fromKey);
        }
    });

    test("rejects a malformed Ethereum address", () => {
        expect(() => deriveAsiAddressFromEthAddress("0x1234")).toThrow();
    });
});

describe("resolveAsiName", () => {
    test("resolves a key-controlled account", async () => {
        const rpc = provider(X402_ETH.toLowerCase());
        await expect(resolveAsiName(" X402.asi ", rpc)).resolves.toEqual({
            name: "x402.asi",
            ethAddress: X402_ETH,
            asiAddress: X402_ASI,
        });
        expect(rpc.resolveName).toHaveBeenCalledWith("x402.asi");
        expect(rpc.getCode).toHaveBeenCalledWith(X402_ETH.toLowerCase());
    });

    test("accepts an EIP-7702 delegated account", async () => {
        const rpc = provider(X402_ETH, `0xef0100${"ab".repeat(20)}`);
        await expect(resolveAsiName("x402.asi", rpc)).resolves.toMatchObject({
            asiAddress: X402_ASI,
        });
    });

    test("refuses a smart contract wallet", async () => {
        const rpc = provider(X402_ETH, "0x608060405234801561001057600080fd5b50");
        await expect(resolveAsiName("safe.asi", rpc)).rejects.toThrow(
            /smart contract wallet/,
        );
    });

    test("refuses a name without an address", async () => {
        const rpc = provider(null);
        await expect(resolveAsiName("nobody.asi", rpc)).rejects.toThrow(
            "nobody.asi does not resolve to an address.",
        );
        expect(rpc.getCode).not.toHaveBeenCalled();
    });

    test("reports RPC failures without leaking provider errors", async () => {
        const rpc = provider(X402_ETH);
        rpc.resolveName.mockRejectedValue(new Error("missing response (requestBody=...)"));
        const result = resolveAsiName("x402.asi", rpc);
        await expect(result).rejects.toBeInstanceOf(AsiNameResolutionError);
        await expect(result).rejects.toThrow(/Could not resolve x402\.asi/);
    });

    test("refuses input that is not a .asi name", async () => {
        const rpc = provider(X402_ETH);
        await expect(resolveAsiName("alice.eth", rpc)).rejects.toThrow(
            "alice.eth is not a .asi name.",
        );
        expect(rpc.resolveName).not.toHaveBeenCalled();
    });
});
