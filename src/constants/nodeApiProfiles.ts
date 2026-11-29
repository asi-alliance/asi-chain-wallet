import { NodeApiProfile } from "@asichain/asi-wallet-sdk";

/**
 * The Wallet targets the current Rust node API by default. Scala remains
 * selectable for legacy networks, but it is no longer the default.
 */
export const DEFAULT_WALLET_NODE_API_PROFILE = NodeApiProfile.RUST;

export interface INodeApiProfileOption {
    id: string;
    value: string;
    label: string;
    additionalLabel?: string;
}

export const NODE_API_PROFILE_OPTIONS: INodeApiProfileOption[] = [
    {
        id: NodeApiProfile.RUST,
        value: NodeApiProfile.RUST,
        label: "Rust node",
        additionalLabel: "stable",
    },
    {
        id: NodeApiProfile.SCALA,
        value: NodeApiProfile.SCALA,
        label: "Scala node",
        additionalLabel: "legacy",
    },
];
