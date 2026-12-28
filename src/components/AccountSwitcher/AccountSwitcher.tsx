import React, { useState, useRef, useEffect, CSSProperties } from "react";
import styled, { css } from "styled-components";
import { truncateText } from "utils/textUtils";
import { AccountBalanceValue } from "components/AccountBalanceValue";
import CopyButton from "components/CopyButton";
import { useCopyToClipboard } from "hooks";

export interface AccountView {
    id: string;
    name: string;
    address: string;
}

const SwitcherContainer = styled.div<{
    $fullWidth?: boolean;
    $copyable?: boolean;
}>`
    position: relative;
    display: ${({ $copyable }) => ($copyable ? "inline-flex" : "inline-block")};
    align-items: center;

    ${({ $fullWidth }) =>
        $fullWidth &&
        css`
            width: 100%;
        `};
`;

const SwitcherButton = styled.button<{
    $layout?: "horizontal" | "vertical";
    $fullWidth: boolean;
    $disabled?: boolean;
    $compact?: boolean;
}>`
    display: flex;
    align-items: center;
    gap: 8px;
    height: ${({ $layout }) => ($layout === "vertical" ? "70px" : "30px")};
    padding: 0 12px;
    border: 1px solid ${({ theme }) => theme.border};
    border-radius: 6px;
    background: ${({ theme }) => theme.surface};
    color: ${({ theme }) => theme.text.primary};
    cursor: pointer;
    transition: all 0.2s ease;
    min-width: 180px;
    ${({ $fullWidth }) =>
        !$fullWidth &&
        css`
            max-width: 280px;
        `};
    text-align: left;
    ${({ $layout }) =>
        $layout &&
        css`
            padding: 7px;
        `};

    @media (max-width: 768px) {
        min-width: 140px;

        ${({ $fullWidth }) =>
            !$fullWidth &&
            css`
                max-width: 220px;
            `};
    }

    ${({ $compact }) =>
        $compact &&
        css`
            @media (max-width: 400px) {
                --account-name-max: 56px;
                min-width: 96px;
                padding: 0 8px;
                gap: 4px;
            }
        `};

    &:hover {
        background: ${({ theme }) => theme.primary + "10"};
        border-color: ${({ theme }) => theme.primary};
    }

    &:focus {
        outline: none;
        border-color: ${({ theme }) => theme.primary};
    }

    ${({ $fullWidth }) =>
        $fullWidth &&
        css`
            width: 100%;
        `};

    ${({ $disabled }) =>
        $disabled &&
        css`
            cursor: not-allowed;
            opacity: 0.6;

            &:hover {
                background: ${({ theme }) => theme.surface};
                border-color: ${({ theme }) => theme.border};
            }
        `};
`;

const AccountInfo = styled.div<{ $layout?: "horizontal" | "vertical" }>`
    flex: 1;
    display: flex;
    gap: 10px;
    align-items: center;
    overflow: hidden;

    ${({ $layout }) =>
        $layout === "vertical" &&
        css`
            width: 100%;
            flex-direction: column;
            align-items: flex-start;
            gap: 4px;
        `}
`;

const AccountName = styled.span`
    font-weight: bold;
    color: ${({ theme }) => theme.text.primary};
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 120px;

    @media (max-width: 768px) {
        max-width: var(--account-name-max, 80px);
    }
`;

const AccountAddress = styled.span<{
    $adaptive?: boolean;
    $layout?: "horizontal" | "vertical";
}>`
    font-size: 12px;
    color: ${({ theme }) => theme.text.primary};

    ${({ $adaptive }) =>
        $adaptive &&
        css`
            @media (max-width: 1024px) {
                display: none;
            }
        `}

    ${({ $layout }) =>
        $layout === "vertical" &&
        css`
            width: 100%;
            word-break: break-all;
        `}
`;

const AccountBalance = styled.span<{
    $adaptive?: boolean;
    $layout?: "horizontal" | "vertical";
}>`
    font-size: 12px;
    color: ${({ theme }) => theme.primary};
    font-weight: 500;
    flex-shrink: 0;
    white-space: nowrap;

    ${({ $adaptive }) =>
        $adaptive &&
        css`
            @media (max-width: 1024px) {
                display: none;
            }
        `}

    ${({ $layout }) =>
        $layout === "vertical" &&
        css`
            width: 100%;
            white-space: normal;
        `}
`;

