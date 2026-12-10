import type { Transaction } from "types/transactions";

export const HISTORY_PAGE_SIZE = 50;
export const HISTORY_VIEW = "transaction_history_view";

export interface IHistoryRow {
    transfer_id: string | number | null;
    deploy_id: string;
    block_hash: string | null;
    block_number: string | number;
    timestamp: string | number;
    type: string;
    deployer_address: string | null;
    from_address: string | null;
    to_address: string | null;
    amount_asi: string | null;
    status: string | null;
}

export interface IHistoryCursor {
    blockNumber: string;
    deployId: string;
    transferId: string | null;
}

export interface IHistoryPage {
    transactions: Transaction[];
    nextCursor: IHistoryCursor | null;
}

export interface IHistoryRequest {
    query: string;
    variables: Record<string, string | number | null>;
}

const HISTORY_FIELDS = `
    transfer_id
    deploy_id
    block_hash
    block_number
    timestamp
    type
    deployer_address
    from_address
    to_address
    amount_asi
    status
`;

// A single ordered root field: the indexer view already joins deployments
// with their transfers, so one offset-free cursor walks the merged timeline.
const FIRST_PAGE_QUERY = `
query WalletHistoryFirstPage($address: String!, $limit: Int!) {
    transaction_history_view(
        where: {
            _or: [
                { from_address: { _eq: $address } }
                { to_address: { _eq: $address } }
                { deployer_address: { _eq: $address } }
            ]
        }
        order_by: [
            { block_number: desc }
            { deploy_id: desc }
            { transfer_id: desc_nulls_last }
        ]
        limit: $limit
    ) {
        ${HISTORY_FIELDS}
    }
}
`;

const NEXT_PAGE_QUERY = `
query WalletHistoryNextPage(
    $address: String!
    $limit: Int!
    $cursorBlock: bigint!
    $cursorDeploy: String!
    $cursorTransfer: bigint
) {
    transaction_history_view(
        where: {
            _and: [
                {
                    _or: [
                        { from_address: { _eq: $address } }
                        { to_address: { _eq: $address } }
                        { deployer_address: { _eq: $address } }
                    ]
                }
                {
                    _or: [
                        { block_number: { _lt: $cursorBlock } }
                        {
                            _and: [
                                { block_number: { _eq: $cursorBlock } }
                                { deploy_id: { _lt: $cursorDeploy } }
                            ]
                        }
                        {
                            _and: [
                                { block_number: { _eq: $cursorBlock } }
                                { deploy_id: { _eq: $cursorDeploy } }
                                { transfer_id: { _lt: $cursorTransfer } }
                            ]
                        }
                    ]
                }
            ]
        }
        order_by: [
            { block_number: desc }
            { deploy_id: desc }
            { transfer_id: desc_nulls_last }
        ]
        limit: $limit
    ) {
        ${HISTORY_FIELDS}
    }
}
`;

const asString = (value: string | number | null | undefined): string =>
    value === null || value === undefined ? "" : String(value).trim();

/**
 * The network `IndexerURL` is the GraphQL endpoint in current configs, while
 * older/custom entries may point at the Hasura root.
 */
export const historyEndpoint = (indexerUrl: string): string => {
    const trimmed = indexerUrl.trim().replace(/\/+$/, "");

    return /\/graphql$/.test(trimmed) ? trimmed : `${trimmed}/v1/graphql`;
};

const decimalOrNull = (value: string | null): string | null => {
    const text = value?.trim();

    if (!text || !/^-?\d+(?:\.\d+)?$/.test(text)) {
        return null;
    }

    return text.includes(".")
        ? text.replace(/0+$/, "").replace(/\.$/, "")
        : text;
};

export const buildTransactionHistoryRequest = (
    address: string,
    limit: number,
    cursor?: IHistoryCursor | null,
): IHistoryRequest => {
    const variables: Record<string, string | number | null> = {
        address: address.trim(),
        limit,
    };

    if (!cursor) {
        return { query: FIRST_PAGE_QUERY, variables };
    }

    variables.cursorBlock = cursor.blockNumber;
    variables.cursorDeploy = cursor.deployId;
    variables.cursorTransfer = cursor.transferId;

    return { query: NEXT_PAGE_QUERY, variables };
};

export const parseHistoryRows = (data: unknown): IHistoryRow[] => {
    if (!Array.isArray(data)) {
        throw new Error("The indexer returned an unreadable history page");
    }

    return data.filter(
        (row): row is IHistoryRow =>
            typeof row === "object" &&
            row !== null &&
            typeof (row as IHistoryRow).deploy_id === "string",
    );
};

export const parseHistoryCursor = (
    rows: IHistoryRow[],
    limit: number,
): IHistoryCursor | null => {
    if (rows.length < limit) {
        return null;
    }

    const lastRow = rows[rows.length - 1];

    return {
        blockNumber: asString(lastRow.block_number),
        deployId: asString(lastRow.deploy_id),
        transferId: asString(lastRow.transfer_id) || null,
    };
};

const isSameAddress = (left: string, right: string): boolean =>
    left.trim().toLowerCase() === right.trim().toLowerCase();

export const mapHistoryRow = (
    row: IHistoryRow,
    accountAddress: string,
    nativeTokenDecimals: number,
): Transaction | null => {
    const deployId = asString(row.deploy_id);
    const from = asString(row.from_address) || asString(row.deployer_address);

    if (!deployId || !from) {
        return null;
    }

    const to = asString(row.to_address);
    const isTransfer = row.type === "transfer" && !!to;
    const timestamp = Number(row.timestamp);

    return {
        id: asString(row.transfer_id)
            ? `${deployId}:${asString(row.transfer_id)}`
            : deployId,
        deployId,
        from,
        to: isTransfer ? to : "",
        amount: isTransfer ? decimalOrNull(row.amount_asi) ?? "" : "",
        nativeTokenDecimals,
        timestamp: new Date(Number.isFinite(timestamp) ? timestamp : 0).toISOString(),
        status: row.status === "failed" ? "failed" : "completed",
        type: isTransfer
            ? isSameAddress(from, accountAddress)
                ? "send"
                : "receive"
            : "deploy",
        blockNumber: Number(row.block_number),
    };
};

export const mapHistoryRows = (
    rows: IHistoryRow[],
    accountAddress: string,
    nativeTokenDecimals: number,
): Transaction[] =>
    rows
        .map((row) =>
            mapHistoryRow(row, accountAddress, nativeTokenDecimals),
        )
        .filter((transaction): transaction is Transaction => transaction !== null);

export const dedupeTransactions = (
    transactions: Transaction[],
): Transaction[] => {
    const seen = new Set<string>();

    return transactions.filter((transaction) => {
        if (seen.has(transaction.id)) {
            return false;
        }

        seen.add(transaction.id);
        return true;
    });
};
