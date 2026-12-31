import { CSSProperties, ReactElement } from "react";
import styled from "styled-components";
import { Button } from "components/Button";
import { ReloadIcon } from "components/Icons";
import {
    BALANCE_PLACEHOLDER,
    formatBalanceCard,
    formatBalanceExact,
} from "utils/balanceUtils";

interface IAccountBalanceProps {
    balance?: string;
    updatedAt?: number;
    loading?: boolean;
    onRefresh?: () => void;
    isSelected?: boolean;
    /** Dark amount text for surface cards (Wallet Current); default is brand green. */
    neutralAmount?: boolean;
    compactLabel?: boolean;
    style?: CSSProperties;
    refreshButtonId?: string;
    refreshAriaLabel?: string;
}

const AmountBalanceCard = styled.div`
    margin-bottom: 24px;
`;

const AmountBalanceWrapper = styled.div`
    display: flex;
    align-items: center;

    .amount-balance-info-wrapper {
        min-width: 0;
        overflow-wrap: anywhere;
    }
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

const AccountBalanceBlock = styled.span<{
    $isSelected: boolean;
    $neutralAmount: boolean;
}>`
    font-size: ${({ theme }) => theme.typography.size.displayLarge};
    font-weight: 700;
    color: ${amountColor};
    margin-right: 4px;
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
    updatedAt,
    loading = false,
    onRefresh,
    isSelected = false,
    neutralAmount = false,
    compactLabel = false,
    style,
    refreshButtonId,
    refreshAriaLabel = "Refresh Balance",
}: IAccountBalanceProps): ReactElement => {
    const { amount, currency } = formatBalanceCard(balance ?? "0");

    return (
        <AmountBalanceCard className="account-balance-card" style={style}>
            <AmountBalanceWrapper className="amount-balance-wrapper">
                <div className="amount-balance-info-wrapper">
                    <AccountBalanceBlock
                        $isSelected={isSelected}
                        $neutralAmount={neutralAmount}
                        title={balance === undefined ? undefined : formatBalanceExact(balance)}
                    >
                        {balance === undefined ? BALANCE_PLACEHOLDER : amount}
                    </AccountBalanceBlock>
                    <AccountCurrency
                        $isSelected={isSelected}
                        $neutralAmount={neutralAmount}
                    >
                        {currency}
                    </AccountCurrency>
                </div>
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
                Balance{balance !== undefined && updatedAt ? ` · ${new Date(updatedAt).toLocaleTimeString()}` : ""}
            </LabelFirst>
        </AmountBalanceCard>
    );
};
