import { CSSProperties, ReactElement, useRef, useState } from "react";
import { useSelector } from "react-redux";
import styled, { css } from "styled-components";
import { Button } from "components/Button";
import { ReloadIcon } from "components/Icons";
import { selectSelectedNetworkNativeTokenDecimals } from "store/WalletsStore";
import {
    BALANCE_PLACEHOLDER,
    formatBalanceCard,
    formatBalanceExact,
    formatBalanceFullAmount,
} from "utils/balanceUtils";

interface IAccountBalanceProps {
    balance?: string;
    loading?: boolean;
    onRefresh?: () => void;
    isSelected?: boolean;
    /** Dark amount text for surface cards (Wallet Current); default is brand green. */
    neutralAmount?: boolean;
    compactLabel?: boolean;
    style?: CSSProperties;
    refreshButtonId?: string;
    refreshAriaLabel?: string;
    /** Enables the click-to-expand full precision toggle (ASI balances). */
    showFullPrecision?: boolean;
}

const AmountBalanceCard = styled.div<{ $showFullPrecision: boolean }>`
    margin-bottom: 24px;

    ${({ $showFullPrecision }) =>
        $showFullPrecision &&
        css`
            width: 100%;
            min-width: 0;
            container-type: inline-size;
        `}
`;

const AmountBalanceWrapper = styled.div`
    display: flex;
    align-items: center;
    min-height: ${({ theme }) => theme.sizes.iconButton.large};
`;

// Keep the row height stable and allow either precision to scroll when needed.
const AmountBalanceInfo = styled.div<{ $scrollable: boolean }>`
    display: flex;
    flex: 1;
    align-items: center;
    min-width: 0;
    min-height: ${({ theme }) => theme.sizes.iconButton.large};

    ${({ $scrollable }) =>
        $scrollable &&
        css`
            height: ${({ theme }) => theme.sizes.iconButton.large};
            line-height: ${({ theme }) => theme.typography.lineHeight.lg};
            overflow-x: auto;
            overflow-y: hidden;
            scrollbar-width: thin;
        `}
`;

const amountColor = ({
    $isSelected,
    $neutralAmount,
    theme,
}: {
    $isSelected: boolean;
    $neutralAmount: boolean;
    theme: {
        colors: { primary: string; background: { secondary: string } };
        control: { neutralText: string };
    };
}): string => {
    if ($isSelected) {
        return theme.colors.background.secondary;
    }

    return $neutralAmount ? theme.control.neutralText : theme.colors.primary;
};

const amountTextStyles = css<{
    $isSelected: boolean;
    $neutralAmount: boolean;
    $isExpanded: boolean;
}>`
    display: inline;
    margin-right: 4px;
    // Fit the 18-decimal value on one line; the clamp shrinks it on narrow screens.
    font-size: ${({ $isExpanded, theme }) =>
        $isExpanded
            ? `clamp(11px, 3.4vw, ${theme.typography.size.lg})`
            : `var(--account-balance-compact-max-size, ${theme.typography.size.displayLarge})`};
    font-weight: 700;
    line-height: inherit;
    letter-spacing: inherit;
    text-align: left;
    color: ${amountColor};
`;

const AccountBalanceAmount = styled.span<{
    $isSelected: boolean;
    $neutralAmount: boolean;
    $isExpanded: boolean;
}>`
    ${amountTextStyles}
    overflow-wrap: anywhere;
`;

const AccountBalanceToggle = styled.button<{
    $isSelected: boolean;
    $neutralAmount: boolean;
    $isExpanded: boolean;
}>`
    ${amountTextStyles}
    padding: 0;
    border: 0;
    background: none;
    font-family: inherit;
    cursor: pointer;
    white-space: nowrap;
    flex-shrink: 0;
    line-height: ${({ $isExpanded, theme }) =>
        $isExpanded
            ? theme.typography.lineHeight.lg
            : `clamp(${theme.typography.lineHeight.lg}, 0.9em, ${theme.typography.lineHeight.xl})`};

    ${({ $isExpanded }) =>
        !$isExpanded &&
        css`
            /* Leave room for Refresh and ASI before sizing the compact amount. */
            font-size: ${({ theme }) => `clamp(
                ${theme.typography.size.xs},
                calc((100cqi - ${theme.sizes.iconButton.large} - 3rem) / 6.25),
                var(--account-balance-compact-max-size, ${theme.typography.size.displayLarge})
            )`};
        `}

    &:hover {
        text-decoration: underline;
        text-decoration-thickness: 2px;
        text-underline-offset: 4px;
    }

    &:focus-visible {
        outline: 2px solid ${({ theme }) => theme.focusRing};
        outline-offset: -2px;
        border-radius: ${({ theme }) => theme.radii.xs};
    }
`;

