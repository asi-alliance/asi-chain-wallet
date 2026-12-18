import { usePageVisible } from "hooks/usePageVisible";
import { useLayoutEffect, useRef, useState } from "react";
import { useSelector } from "react-redux";
import { useNavigate } from "react-router-dom";
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatEther } from "viem";
import { skipToken } from "@reduxjs/toolkit/query";
import { fromAtomicAmount, isAddress as isAsiAddress, toExactAtomicAmount } from "@asichain/asi-wallet-sdk";
import styled from "styled-components";
import { Button, Card, CardContent, CardHeader, CardTitle, Input, PasswordModal, TransactionConfirmationModal } from "components";
import { ASIWalletSection } from "components/BridgeWalletSelector";
import CopyButton from "components/CopyButton";
import { EvmWalletConnect } from "components/EvmWalletConnect";
import { ReceiveIcon } from "components/Icons";
import { Label } from "components/Input/Input";
import { NetworkSelector } from "components/NetworkSelector";
import { Select } from "components/Select";
import {
    asiNetworkMatches,
    bridgeDeploymentForNetwork,
    bridgeWritesEnabled,
    configuredBridgeNetworkIds,
    isBridgeEvmAddress,
    withAsiShard,
} from "bridge/routes";
import type { BridgeRoute, EvmBridgeChain } from "bridge/routes";
import { exactBridgeAmounts } from "bridge/amounts";
import { getApiRoute, loadBridgeConfig, validateBridgeQuote } from "bridge/api";
import { AsiDeployTerms } from "bridge/asi";
import {
    awaitingSource, bridgeSourceKey, BridgeTransfer, newBridgeTransfer, readPendingBridgeSource, saveBridgeTransfer,
    requireClearBridgeSource, terminalTransfer, transferRoute, updateBridgeTransfer, withBridgeSourceLock,
} from "bridge/activity";
import { cancelEvmBridgeLock, estimateEvmBridgeFee, submitEvmBridge, verifyEvmRecoveryHash } from "bridge/evm";
import { disconnectEvmWallet, evmWalletConnectKey } from "bridge/evmWalletConnection";
import { useBridgeActivity } from "hooks/useBridgeActivity";
import { useEvmBridge } from "hooks/useEvmBridge";
import { useWalletSessionAction } from "hooks";
import { useAppDispatch } from "store/hooks";
import { networkOperationFinished, networkOperationStarted, selectIsNetworkOperationPending } from "store/NetworkActivity";
import {
    selectActiveWallet,
    selectSelectedAccount,
    selectSelectedNetwork,
    selectSelectedNetworkRevision,
} from "store/WalletsStore";
import { useGetBalanceQuery } from "store/WalletsStore/api";
import { bridgeLock, readAsiTerms } from "store/WalletsStore/thunks";

const BridgeContainer = styled.div`
    display: grid;
    gap: ${({ theme }) => theme.spacing["3xl"]};
    width: 100%;
    max-width: 600px;
    margin: 0 auto;
`;

const BridgeCard = styled(Card)`
    padding-bottom: ${({ theme }) => theme.spacing["4xl"]};

    @media (max-width: ${({ theme }) => theme.breakpoints.mobile}) {
        padding-bottom: ${({ theme }) => theme.spacing["3xl"]};
    }
`;

const BridgeCardContent = styled(CardContent)`
    display: grid;
    gap: ${({ theme }) => theme.spacing["3xl"]};
    min-width: 0;
`;

const FieldGroup = styled.div`
    display: grid;
    gap: ${({ theme }) => theme.spacing.md};
    min-width: 0;
`;

const RouteGrid = styled.div`
    display: grid;
    grid-template-columns:
        minmax(0, 1fr) ${({ theme }) => theme.sizes.control.field}
        minmax(0, 1fr);
    align-items: end;
    gap: ${({ theme }) => theme.spacing.md};

    @media (max-width: ${({ theme }) => theme.breakpoints.mobile}) {
        grid-template-columns: minmax(0, 1fr);
    }
`;

const AmountRow = styled.div`
    display: grid;
    grid-template-columns: minmax(0, 1fr) 60px;
    gap: ${({ theme }) => theme.spacing.md};
    align-items: start;
`;

const MaxButton = styled(Button)`
    width: 60px;
    min-width: 0;
    height: ${({ theme }) => theme.sizes.control.field};
    margin-top: calc(${({ theme }) => theme.typography.lineHeight.sm} + ${({ theme }) => theme.control.labelGap});
    padding: 0;
    font-size: ${({ theme }) => theme.typography.size.sm};
`;

const ActionButtons = styled.div`
    display: flex;
    flex-wrap: wrap;
    gap: ${({ theme }) => theme.spacing.md};
    justify-content: flex-start;
    align-items: center;

    @media (max-width: ${({ theme }) => theme.breakpoints.mobile}) {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
    }
`;

const LockButton = styled(Button)`
    min-width: min(220px, 100%);
`;

const StatusText = styled.div`
    color: ${({ theme }) => theme.text.secondary};
    font-size: ${({ theme }) => theme.typography.size.sm};
    line-height: ${({ theme }) => theme.typography.lineHeight.md};
    overflow-wrap: anywhere;
`;

