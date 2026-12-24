import { useState } from "react";
import { useIsMutating, useMutation, useQueryClient } from "@tanstack/react-query";
import styled from "styled-components";
import { BaseError, UserRejectedRequestError } from "viem";
import { useConfig, useConnectors } from "wagmi";
import type { Connector } from "wagmi";
import { connectEvmWallet, evmWalletConnectKey } from "bridge/evmWalletConnection";
import { Button } from "components/Button";
import { ModalWindow } from "components/ModalWindow";

const WalletOptions = styled.div`
    display: grid;
    gap: ${({ theme }) => theme.spacing.md};
`;

const WalletButton = styled(Button)`
    justify-content: flex-start;

    > span {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
`;

const WalletIcon = styled.img`
    width: 24px;
    height: 24px;
    flex-shrink: 0;
    border-radius: ${({ theme }) => theme.radii.xs};
`;

const Message = styled.p`
    margin: 0;
    color: ${({ theme }) => theme.text.secondary};
    overflow-wrap: anywhere;
`;

const ConnectionError = styled(Message)`
    color: ${({ theme }) => theme.dangerText};
`;

export function EvmWalletConnect({ disabled = false }: { disabled?: boolean }) {
    const [isOpen, setIsOpen] = useState(false);
    const config = useConfig();
    const connectors = useConnectors();
    const queryClient = useQueryClient();
    const connecting = useIsMutating({ mutationKey: evmWalletConnectKey }) > 0;
    const [error, setError] = useState("");

    const wallets = connectors.filter((connector) =>
        connector.id !== "injected" || ("ethereum" in window && !!window.ethereum),
    );

    const connection = useMutation({
        mutationKey: evmWalletConnectKey,
        networkMode: "always",
        retry: false,
        mutationFn: (connector: Connector) => connectEvmWallet(config, connector),
        onSuccess: () => setIsOpen(false),
        onError: (cause) => {
            setError(cause instanceof UserRejectedRequestError
                ? "Connection was declined. Select a wallet to try again."
                : cause instanceof BaseError
                    ? cause.shortMessage
                    : "Could not connect to the wallet. Try again.");
        },
    });
    const pendingWallet = connection.isPending ? connection.variables : undefined;

    const walletName = (connector: Connector) =>
        connector.id === "injected"
            ? "Browser Wallet"
            : connector.name?.trim() || connector.id?.trim() || "Browser Wallet";

    return (
        <>
            <Button type="button" disabled={disabled || connecting} onClick={() => {
                if (!pendingWallet) setError("");
                setIsOpen(true);
            }}>
                Connect EVM wallet
            </Button>
            <ModalWindow isOpen={isOpen} onClose={() => setIsOpen(false)} title="Connect EVM wallet" maxWidth="440px">
                <WalletOptions>
                    {wallets.length ? (
                        wallets.map((connector) => (
                            <WalletButton key={connector.uid} type="button" size="medium" variant="secondary"
                                disabled={disabled || connecting || !!pendingWallet} loading={pendingWallet === connector}
                                onClick={() => {
                                    if (queryClient.isMutating({ mutationKey: evmWalletConnectKey })) return;
                                    setError("");
                                    connection.mutate(connector);
                                }}>
                                {connector.icon?.startsWith("data:image/") &&
                                    <WalletIcon src={connector.icon} alt="" />}
                                <span>{walletName(connector)}</span>
                            </WalletButton>
                        ))
                    ) : (
                        <Message role="status">
                            No EVM wallet detected. Install or enable a compatible browser wallet, then reopen this window.
                        </Message>
                    )}
                    {pendingWallet && <Message role="status">Confirm the connection in {walletName(pendingWallet)}.</Message>}
                    {error && <ConnectionError role="alert">{error}</ConnectionError>}
                </WalletOptions>
            </ModalWindow>
        </>
    );
}
