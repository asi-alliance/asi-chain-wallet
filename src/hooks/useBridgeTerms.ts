import { asiDeployTerms } from "bridge/asi";
import type { AsiBridgeChain } from "bridge/routes";
import { useNodeStatus } from "store/WalletsStore/api";
import type { Network } from "types/wallet";

export function useBridgeTerms(network: Network, chain?: AsiBridgeChain) {
    const validator = useNodeStatus(chain && network.validatorUrl);
    const observer = useNodeStatus(chain && network.observerUrl);
    const refetch = () => {
        validator.refetch();
        observer.refetch();
    };
    if (!chain || !validator.currentData || !observer.currentData) return { refetch };
    try {
        if (!validator.currentData.connected || !observer.currentData.connected) {
            throw new Error("ASI node status is unavailable.");
        }
        const data = asiDeployTerms(network, chain, validator.currentData.body, observer.currentData.body);
        return { data, refetch };
    } catch (error) {
        return { error, isError: true, refetch };
    }
}
