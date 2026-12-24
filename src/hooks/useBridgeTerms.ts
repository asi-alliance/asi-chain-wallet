import { asiDeployTerms } from "bridge/asi";
import type { AsiBridgeChain } from "bridge/routes";
import type { NodeStatus } from "sdk/SdkWalletService";
import { useNodeStatus } from "store/WalletsStore/api";
import type { Network } from "types/wallet";

function rateLimit(source: string, node?: NodeStatus) {
    if (!node?.limit) return "";
    const updated = node.lastSuccessAt;
    return `ASI ${source} requests are rate limited.` +
        (updated === undefined ? "" : ` Last updated at ${new Date(updated).toLocaleTimeString()}.`);
}

export function useBridgeTerms(network: Network, chain?: AsiBridgeChain) {
    const { currentData: validator, refetch: checkValidator } = useNodeStatus(chain && network.validatorUrl);
    const { currentData: observer, refetch: checkObserver } = useNodeStatus(chain && network.observerUrl);
    const refetch = () => {
        checkValidator();
        checkObserver();
    };
    if (!chain) return { refetch };
    const notice = [rateLimit("validator", validator), rateLimit("observer", observer)].filter(Boolean).join(" ");
    if (!validator || !observer) return { notice: notice || "Checking ASI node status…", refetch };
    if ((!validator.connected && !validator.limit) || (!observer.connected && !observer.limit)) {
        return { notice, error: new Error("ASI node status is unavailable."), isError: true, refetch };
    }
    try {
        const data = asiDeployTerms(network, chain, validator.body, observer.body);
        // A cached fee is for display only. Only current terms can enable a transfer.
        return notice ? { notice, fee: data.fee, refetch } : { data, fee: data.fee, refetch };
    } catch (error) {
        if (notice) return { notice, refetch };
        return { error, isError: true, refetch };
    }
}
