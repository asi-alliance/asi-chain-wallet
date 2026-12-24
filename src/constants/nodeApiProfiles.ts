import { NodeApiProfile } from "@asichain/asi-wallet-sdk";

// TODO: Remove these constants and their usages once the SDK drops support for the Scala node API profile, as API profile selection for custom networks will no longer be needed.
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