const ChevronIcon = styled.span<{ $isOpen: boolean }>`
    font-size: 12px;
    transition: transform 0.2s ease;
    transform: rotate(${({ $isOpen }) => ($isOpen ? "180deg" : "0deg")});
`;

const CopyControl = styled.span`
    position: relative;
    display: flex;
    flex-shrink: 0;
    margin-left: 6px;

    && .copy-container {
        display: flex;
    }

    && .copy-button,
    && .copy-button:hover {
        position: static;
        transform: none;
    }

    && .copy-button {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 30px;
        height: 30px;
        padding: 0;
        border: 1px solid ${({ theme }) => theme.border};
        border-radius: 6px;
        background: ${({ theme }) => theme.surface};
        cursor: pointer;
    }
`;

const CopyStatus = styled.span<{ $isError: boolean }>`
    position: absolute;
    top: 100%;
    right: 0;
    z-index: 1001;
    margin-top: 4px;
    padding: 2px 8px;
    border: 1px solid ${({ theme }) => theme.border};
    border-radius: 4px;
    background: ${({ theme }) => theme.card};
    color: ${({ theme }) => theme.text.primary};
    font-size: 12px;
    font-weight: ${({ $isError }) => ($isError ? 700 : 400)};
    white-space: nowrap;
    pointer-events: none;

    &:empty {
        display: block;
        padding: 0;
        border: 0;
        background: none;
    }
`;

const Dropdown = styled.div<{
    $listDirection?: "top" | "bottom";
}>`
    position: absolute;
    ${({ $listDirection }) =>
        $listDirection === "top"
            ? css`
                  bottom: 100%;
                  top: auto;
                  margin-bottom: 4px;
              `
            : css`
                  top: 100%;
                  bottom: auto;
                  margin-top: 4px;
              `}
    left: 0;
    right: 0;
    background: ${({ theme }) => theme.card};
    border: 1px solid ${({ theme }) => theme.border};
    border-radius: 8px;
    box-shadow: ${({ theme }) => theme.shadowLarge};
    z-index: 1000;
    max-height: 300px;
    overflow-y: auto;
`;

const DropdownItem = styled.button<{
    $isSelected: boolean;
    $layout?: "horizontal" | "vertical";
}>`
    width: 100%;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 12px 16px;
    background: ${({ $isSelected, theme }) =>
        $isSelected ? theme.primary + "10" : "transparent"};
    border: none;
    border-bottom: 1px solid ${({ theme }) => theme.border};
    cursor: pointer;
    transition: all 0.2s ease;
    text-align: left;

    ${({ $layout }) =>
        $layout === "vertical" &&
        css`
            flex-direction: column;
            align-items: flex-start;
            gap: 4px;
        `}

    &:last-child {
        border-bottom: none;
    }

    &:hover {
        background: ${({ theme }) => theme.surface};
    }

    &:focus {
        outline: none;
        background: ${({ theme }) => theme.primary + "10"};
    }
`;

const EmptyState = styled.div`
    padding: 16px;
    text-align: center;
    color: ${({ theme }) => theme.text.secondary};
    font-size: 14px;
`;

const formatAddress = (address: string): string => {
    if (!address) return "";
    return `${address.substring(0, 6)}...${address.substring(
        address.length - 4,
    )}`;
};

interface IAccountSwitcherProps {
    accounts: AccountView[];
    selectedId?: string;
    onSelect: (accountId: string) => void;
    disabled?: boolean;
    adaptive?: boolean;
    layout?: "horizontal" | "vertical";
    fullWidth?: boolean;
    listDirection?: "top" | "bottom";
    wrapperStyle?: CSSProperties;
    copyable?: boolean;
}