const ErrorMessage = styled(StatusText)`
    padding: ${({ theme }) => theme.spacing.lg};
    border: 1px solid ${({ theme }) => theme.danger};
    border-radius: ${({ theme }) => theme.radii.md};
    background: ${({ theme }) => `${theme.danger}12`};
    color: ${({ theme }) => theme.dangerText};
`;

const ChainField = styled.div`
    min-width: 0;
`;

const TransferSummary = styled.dl`
    display: grid;
    gap: ${({ theme }) => theme.spacing.xs};
    margin: 0;
    color: ${({ theme }) => theme.text.secondary};
    font-size: ${({ theme }) => theme.typography.size.sm};
    line-height: ${({ theme }) => theme.typography.lineHeight.md};

    > div {
        display: flex;
        flex-wrap: wrap;
        justify-content: space-between;
        column-gap: ${({ theme }) => theme.spacing.lg};
    }

    dd {
        margin: 0;
        color: ${({ theme }) => theme.text.primary};
        overflow-wrap: anywhere;
    }
`;

const RecipientRow = styled.div`
    display: flex;
    align-items: center;
    gap: ${({ theme }) => theme.spacing.md};

    .copy-container {
        display: inline-flex;
        flex-shrink: 0;
    }

    .copy-button,
    .copy-button:hover {
        position: static;
        transform: none;
        cursor: pointer;
    }
`;

const RecipientValue = styled.span`
    min-width: 0;
    overflow-wrap: anywhere;
    font-size: ${({ theme }) => theme.typography.size.sm};
    line-height: ${({ theme }) => theme.typography.lineHeight.sm};
`;

const ChainArrow = styled.span`
    display: flex;
    align-items: center;
    justify-content: center;
    height: ${({ theme }) => theme.sizes.control.field};
    color: ${({ theme }) => theme.actionText};

    @media (max-width: ${({ theme }) => theme.breakpoints.mobile}) {
        height: ${({ theme }) => theme.spacing["3xl"]};

        > svg {
            transform: rotate(90deg);
        }
    }
`;

const TransferHistoryTitle = styled(CardTitle)`
    font-size: ${({ theme }) => theme.typography.size.xl};
    line-height: ${({ theme }) => theme.typography.lineHeight.xl};
`;

const TransferList = styled.ul`
    list-style: none;
    margin: 0;
    padding: 0;

    li {
        display: grid;
        gap: ${({ theme }) => theme.spacing.sm};
        padding: ${({ theme }) => theme.spacing.lg} 0;
        border-top: 1px solid ${({ theme }) => theme.border};
        overflow-wrap: anywhere;
    }
`;

const statusLabels: Record<BridgeTransfer["status"], string> = {
    prepared: "Preparing source submission",
    pending: "Waiting for source confirmation",
    unknown: "Source submission awaiting verification",
    "source-unverified": "Source outcome unverified",
    "source-failed": "Source lock failed",
    "source-confirmed": "Source lock confirmed · waiting for bridge",
    processing: "Source lock confirmed · bridge processing",
    "relay-error": "Source lock confirmed · bridge delivery needs attention",
    delivered: "Delivered",
};

const chainOption = ({ key, label }: BridgeRoute["source"]) => ({ id: key, value: key, label });
const errorMessage = (error: unknown) => {
    if (typeof error === "string") return error;
    return error instanceof Error ? error.message : "Bridge request failed.";
};

function routeIsAvailable(route: BridgeRoute, config: Awaited<ReturnType<typeof loadBridgeConfig>>): boolean {
    try {
        getApiRoute(route, config);
        return true;
    } catch {
        return false;
    }
}

function TransferId({ label, id, href }: { label: string; id: string; href?: string }) {
    return <div>{label} {href
        ? <a href={href} target="_blank" rel="noreferrer">{id}</a>
        : <code>{id}</code>}</div>;
}

const evmSubmissionKey = ["bridge-evm-submission"];
const evmCancellationKey = ["bridge-evm-cancellation"];

