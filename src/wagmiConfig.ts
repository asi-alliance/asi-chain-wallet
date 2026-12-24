import { walletEnv } from "config/walletEnv";
import { connectorsForWallets } from "@rainbow-me/rainbowkit";
import { injectedWallet } from "@rainbow-me/rainbowkit/wallets";
import { createConfig, http } from "wagmi";
import { sepolia, baseSepolia } from "wagmi/chains";

const connectors = connectorsForWallets(
    [
        {
            groupName: "Recommended",
            wallets: [injectedWallet],
        },
    ],
    {
        appName: "ASI Wallet Bridge",
        projectId:
            walletEnv.REACT_APP_WALLETCONNECT_PROJECT_ID ||
            "asi-wallet-bridge",
    },
);

export const wagmiConfig = createConfig({
    connectors,
    chains: [sepolia, baseSepolia],
    transports: {
        [sepolia.id]: http(),
        [baseSepolia.id]: http(),
    },
    // Hydrate once on mount, without clearing connections when App renders again.
    ssr: true,
});
