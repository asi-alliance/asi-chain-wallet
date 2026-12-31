import { FC } from "react";
import styled from "styled-components";
import { Transaction } from "types/transactions";
import {
    formatCompactTransactionAmount,
    formatTransactionAmount,
} from "utils/transactionUtils";

const AmountValue = styled.span`
    display: block;
    white-space: normal;
    overflow-wrap: anywhere;
`;

interface ITransactionAmountProps {
    transaction: Transaction;
}

export const TransactionAmount: FC<ITransactionAmountProps> = ({
    transaction,
}) => (
    <AmountValue
        title={formatTransactionAmount(
            transaction.amount,
            transaction.nativeTokenDecimals,
        )}
    >
        {formatCompactTransactionAmount(
            transaction.amount,
            transaction.nativeTokenDecimals,
        )}
    </AmountValue>
);