function EvmRecovery({ item, chain, connectorId, cancelDisabled, canStartWalletAction, replacement, onReplacement }: {
    item: BridgeTransfer; chain: EvmBridgeChain; connectorId?: string; cancelDisabled: boolean;
    canStartWalletAction: () => boolean;
    replacement?: string;
    onReplacement: (hash: string) => void;
}) {
    const [input, setInput] = useState("");
    const [error, setError] = useState("");
    const [busy, setBusy] = useState<"verify" | "cancel">();
    const cancellation = useMutation({
        mutationKey: evmCancellationKey,
        mutationFn: (connectorId: string) => {
            const key = `${chain.chainId}:${item.sender.toLowerCase()}`;
            return withBridgeSourceLock(key, async () => {
                const current = (await readPendingBridgeSource(key)).find(({ id }) => id === item.id);
                if (!current || current.status === "prepared") throw new Error("The source is no longer awaiting recovery.");
                return cancelEvmBridgeLock(chain, current, connectorId);
            });
        },
        networkMode: "always",
        retry: false,
    });

    const recover = async () => {
        setBusy("verify");
        setError("");
        try {
            await withBridgeSourceLock(item.sourceKey, async () => {
                const txId = await verifyEvmRecoveryHash(chain, item, input);
                if (!await updateBridgeTransfer(item, { txId, status: "pending", detail: undefined })) {
                    throw new Error("The transfer status changed. Check the current status.");
                }
            });
        } catch (failure) {
            setError(errorMessage(failure));
        } finally {
            setBusy(undefined);
        }
    };

    const cancel = async () => {
        if (!connectorId || !bridgeWritesEnabled || cancelDisabled || !canStartWalletAction()) return;
        setBusy("cancel");
        setError("");
        try {
            onReplacement(await cancellation.mutateAsync(connectorId));
        } catch (failure) {
            setError(errorMessage(failure));
        } finally {
            setBusy(undefined);
        }
    };

    return <FieldGroup>
        <StatusText>{chain.label} · {item.sender} · nonce {item.evmNonce}</StatusText>
        <Input id={`bridge-recovery-${item.id}`} label="Lock or replacement transaction hash"
            value={input} onChange={(event) => setInput(event.target.value)} error={error} disabled={!!busy} />
        <Button variant="secondary" size="small" loading={busy === "verify"} disabled={!!busy || !input.trim()}
            onClick={() => void recover()}>Verify hash</Button>
        {bridgeWritesEnabled && !connectorId && (
            <StatusText>Use the sending account on {chain.label} in your EVM wallet to request cancellation.</StatusText>
        )}
        {connectorId && bridgeWritesEnabled && <>
            <StatusText id={`bridge-cancellation-fee-${item.id}`}>
                Cancellation sends a 0 ETH transaction to your own address and costs a network fee in ETH on {chain.label}.
                Your wallet shows the fee before you confirm. The original Lock can still confirm first.
            </StatusText>
            <Button variant="secondary" size="small" loading={busy === "cancel"} disabled={!!busy || cancelDisabled}
                aria-describedby={`bridge-cancellation-fee-${item.id}`}
                onClick={() => void cancel()}>Request EVM cancellation</Button>
        </>}
        {replacement && <TransferId label="Cancellation submitted · waiting for confirmation"
            id={replacement} href={chain.txUrl?.(replacement)} />}
    </FieldGroup>;
}

