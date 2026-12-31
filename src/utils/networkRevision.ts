import type { Network } from "types/wallet";

export const NETWORK_CONFIGURATION_CHANGED_ERROR =
    "The network configuration changed while the request was running";

export const getNetworkRevision = ({
    id,
    validatorUrl,
    observerUrl,
    indexerUrl,
    nodeApiProfile,
    shardId,
    nativeTokenDecimals,
    protocol7,
}: Network): string =>
    JSON.stringify([
        id,
        validatorUrl,
        observerUrl,
        indexerUrl,
        nodeApiProfile,
        shardId,
        nativeTokenDecimals,
        ...(protocol7 ? [protocol7] : []),
    ]);
