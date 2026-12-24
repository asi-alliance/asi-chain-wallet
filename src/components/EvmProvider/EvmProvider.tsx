import { PropsWithChildren, ReactElement } from "react";
import { WagmiProvider } from "wagmi";
import { wagmiConfig } from "wagmiConfig";

export const EvmProvider = ({ children }: PropsWithChildren): ReactElement => {
    return (
        <WagmiProvider config={wagmiConfig} reconnectOnMount={false}>
            {children}
        </WagmiProvider>
    );
};