export const AccountSwitcher: React.FC<IAccountSwitcherProps> = ({
    accounts,
    selectedId,
    onSelect,
    disabled = false,
    adaptive = true,
    layout = "horizontal",
    fullWidth = false,
    listDirection = "bottom",
    wrapperStyle,
    copyable = false,
}: IAccountSwitcherProps) => {
    const [isOpen, setIsOpen] = useState(false);
    const containerRef = useRef<HTMLDivElement>(null);

    const selectedAccount = accounts.find(
        (account) => account.id === selectedId,
    );

    const switcherButtonRef = useRef<HTMLButtonElement>(null);
    const clipboard = useCopyToClipboard(undefined, "copy-button");
    const copyFeedback = clipboard.isCopying
        ? "copying"
        : selectedAccount && clipboard.result?.value === selectedAccount.address
            ? clipboard.result.status
            : null;

    useEffect(() => {
        if (copyFeedback === "failed") {
            setIsOpen(false);
        }
    }, [copyFeedback]);


    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (
                containerRef.current &&
                !containerRef.current.contains(event.target as Node)
            ) {
                setIsOpen(false);
            }
        };

        document.addEventListener("mousedown", handleClickOutside);
        return () =>
            document.removeEventListener("mousedown", handleClickOutside);
    }, []);

    useEffect(() => {
        if (disabled) {
            setIsOpen(false);
        }
    }, [disabled]);

    const handleAccountSelect = (accountId: string) => {
        if (disabled) return;

        onSelect(accountId);
        setIsOpen(false);
    };

    const handleToggle = () => {
        if (disabled) return;

        setIsOpen((open) => !open);
    };

    const handleKeyDown = (event: React.KeyboardEvent) => {
        if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            handleToggle();
        } else if (event.key === "Escape") {
            setIsOpen(false);
        }
    };

    const handleContainerKeyDown = (event: React.KeyboardEvent) => {
        if (event.key === "Escape" && isOpen) {
            setIsOpen(false);
            switcherButtonRef.current?.focus();
        }
    };

    if (accounts.length === 0) {
        return null;
    }

    return (
        <SwitcherContainer
            style={wrapperStyle}
            $fullWidth={fullWidth}
            $copyable={copyable}
            ref={containerRef}
            onKeyDown={handleContainerKeyDown}
        >
            <SwitcherButton
                ref={switcherButtonRef}
                $compact={copyable}
                $fullWidth={fullWidth}
                $disabled={disabled}
                onClick={handleToggle}
                onKeyDown={handleKeyDown}
                $layout={layout}
                type="button"
                disabled={disabled}
                aria-expanded={isOpen}
            >
                <AccountInfo $layout={layout} className="account-info">
                    {selectedAccount ? (
                        <>
                            <AccountName
                                title={selectedAccount.name}
                            >
                                {truncateText(selectedAccount.name, 20)}
                            </AccountName>
                            <AccountAddress $adaptive={adaptive}>
                                <div className="text-4">
                                    {formatAddress(selectedAccount.address)}
                                </div>
                            </AccountAddress>
                        </>
                    ) : (
                        <AccountName>Select Account</AccountName>
                    )}
                    {selectedAccount && (
                        <AccountBalance
                            $adaptive={adaptive}
                        >
                            <h5>
                                <AccountBalanceValue
                                    accountId={selectedAccount.id}
                                />
                            </h5>
                        </AccountBalance>
                    )}
                </AccountInfo>
                {!disabled && <ChevronIcon $isOpen={isOpen}>▼</ChevronIcon>}
            </SwitcherButton>

            {isOpen && (
                <Dropdown $listDirection={listDirection}>
                    {accounts.length > 0 ? (
                        accounts.map((account) => (
                            <DropdownItem
                                key={account.id}
                                $isSelected={selectedId === account.id}
                                $layout={layout}
                                onClick={() => handleAccountSelect(account.id)}
                                type="button"
                                disabled={disabled}
                            >
                                <AccountInfo
                                    $layout={layout}
                                    className="account-info"
                                >
                                    <AccountName title={account.name}>
                                        {truncateText(
                                            account.name,
                                            layout === "vertical" ? 35 : 25,
                                        )}
                                    </AccountName>
                                    <AccountAddress
                                        $adaptive={adaptive}
                                        $layout={layout}
                                    >
                                        {formatAddress(account.address)}
                                    </AccountAddress>
                                </AccountInfo>
                                <AccountBalance
                                    $adaptive={adaptive}
                                    $layout={layout}
                                >
                                    <AccountBalanceValue accountId={account.id} />
                                </AccountBalance>
                            </DropdownItem>
                        ))
                    ) : (
                        <EmptyState>No accounts available</EmptyState>
                    )}
                </Dropdown>
            )}
            {copyable && selectedAccount && (
                <CopyControl onClickCapture={() => setIsOpen(false)}>
                    <CopyButton
                        dataToCopy={selectedAccount.address}
                        title="Copy address"
                        size={16}
                    />
                    <CopyStatus
                        role="status"
                        aria-live="polite"
                        $isError={copyFeedback === "failed"}
                    >
                        {copyFeedback === "copied" && "Address copied"}
                        {copyFeedback === "copying" && "Copying..."}
                        {copyFeedback === "failed" && "Copy failed"}
                    </CopyStatus>
                </CopyControl>
            )}
        </SwitcherContainer>
    );
};