export const Bridge = () => {
    const dispatch = useAppDispatch();
    const queryClient = useQueryClient();
    const navigate = useNavigate();
    const wallet = useSelector(selectActiveWallet);
    const account = useSelector(selectSelectedAccount);
    const network = useSelector(selectSelectedNetwork);
    const networkOperationPending = useSelector(selectIsNetworkOperationPending);
    const hasBridgeNetworks = configuredBridgeNetworkIds.length > 0;
    const networkRevision = useSelector(selectSelectedNetworkRevision);
    const [routeId, setRouteId] = useState<string>();
    const [amount, setAmount] = useState("");
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const [evmReplacements, setEvmReplacements] = useState<Record<string, string>>({});
    const submittingEvm = useIsMutating({ mutationKey: evmSubmissionKey }) > 0;
    const cancellingEvm = useIsMutating({ mutationKey: evmCancellationKey }) > 0;
    const connectingEvm = useIsMutating({ mutationKey: evmWalletConnectKey }) > 0;
    const guard = useRef(false);
    const [confirmation, setConfirmation] = useState<{
        amount: bigint; input: string; recipient: string; terms: AsiDeployTerms; revision: number;
    }>();
    const [confirmOpen, setConfirmOpen] = useState(false);

    const deployment = bridgeDeploymentForNetwork(network);
    const bridgeEnvironment = deployment?.environment;
    const bridgeRoutes = deployment?.routes ?? [];
    const apiBase = deployment?.apiBase;
    const canCheckRoutes = bridgeRoutes.length > 0 && !!apiBase;
    const config = useQuery({
        queryKey: ["bridge-config", bridgeEnvironment, apiBase],
        queryFn: () => {
            if (!apiBase) throw new Error("Bridge API is not configured.");
            return loadBridgeConfig(apiBase);
        },
        enabled: canCheckRoutes,
        staleTime: 30_000,
        retry: false,
        refetchInterval: ({ state }) => {
            const data = state.data;
            const hasAvailableRoute = data && bridgeRoutes.some((candidate) => routeIsAvailable(candidate, data));
            return canCheckRoutes && (state.status === "error" || (data && !hasAvailableRoute)) ? 15_000 : false;
        },
    });
    const apiConfig = config.data;
    const routes = apiConfig ? bridgeRoutes.filter((candidate) => routeIsAvailable(candidate, apiConfig)) : [];
    const route = routes.find((candidate) => candidate.id === routeId) ?? routes[0];
    const previousRoute = useRef<BridgeRoute>();
    useLayoutEffect(() => {
        const previous = previousRoute.current;
        previousRoute.current = route;
        if (previous && previous.environment === bridgeEnvironment && previous.id !== route?.id &&
            !routes.some((candidate) => candidate.id === previous.id)) {
            setRouteId(route?.id);
            setAmount("");
            setError(route ? "The selected route is no longer available. Review the route before sending." : "");
        }
    }, [bridgeEnvironment, route, routes]);
    const source = route?.source;
    const destination = route?.destination;
    const asiSource = source?.kind === "asi";
    const asiChain = source?.kind === "asi" ? source : destination?.kind === "asi" ? destination : undefined;
    const evmChain = source?.kind === "evm" ? source : destination?.kind === "evm" ? destination : undefined;
    const validNetwork = !!asiChain && asiNetworkMatches(asiChain, network);
    const evm = useEvmBridge(evmChain, source?.kind === "evm" && !!account && validNetwork);
    const evmAddress = evm.address;
    const canStartWalletAction = () => !guard.current && !networkOperationPending &&
        ![evmWalletConnectKey, evmCancellationKey, evmSubmissionKey]
            .some((mutationKey) => queryClient.isMutating({ mutationKey }));
    const recipient = (asiSource ? evmAddress : account?.address) ?? "";
    const sender = (asiSource ? account?.address : evmAddress) ?? "";
    const validRecipient = asiSource ? isBridgeEvmAddress(recipient) : isAsiAddress(recipient);
    const wrongEvmNetwork = !!evmAddress && !asiSource && evm.connection?.chainId !== evmChain?.chainId;
    const revision = useRef(0);
    useLayoutEffect(() => {
        revision.current += 1;
        return () => { revision.current += 1; };
    }, [route?.id, amount, recipient, sender, networkRevision, account?.id, wallet?.id,
        evm.connection?.connector.uid, evm.connection?.chainId]);

    useLayoutEffect(() => {
        setRouteId(undefined);
        setAmount("");
        setError("");
        setConfirmOpen(false);
        setConfirmation(undefined);
    }, [networkRevision]);

    const assertSelection = (expected: number) => {
        if (revision.current !== expected) {
            throw new Error("The transfer details changed. Review them and try again.");
        }
    };

    const visible = usePageVisible();
    const terms = useQuery({
        queryKey: ["bridge-asi-phlo", bridgeEnvironment, networkRevision, asiChain?.shardId],
        queryFn: () => {
            if (!asiChain) throw new Error("ASI network is unavailable.");
            return dispatch(readAsiTerms(network, asiChain));
        },
        enabled: visible && validNetwork && !!account,
        staleTime: 15_000,
        refetchInterval: 20_000,
        retry: false,
    });
    const balance = useGetBalanceQuery(
        asiSource && validNetwork && account ? { accountId: account.id, networkRevision } : skipToken,
    );
    const sourceKey = route && sender ? bridgeSourceKey(route, sender) : undefined;
    const activity = useBridgeActivity(bridgeEnvironment, account?.address, wallet?.id, account?.id,
        source?.kind === "evm" ? sourceKey : undefined);
    const transfers = activity.transfers ?? [];
    const blockingEvmIds = new Set(activity.pendingEvm.map(({ id }) => id));
    const recoveryItems = [
        ...transfers,
        ...activity.pendingEvm.filter((item) => !transfers.some(({ id }) => id === item.id)),
    ].filter((item) => (item.status === "unknown" || item.status === "pending") && item.evmNonce !== undefined)
        .flatMap((item) => {
            const chain = transferRoute(item)?.source;
            return chain?.kind === "evm" ? [{ item, chain }] : [];
        });
    const blockingRecoveries = recoveryItems.filter(({ item }) => blockingEvmIds.has(item.id));
    const canConnectForRecovery = bridgeWritesEnabled && recoveryItems.length > 0;

    let atomicAmount: bigint | undefined;
    let amountError: string | undefined;
    let available: bigint | undefined;
    try {
        if (asiSource && balance.currentData !== undefined && terms.data && source) {
            available = toExactAtomicAmount(balance.currentData, source.decimals) - terms.data.fee;
        } else if (!asiSource) {
            available = evm.state.data?.balance;
        }
        if (validNetwork && source && destination && amount.trim()) {
            const parsed = toExactAtomicAmount(amount.trim(), source.decimals);
            exactBridgeAmounts(parsed, source.decimals, destination.decimals);
            atomicAmount = parsed;
            if (available !== undefined && atomicAmount > available) {
                amountError = "Insufficient balance including the source fee.";
            }
        }
    } catch (failure) {
        amountError = errorMessage(failure);
    }

    const approval = !asiSource && atomicAmount !== undefined && evm.state.data !== undefined &&
        evm.state.data.allowance < atomicAmount;
    const evmLock = source?.kind === "evm" && route && evmAddress && atomicAmount !== undefined
        ? { chain: source, amount: atomicAmount, recipient, destination: route.destination.routeId,
            sender: evmAddress, approvalBlock: evm.approvalBlock }
        : undefined;
    const spender = evm.state.data?.vault;
    const approvalPending = !!evm.approvalHash && !evm.approvalResult;
    const { refreshingAllowance } = evm;
    const evmFee = useQuery({
        queryKey: ["bridge-evm-fee", bridgeEnvironment, evmLock?.chain.chainId, evmLock?.chain.bridge, route?.id,
            evmLock?.amount.toString(), recipient, evmAddress, spender, approval],
        queryFn: () => {
            if (!evmLock || !spender) throw new Error("EVM fee estimate is unavailable.");
            return estimateEvmBridgeFee(evmLock, spender, approval);
        },
        enabled: !!evmLock && !!spender && !!config.data && !amountError &&
            !wrongEvmNetwork && validNetwork && validRecipient && bridgeWritesEnabled &&
            !approvalPending && !refreshingAllowance,
        retry: false,
        refetchInterval: 15_000,
    });
    const hasPending = asiSource
        ? transfers.some((item) => awaitingSource(item.status) && item.sourceKey === sourceKey)
        : activity.hasPendingEvmSource;
    const ready = !!route && !!asiChain?.shardId && !!wallet && !!account && !!evmAddress && validRecipient && validNetwork &&
        !!config.data && !config.isError && !!atomicAmount && !amountError &&
        available !== undefined && available > 0n && activity.transfers !== undefined && !activity.isError && !hasPending &&
        !!terms.data && !terms.isError &&
        (asiSource ? !balance.isError :
            !approvalPending && !refreshingAllowance &&
            !!evm.state.data && !evm.state.isError && evm.state.data.gasBalance > 0n &&
            evmFee.data !== undefined && !evmFee.isError && evm.state.data.gasBalance >= evmFee.data && !wrongEvmNetwork);

    const cancelConfirmation = () => {
        setConfirmOpen(false);
        setConfirmation(undefined);
    };

    const asiAction = useWalletSessionAction({
        walletId: wallet?.id,
        action: async (password) => {
            if (!wallet || !account || !route || !confirmation || guard.current) {
                throw new Error("Review the bridge transfer details again.");
            }
            assertSelection(confirmation.revision);
            guard.current = true;
            dispatch(networkOperationStarted());
            try {
                await withBridgeSourceLock(bridgeSourceKey(route, account.address), () => dispatch(bridgeLock({
                    walletId: wallet.id, accountId: account.id, routeId: route.id, environment: route.environment,
                    recipient: confirmation.recipient, atomicAmount: confirmation.amount,
                    terms: confirmation.terms, networkRevision, password,
                    assertSelection: () => assertSelection(confirmation.revision),
                })));
            } finally {
                guard.current = false;
                dispatch(networkOperationFinished());
            }
        },
        onSuccess: () => { cancelConfirmation(); setAmount(""); },
        onError: (message) => { cancelConfirmation(); setError(message); },
    });

    const evmSubmission = useMutation({
        mutationKey: evmSubmissionKey,
        networkMode: "always",
        retry: false,
        mutationFn: async (currentRevision: number) => {
            if (!evmLock || !evm.connection || !route || !asiChain || !account || !atomicAmount) return;
            dispatch(networkOperationStarted());
            let walletOperationPending = true;
            try {
                const { sender } = evmLock;
                const connectorId = evm.connection.connector.uid;
                const sourceKey = bridgeSourceKey(route, sender);
                await withBridgeSourceLock(sourceKey, async () => {
                    await requireClearBridgeSource(sourceKey);
                    const [, asiTerms] = await Promise.all([validateBridgeQuote(route, atomicAmount), dispatch(readAsiTerms(network, asiChain))]);
                    let transfer: BridgeTransfer | undefined;
                    const hash = await submitEvmBridge(
                        evmLock, connectorId, approval, () => assertSelection(currentRevision),
                        approval ? undefined : {
                            prepare: async (nonce, startBlock) => {
                                const pending: BridgeTransfer = {
                                    ...newBridgeTransfer(withAsiShard(route, asiTerms.shardId), account.address, atomicAmount, sender, recipient, ""),
                                    evmNonce: nonce, evmStartBlock: startBlock.toString(), status: "prepared",
                                };
                                await saveBridgeTransfer(pending, true);
                                transfer = pending;
                            },
                            markSubmitting: async () => {
                                const changes = {
                                    status: "unknown" as const, detail: "The wallet has not acknowledged the EVM lock yet.",
                                };
                                if (!transfer || !await updateBridgeTransfer(transfer, changes)) {
                                    throw new Error("This bridge submission was interrupted before sending.");
                                }
                                transfer = { ...transfer, ...changes };
                            },
                            abort: async () => {
                                if (transfer) await updateBridgeTransfer(transfer, { status: "source-failed", detail: "EVM lock was not submitted." });
                            },
                        },
                    );
                    if (approval) {
                        const tracking = evm.trackApproval(hash);
                        walletOperationPending = false;
                        dispatch(networkOperationFinished());
                        await tracking;
                        return;
                    }
                    try {
                        if (transfer) await updateBridgeTransfer(transfer, { status: "pending", txId: hash, detail: undefined });
                    } catch {
                        throw new Error(`EVM transaction ${hash} was submitted. Bridge history could not save it.`);
                    }
                    if (revision.current === currentRevision) setAmount("");
                    void evm.state.refetch();
                });
            } finally {
                if (walletOperationPending) dispatch(networkOperationFinished());
            }
        },
        onError: (failure) => setError(errorMessage(failure)),
    });

    const submit = async () => {
        if (!ready || !bridgeWritesEnabled || !route || !asiChain || !account || !atomicAmount ||
            !canStartWalletAction()) return;
        const currentRevision = revision.current;
        setError("");
        if (source?.kind !== "asi") {
            evmSubmission.mutate(currentRevision);
            return;
        }
        guard.current = true;
        setBusy(true);
        try {
            const freshTerms = await dispatch(readAsiTerms(network, source));
            assertSelection(currentRevision);
            if (!balance.currentData || toExactAtomicAmount(balance.currentData, source.decimals) <
                atomicAmount + freshTerms.fee) {
                void terms.refetch();
                throw new Error("Insufficient ASI balance including the current maximum fee.");
            }
            setConfirmation({
                amount: atomicAmount, input: amount, recipient, terms: freshTerms, revision: currentRevision,
            });
            setConfirmOpen(true);
        } catch (failure) {
            setError(errorMessage(failure));
        } finally {
            setBusy(false);
            guard.current = false;
        }
    };

    const submissionBusy = busy || submittingEvm || networkOperationPending;
    const formBusy = (submissionBusy && !approvalPending) || connectingEvm || cancellingEvm || asiAction.isRunning || !!confirmation;
    const renderRecovery = ({ item, chain }: typeof recoveryItems[number]) => {
        const connectorId = evmAddress?.toLowerCase() === item.sender.toLowerCase() &&
            evm.connection?.chainId === chain.chainId ? evm.connection.connector.uid : undefined;
        return <EvmRecovery key={item.id} item={item} chain={chain} connectorId={connectorId}
            replacement={evmReplacements[item.id]}
            onReplacement={(hash) => setEvmReplacements((current) => ({ ...current, [item.id]: hash }))}
            cancelDisabled={submissionBusy || formBusy} canStartWalletAction={canStartWalletAction} />;
    };
    const approvalError = !submissionBusy && evm.approvalResult?.status === "reverted"
        ? "Token approval reverted. Check the transaction in your wallet, then try approving again."
        : !submissionBusy && evm.approvalResult?.status === "replaced"
            ? "Token approval was replaced or cancelled. Check the transaction in your wallet before trying again."
            : "";
    // The SDK keeps the HTTP status in the error message and drops the response body and headers.
    const balanceError = balance.isError
        ? typeof balance.error === "string" && balance.error.endsWith("Request failed with status code 503")
            ? "The server is busy. Please try again in 15 seconds."
            : "ASI source balance is unavailable."
        : "";
    const formError = error || approvalError ||
        (bridgeWritesEnabled && asiChain && !asiChain.shardId ? "Configure the ASI shard for this bridge deployment before sending." : "") ||
        (terms.isError ? errorMessage(terms.error) : "") || balanceError ||
        (evm.state.isError && !approvalPending && !refreshingAllowance ? errorMessage(evm.state.error) : "") ||
        (evmFee.isError && !approvalPending && !refreshingAllowance ? errorMessage(evmFee.error) : "");
    const routeStatus = config.isPaused ? "Waiting for a network connection to check bridge routes…"
        : config.isFetching ? "Checking available bridge routes…"
        : config.isError ? "Bridge configuration is temporarily unavailable. We’ll check again automatically."
        : "No bridge routes are currently available for this network. We’ll check again automatically.";
    const sourceOptions = Array.from(new Map(routes.map(({ source }) => [source.key, chainOption(source)])).values());
    const destinations = routes.filter((item) => item.source.key === source?.key);

    return (
        <BridgeContainer>
            <BridgeCard>
                <CardHeader><CardTitle>Bridge</CardTitle></CardHeader>
                <BridgeCardContent>
                    <FieldGroup>
                        {hasBridgeNetworks ? (
                            <ChainField>
                                <Label as="span" id="bridge-network-label">ASI network</Label>
                                <NetworkSelector id="bridge-network-select" aria-labelledby="bridge-network-label"
                                    placeholder="Choose an ASI network"
                                    builtinNetworkIds={configuredBridgeNetworkIds}
                                    variant="default" disabled={formBusy} onSwitchError={setError} />
                            </ChainField>
                        ) : (
                            <StatusText role="status">
                                Configure a bridge backend URL for Testnet or Internal Dev.
                            </StatusText>
                        )}
                        {hasBridgeNetworks && !canCheckRoutes && (
                            error ? <ErrorMessage role="alert">{error}</ErrorMessage> : (
                                <StatusText role="status">
                                    {!deployment ? "Select ASI Testnet or ASI Internal Dev." :
                                        "Bridge API and contracts are not configured for this ASI network."}
                                </StatusText>
                            )
                        )}
                        {canCheckRoutes && (config.isError || !route) && (
                            <>
                                <StatusText role="status">{routeStatus}</StatusText>
                                {!config.isPending && <div>
                                    <Button variant="secondary" size="small" disabled={config.isFetching || config.isPaused}
                                        onClick={() => void config.refetch()}>Check again</Button>
                                </div>}
                            </>
                        )}
                        {canCheckRoutes && error && (!account || !route) && <ErrorMessage role="alert">{error}</ErrorMessage>}
                    </FieldGroup>
                    {!account && <div><Button onClick={() => navigate("/accounts")}>Select an ASI account</Button></div>}
                    {account && route && <div><ASIWalletSection account={account} /></div>}
                    {evmAddress ? (
                        <FieldGroup>
                            <div>
                                <Button type="button" variant="secondary"
                                    disabled={submissionBusy || formBusy}
                                    onClick={() => {
                                        if (!canStartWalletAction()) return;
                                        disconnectEvmWallet();
                                        setError("");
                                    }}>
                                    Disconnect EVM wallet
                                </Button>
                            </div>
                        </FieldGroup>
                    ) : ((account && (route || canConnectForRecovery)) || evm.disconnected) && (
                        <FieldGroup>
                            <div><EvmWalletConnect disabled={submissionBusy || formBusy} /></div>
                            <StatusText>Connect again after a page reload or if your wallet disconnects.</StatusText>
                        </FieldGroup>
                    )}
                    {account && route && source && destination && (
                        <>
                            <RouteGrid role="group" aria-label="Bridge route">
                                <ChainField>
                                    <Label as="span" id="bridge-source-label">Source</Label>
                                    <Select id="bridge-source-chain" value={source.key} options={sourceOptions}
                                        disabled={formBusy} aria-labelledby="bridge-source-label"
                                        onChange={(key) => {
                                            const next = routes.find((item) => item.source.key === key);
                                            setRouteId(next?.id);
                                            setError("");
                                        }} />
                                </ChainField>
                                <ChainArrow aria-hidden="true"><ReceiveIcon size={24} /></ChainArrow>
                                <ChainField>
                                    <Label as="span" id="bridge-destination-label">Destination</Label>
                                    <Select id="bridge-destination-select" value={destination.key}
                                        options={destinations.map((item) => chainOption(item.destination))}
                                        disabled={formBusy} aria-labelledby="bridge-destination-label"
                                        onChange={(key) => { setRouteId(`${source.key}:${key}`); setError(""); }} />
                                </ChainField>
                            </RouteGrid>

                            {(!bridgeWritesEnabled || !validNetwork || formError || (asiSource && hasPending)) && (
                                <FieldGroup>
                                    {!bridgeWritesEnabled && <StatusText role="status">Bridge transfers are paused on this deployment.</StatusText>}
                                    {!validNetwork && <StatusText role="status">Select the configured {asiChain?.label} network.</StatusText>}
                                    {formError && <ErrorMessage role="alert">{formError}</ErrorMessage>}
                                    {asiSource && hasPending && <StatusText role="status">Check the pending source transaction before sending again.</StatusText>}
                                </FieldGroup>
                            )}
                            {source.kind === "evm" && approvalPending && evm.approvalHash && (
                                <FieldGroup>
                                    <StatusText role="status">
                                        <TransferId label={evm.approvalLookupFailed
                                            ? `Could not check approval on ${source.label}. Retrying…`
                                            : `Waiting for approval on ${source.label}`}
                                            id={evm.approvalHash} href={source.txUrl?.(evm.approvalHash)} />
                                    </StatusText>
                                    {submittingEvm && <StatusText>You can leave Bridge now. Wallet actions unlock after the initial approval check.</StatusText>}
                                    {!submissionBusy && (
                                        <div>
                                            <StatusText>Check your wallet before stopping. The original approval may still confirm.</StatusText>
                                            <Button variant="secondary" onClick={evm.stopTrackingApproval}>Stop waiting</Button>
                                        </div>
                                    )}
                                </FieldGroup>
                            )}

                            {wrongEvmNetwork && evmChain && (
                                <StatusText role="status">Switch to {evmChain.label} in your EVM wallet to continue.</StatusText>
                            )}

                            {recipient && (
                                <div>
                                    <Label as="span">Recipient address</Label>
                                    <RecipientRow>
                                        <RecipientValue id="bridge-recipient-address">{recipient}</RecipientValue>
                                        <CopyButton dataToCopy={recipient} title="Copy recipient address" size={16} />
                                    </RecipientRow>
                                </div>
                            )}

                            <FieldGroup>
                                <AmountRow>
                                    <Input id="bridge-amount-input" label="Amount" type="text" inputMode="decimal"
                                        value={amount} onChange={(event) => { setAmount(event.target.value); setError(""); }}
                                        placeholder="0.0" disabled={formBusy || !validNetwork} error={amountError}
                                        wrapperStyle={{ marginBottom: 0 }} />
                                    <MaxButton variant="secondary" disabled={formBusy || !validNetwork || available === undefined || available <= 0n}
                                        onClick={() => {
                                            if (available !== undefined) setAmount(fromAtomicAmount(available, source.decimals));
                                            setError("");
                                        }}>Max</MaxButton>
                                </AmountRow>
                                {(available !== undefined || (asiSource && terms.data) ||
                                    (!asiSource && evmFee.data !== undefined) || (atomicAmount !== undefined && !amountError)) && (
                                    <TransferSummary>
                                        {available !== undefined && (
                                            <div>
                                                <dt>Available to bridge</dt>
                                                <dd>{fromAtomicAmount(available > 0n ? available : 0n, source.decimals)} ASI</dd>
                                            </div>
                                        )}
                                        {asiSource && terms.data && (
                                            <div>
                                                <dt>Maximum ASI fee</dt>
                                                <dd>{fromAtomicAmount(terms.data.fee, source.decimals)} ASI</dd>
                                            </div>
                                        )}
                                        {!asiSource && evmFee.data !== undefined && (
                                            <div>
                                                <dt>Estimated {approval ? "approval" : "lock"} fee</dt>
                                                <dd>{formatEther(evmFee.data)} ETH</dd>
                                            </div>
                                        )}
                                        {atomicAmount !== undefined && !amountError && (
                                            <div>
                                                <dt>Recipient gets</dt>
                                                <dd>{fromAtomicAmount(
                                                    exactBridgeAmounts(atomicAmount, source.decimals, destination.decimals).destination,
                                                    destination.decimals,
                                                )} ASI</dd>
                                            </div>
                                        )}
                                    </TransferSummary>
                                )}
                                {!asiSource && evm.state.data && (evm.state.data.gasBalance === 0n ||
                                    (evmFee.data !== undefined && evm.state.data.gasBalance < evmFee.data)) && (
                                    <StatusText role="status">Insufficient ETH for the source network fee.</StatusText>
                                )}
                            </FieldGroup>
                            <ActionButtons>
                                <LockButton id="bridge-transaction-button" onClick={() => void submit()}
                                    loading={(submissionBusy && !approvalPending) || asiAction.isRunning}
                                    aria-describedby={!asiSource && hasPending ? "bridge-lock-status" : undefined}
                                    disabled={!ready || formBusy || !bridgeWritesEnabled}>
                                    {approvalPending ? "Approval pending" : refreshingAllowance ? "Updating allowance…"
                                        : approval ? "Approve ASI" : `Lock on ${source.label}`}
                                </LockButton>
                                <Button variant="secondary" disabled={formBusy || !amount}
                                    onClick={() => { setAmount(""); setError(""); }}>Clear amount</Button>
                            </ActionButtons>
                            {source.kind === "evm" && hasPending && (
                                <FieldGroup as="section" aria-label="Lock recovery">
                                    <StatusText id="bridge-lock-status" role="status">
                                        A previous Lock on {source.label} must be resolved before you can send again from this account.
                                        {activity.pendingEvm.map((item) => {
                                            const chain = transferRoute(item)?.source ?? source;
                                            const status = item.status === "prepared" ? statusLabels.prepared : item.txId
                                                ? "Waiting for network confirmation" : "Wallet submission status is unknown";
                                            return <div key={item.id}>
                                                {fromAtomicAmount(BigInt(item.amount), chain.decimals)} ASI · {status}
                                                {item.txId && <TransferId label="Source" id={item.txId} href={chain.txUrl?.(item.txId)} />}
                                            </div>;
                                        })}
                                    </StatusText>
                                    <ActionButtons>
                                        <Button variant="secondary" size="small" loading={activity.isFetching}
                                            onClick={() => void activity.refetch()}>Check Lock status</Button>
                                    </ActionButtons>
                                    {!submittingEvm && blockingRecoveries.length > 0 && (
                                        <details>
                                            <summary>Recovery options</summary>
                                            {blockingRecoveries.some(({ item }) => !item.txId) && (
                                                <StatusText>If the previous Lock request is still open in your wallet, decline it before requesting cancellation.</StatusText>
                                            )}
                                            {blockingRecoveries.map(renderRecovery)}
                                        </details>
                                    )}
                                </FieldGroup>
                            )}
                            {refreshingAllowance && <StatusText role="status">Approval confirmed. Updating allowance…</StatusText>}
                            {evm.approvalResult?.status === "confirmed" && !refreshingAllowance && !hasPending && !submittingEvm &&
                                !!evm.state.data && !evm.state.isError && !approval && !!atomicAmount && (
                                <StatusText role="status">Approval confirmed. Select Lock on {source.label} to start the transfer.</StatusText>
                            )}
                        </>
                    )}
                </BridgeCardContent>
            </BridgeCard>

            {account && (route || transfers.length > 0 || recoveryItems.length > 0) && (
                <BridgeCard>
                    <CardHeader><TransferHistoryTitle as="h2">Bridge transfers</TransferHistoryTitle></CardHeader>
                    <BridgeCardContent>
                        {activity.isError || activity.unavailable
                            ? <StatusText role="status">Some transfer statuses are temporarily unavailable.</StatusText> : null}
                        {!transfers.length && !activity.isPending && !activity.isError && <StatusText>No bridge transfers for this account.</StatusText>}
                        {transfers.some((item) => !terminalTransfer(item) && !blockingEvmIds.has(item.id)) && (
                            <div>
                                <Button variant="secondary" size="small" loading={activity.isFetching}
                                    onClick={() => void activity.refetch()}>Check status</Button>
                            </div>
                        )}
                        {transfers.length > 0 && <TransferList>
                            {transfers.map((item) => {
                                const original = transferRoute(item);
                                return <li key={item.id}>
                                    <strong>{original ? `${original.source.label} → ${original.destination.label}` : item.routeId}</strong>
                                    <span>{fromAtomicAmount(BigInt(item.amount), original?.source.decimals ?? 18)} ASI</span>
                                    <span>{statusLabels[item.status]}</span>
                                    {item.detail && <span>{item.detail}</span>}
                                    {item.txId && <TransferId label="Source" id={item.txId} href={original?.source.txUrl?.(item.txId)} />}
                                    {item.destinationTx && (
                                        <TransferId label="Destination" id={item.destinationTx}
                                            href={original?.destination.txUrl?.(item.destinationTx)} />
                                    )}
                                </li>;
                            })}
                        </TransferList>}
                        {recoveryItems.filter(({ item }) => !blockingEvmIds.has(item.id)).map(renderRecovery)}
                    </BridgeCardContent>
                </BridgeCard>
            )}

            <TransactionConfirmationModal
                isOpen={confirmOpen && !!confirmation}
                onClose={cancelConfirmation}
                onConfirm={() => { setConfirmOpen(false); void asiAction.run(); }}
                amount={confirmation?.input ?? ""}
                recipient={confirmation?.recipient ?? ""}
                senderAddress={account?.address ?? ""}
                senderName={account?.name ?? ""}
                maxFee={confirmation?.terms.fee ?? 0n}
                nativeTokenDecimals={source?.decimals ?? 18}
                feeLabel={confirmation ? `up to ${fromAtomicAmount(confirmation.terms.fee, source?.decimals ?? 18)}` : ""}
                feeDetailLabel="Estimated maximum fee"
                totalLabel="Maximum total"
                loading={asiAction.isRunning}
            />
            <PasswordModal {...asiAction.passwordPrompt} onClose={() => {
                asiAction.passwordPrompt.onClose();
                cancelConfirmation();
            }} title="Enter password to sign transaction"
                description="Unlock your wallet to sign this bridge transfer." />
        </BridgeContainer>
    );
};