const AccountCurrency = styled.span<{
    $isSelected: boolean;
    $neutralAmount: boolean;
}>`
    font-size: 1.5rem;
    font-weight: 700;
    color: ${amountColor};
`;

const LabelFirst = styled.div<{
    $isSelected: boolean;
    $compact: boolean;
}>`
    font-size: ${({ $compact, theme }) =>
        $compact ? theme.typography.size.xs : "inherit"};
    line-height: ${({ $compact, theme }) =>
        $compact ? theme.typography.lineHeight.xs : "inherit"};
    font-weight: ${({ $compact, theme }) =>
        $compact ? theme.typography.weight.bold : 400};
    color: ${({ $isSelected, theme }) =>
        !$isSelected ? theme.text.primary : theme.colors.background.secondary};
`;

const CustomReloadIcon = styled(ReloadIcon)<{ $isSelected: boolean }>`
    color: ${({ $isSelected, theme }) =>
        !$isSelected ? theme.text.primary : theme.colors.background.secondary};
`;

export const AccountBalance = ({
    balance,
    loading = false,
    onRefresh,
    isSelected = false,
    neutralAmount = false,
    compactLabel = false,
    style,
    refreshButtonId,
    refreshAriaLabel = "Refresh Balance",
    showFullPrecision = false,
}: IAccountBalanceProps): ReactElement => {
    const nativeTokenDecimals = useSelector(
        selectSelectedNetworkNativeTokenDecimals,
    );
    const [isFullBalanceShown, setIsFullBalanceShown] = useState(false);
    const balanceInfoRef = useRef<HTMLDivElement>(null);
    const isBalanceLoaded = balance !== undefined;
    const isPrecisionToggleAvailable = showFullPrecision && isBalanceLoaded;
    const { amount, currency } = formatBalanceCard(balance ?? "0");
    const fullAmount = isBalanceLoaded
        ? formatBalanceFullAmount(balance, nativeTokenDecimals)
        : BALANCE_PLACEHOLDER;
    const displayedAmount = isFullBalanceShown ? fullAmount : amount;
    const toggleLabel = isFullBalanceShown
        ? "Show compact balance"
        : "Show full balance";
    const amountContent = isBalanceLoaded ? displayedAmount : BALANCE_PLACEHOLDER;

    return (
        <AmountBalanceCard
            className="account-balance-card"
            style={style}
            $showFullPrecision={showFullPrecision}
        >
            <AmountBalanceWrapper className="amount-balance-wrapper">
                <AmountBalanceInfo
                    ref={balanceInfoRef}
                    className="amount-balance-info-wrapper"
                    $scrollable={isPrecisionToggleAvailable}
                    data-expanded={isFullBalanceShown}
                >
                    {isPrecisionToggleAvailable ? (
                        <AccountBalanceToggle
                            type="button"
                            $isSelected={isSelected}
                            $neutralAmount={neutralAmount}
                            $isExpanded={isFullBalanceShown}
                            className="account-balance-amount"
                            title={
                                isFullBalanceShown ? `${fullAmount} ${currency}` : toggleLabel
                            }
                            aria-label={`${displayedAmount} ${currency}. ${toggleLabel}`}
                            onClick={(event) => {
                                event.stopPropagation();
                                if (balanceInfoRef.current) {
                                    balanceInfoRef.current.scrollLeft = 0;
                                }
                                setIsFullBalanceShown((isShown) => !isShown);
                            }}
                        >
                            {amountContent}
                        </AccountBalanceToggle>
                    ) : (
                        <AccountBalanceAmount
                            $isSelected={isSelected}
                            $neutralAmount={neutralAmount}
                            $isExpanded={false}
                            className="account-balance-amount"
                            title={
                                isBalanceLoaded
                                    ? formatBalanceExact(balance)
                                    : undefined
                            }
                        >
                            {amountContent}
                        </AccountBalanceAmount>
                    )}
                    <AccountCurrency
                        $isSelected={isSelected}
                        $neutralAmount={neutralAmount}
                    >
                        {currency}
                    </AccountCurrency>
                </AmountBalanceInfo>
                <Button
                    type="button"
                    id={refreshButtonId}
                    title={refreshAriaLabel}
                    aria-label={refreshAriaLabel}
                    variant="icon-button-ghost"
                    disabled={!onRefresh}
                    onClick={(e) => {
                        e.stopPropagation();
                        onRefresh?.();
                    }}
                    loading={loading}
                    spinIconOnLoading
                    withFadeHover
                >
                    <CustomReloadIcon
                        $isSelected={isSelected}
                        color="currentColor"
                    />
                </Button>
            </AmountBalanceWrapper>

            <LabelFirst $isSelected={isSelected} $compact={compactLabel}>
                Balance
            </LabelFirst>
        </AmountBalanceCard>
    );
};
