import { walletEnv } from "config/walletEnv";
import blakejs from "blakejs";
import sha3 from "js-sha3";
import { providers, utils } from "ethers";
import { Address } from "@asichain/asi-wallet-sdk";

const { blake2bHex } = blakejs;
const { keccak256 } = sha3;

/**
 * `.asi` names (https://asinames.xyz) live on Ethereum mainnet in an
 * ENS-compatible registry, so ethers v5 resolves them once the provider's
 * network points `ensAddress` at that registry.
 */
export const ASI_NAMES_REGISTRY_ADDRESS =
    "0x0B37f0F4f16d495449a1B276d0e49a7b47778a61";
export const DEFAULT_ASI_NAMES_RPC_URL = "https://ethereum-rpc.publicnode.com";

const ASI_NAME_SUFFIX = ".asi";
// Same payload prefix as the SDK's WalletsService (ASI_CHAIN_PREFIX: coinId "000000" + version "00").
const ASI_ADDRESS_PREFIX = "00000000";
// EIP-7702: an account whose code is a delegation designator is still controlled by its key.
const EIP7702_DELEGATION_PREFIX = "0xef0100";

export const isAsiName = (value: string): boolean => {
    const name = value.trim().toLowerCase();
    return (
        name.endsWith(ASI_NAME_SUFFIX) &&
        name.length > ASI_NAME_SUFFIX.length &&
        !/\s/.test(name) &&
        !name.startsWith(".") &&
        !name.includes("..")
    );
};

/**
 * ASI Chain address of the key that controls `ethAddress`.
 *
 * ASI Chain keys use BIP-44 coin type 60, and the SDK's
 * `deriveAddressFromPublicKey` hashes the key's Ethereum address
 * (`keccak256(publicKey)[-20:]`). This is the second half of that derivation,
 * for callers that only have the Ethereum address.
 */
export const deriveAsiAddressFromEthAddress = (ethAddress: string): Address => {
    const normalized = utils.getAddress(ethAddress).slice(2).toLowerCase();
    const addressBaseHash = keccak256(utils.arrayify(`0x${normalized}`));
    const payload = `${ASI_ADDRESS_PREFIX}${addressBaseHash}`;
    const checksum = blake2bHex(utils.arrayify(`0x${payload}`), undefined, 32).slice(0, 8);

    return utils.base58.encode(`0x${payload}${checksum}`) as Address;
};

export interface IResolvedAsiName {
    name: string;
    ethAddress: string;
    asiAddress: Address;
}

export interface IAsiNameProvider {
    resolveName(name: string): Promise<string | null>;
    getCode(address: string): Promise<string>;
}

export const createAsiNamesProvider = (
    rpcUrl: string = walletEnv.REACT_APP_ASI_NAMES_RPC_URL?.trim() ||
        DEFAULT_ASI_NAMES_RPC_URL,
): IAsiNameProvider =>
    new providers.StaticJsonRpcProvider(rpcUrl, {
        name: "asi-names",
        chainId: 1,
        ensAddress: ASI_NAMES_REGISTRY_ADDRESS,
    });

let defaultProvider: IAsiNameProvider | undefined;

const getDefaultProvider = (): IAsiNameProvider => {
    if (!defaultProvider) defaultProvider = createAsiNamesProvider();
    return defaultProvider;
};

export class AsiNameResolutionError extends Error {}

/**
 * Resolves a `.asi` name to the ASI Chain address of the account it points at.
 *
 * Refuses names that resolve to a smart contract (a Safe or another
 * contract wallet): nobody holds a key for that address on ASI Chain, so
 * funds sent to the derived address would be stranded.
 */
export const resolveAsiName = async (
    value: string,
    provider: IAsiNameProvider = getDefaultProvider(),
): Promise<IResolvedAsiName> => {
    const name = value.trim().toLowerCase();
    if (!isAsiName(name)) {
        throw new AsiNameResolutionError(`${value.trim()} is not a .asi name.`);
    }

    let ethAddress: string | null;
    let code: string;
    try {
        ethAddress = await provider.resolveName(name);
        if (!ethAddress) {
            throw new AsiNameResolutionError(
                `${name} does not resolve to an address.`,
            );
        }
        code = await provider.getCode(ethAddress);
    } catch (error) {
        if (error instanceof AsiNameResolutionError) throw error;
        throw new AsiNameResolutionError(
            `Could not resolve ${name}. Check your connection and try again.`,
        );
    }

    const normalizedCode = code.toLowerCase();
    if (
        normalizedCode !== "0x" &&
        !normalizedCode.startsWith(EIP7702_DELEGATION_PREFIX)
    ) {
        throw new AsiNameResolutionError(
            `${name} points to a smart contract wallet, which has no key on ASI Chain. Ask the recipient for their ASI Chain address.`,
        );
    }

    return {
        name,
        ethAddress: utils.getAddress(ethAddress),
        asiAddress: deriveAsiAddressFromEthAddress(ethAddress),
    };
};
