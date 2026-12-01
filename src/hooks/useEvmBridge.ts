import { useQuery } from "@tanstack/react-query";
import { useAccount, useSwitchChain } from "wagmi";
import { getEvmBridgeState } from "bridge/evm";
import type { EvmBridgeChain } from "bridge/routes";

export function useEvmBridge(chain: EvmBridgeChain | undefined, isSource: boolean) {
    const account = useAccount();
    const switchChain = useSwitchChain();
    const { address } = account;
    const state = useQuery({
        queryKey: ["bridge-evm", chain?.chainId, chain?.bridge, chain?.token, address],
        queryFn: () => {
            if (!chain || !address) throw new Error("Connect the source EVM account.");
            return getEvmBridgeState(chain, address);
        },
        enabled: !!chain && !!address && isSource,
        refetchInterval: 15_000,
        retry: false,
    });
    return { account, switchChain, state };
}
