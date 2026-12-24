import type { Transaction } from "types/transactions";

export const HISTORY_PAGE_SIZE = 50;
const HISTORY_VIEW = "transaction_history_view";

export interface IHistoryRow {
    transfer_id: string | number | null;
    deploy_id: string;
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
    limited?: boolean;
}

// The indexer joins deployments to transfers. Both the cursor and the
// ordering must use the same three columns, including ties within a block.
const HISTORY_QUERY = `
query WalletHistory($where: transaction_history_view_bool_exp!, $limit: Int!) {
    transaction_history_view(
        where: $where
        order_by: [
            { block_number: desc }
            { deploy_id: desc }
            { transfer_id: desc_nulls_last }
        ]
        limit: $limit
    ) {
        transfer_id deploy_id block_number timestamp type
        deployer_address from_address to_address amount_asi status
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
    const url = new URL(indexerUrl.trim());
    const path = url.pathname.replace(/\/+$/, "");
    url.pathname = path.endsWith("/graphql") ? path : path + "/v1/graphql";
    return url.toString();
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
) => {
    const match = { _eq: address.trim() };
    const account = {
        _or: [{ from_address: match }, { to_address: match }, { deployer_address: match }],
    };
    if (!cursor) return { query: HISTORY_QUERY, variables: { where: account, limit } };

    const { blockNumber, deployId, transferId } = cursor;
    // A deployment without transfers has just one row. Hasura rejects
    // "_lt: null", so resume at the next deployment in that case.
    const older = [
        { block_number: { _lt: blockNumber } },
        { block_number: { _eq: blockNumber }, deploy_id: { _lt: deployId } },
        ...(transferId === null ? [] : [{
            block_number: { _eq: blockNumber },
            deploy_id: { _eq: deployId },
            transfer_id: { _lt: transferId },
        }]),
    ];
    const where = { _and: [account, { _or: older }] };
    return { query: HISTORY_QUERY, variables: { where, limit } };
};

export const parseHistoryRows = (data: unknown): IHistoryRow[] => {
    if (!Array.isArray(data)) {
        throw new Error("The indexer returned an unreadable history page");
    }

    for (const row of data) {
        const validTransfer = row?.type === "transfer" && /^\d+$/.test(row.transfer_id) &&
            typeof row.from_address === "string" && !!row.from_address &&
            typeof row.to_address === "string" && !!row.to_address &&
            typeof row.amount_asi === "string" && decimalOrNull(row.amount_asi) !== null;
        const validDeploy = row?.type === "not_transfer" && row.transfer_id === null;
        if ((!validTransfer && !validDeploy) ||
            typeof row.deploy_id !== "string" || !row.deploy_id ||
            typeof row.deployer_address !== "string" || !row.deployer_address ||
            !/^\d+$/.test(row.block_number)) {
            throw new Error("The indexer returned an invalid history row");
        }
    }
    return data;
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
    const isTransfer = row.type === "transfer" && !!to &&
        (from === accountAddress || to === accountAddress);
    const timestamp = new Date(Number(row.timestamp));

    return {
        id: asString(row.transfer_id)
            ? `${deployId}:${asString(row.transfer_id)}`
            : deployId,
        deployId,
        from: isTransfer ? from : asString(row.deployer_address),
        to: isTransfer ? to : "",
        amount: isTransfer ? decimalOrNull(row.amount_asi) ?? "" : "",
        nativeTokenDecimals,
        timestamp: Number.isFinite(timestamp.getTime()) ? timestamp.toISOString() : "",
        status: row.status === "failed" ? "failed" : "completed",
        type: isTransfer
            ? from === accountAddress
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
    const executed = new Set(transactions
        .filter((tx) => tx.status !== "pending")
        .map((tx) => tx.deployId));
    const seen = new Set<string>();

    return transactions.filter((transaction) => {
        if (seen.has(transaction.id) ||
            (transaction.status === "pending" && executed.has(transaction.deployId))) {
            return false;
        }

        seen.add(transaction.id);
        return true;
    });
};

// Hasura may encode numeric columns as JSON numbers or as strings.
// Preserve the original decimal token when the browser exposes it.
function readNumber(key: string, value: unknown, context?: { source?: string }) {
    if (typeof value !== "number" || !["block_number", "transfer_id", "amount_asi"].includes(key)) {
        return value;
    }
    if (context?.source) return context.source;
    if (Number.isSafeInteger(value)) return String(value);
    throw new Error("The indexer must return exact history numbers as strings");
}

function missingHistoryView(error: { message?: unknown } | null): boolean {
    const message = error?.message;
    return typeof message === "string" &&
        (/field ['"]?transaction_history_view['"]? (?:not found|does not exist)/i.test(message) ||
            /cannot query field ['"]transaction_history_view['"]/i.test(message) ||
            /(?:unknown type|no type named) ['"]?transaction_history_view_bool_exp\b/i.test(message));
}

// Only an absent view on the first request can use the SDK fallback.
// A failed or partial response must not replace a previously valid timeline.
export async function readIndexedHistory(
    indexerUrl: string,
    address: string,
    nativeTokenDecimals: number,
    cursor: IHistoryCursor | undefined,
    signal: AbortSignal,
): Promise<IHistoryPage | null> {
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener("abort", abort);
    const timeout = setTimeout(abort, 15_000);
    try {
        const response = await fetch(historyEndpoint(indexerUrl), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(buildTransactionHistoryRequest(address, HISTORY_PAGE_SIZE, cursor)),
            signal: controller.signal,
        });
        if (!response.ok && response.status !== 400) {
            throw new Error(`Indexer history request failed (HTTP ${response.status})`);
        }
        const payload = JSON.parse(await response.text(), readNumber);
        const errors = payload?.errors;
        if (!cursor && Array.isArray(errors) && errors.length > 0 && errors.every(missingHistoryView)) {
            return null;
        }
        if (!response.ok || errors?.length) throw new Error("Indexer history query failed");
        const rows = parseHistoryRows(payload?.data?.[HISTORY_VIEW]);
        return {
            transactions: mapHistoryRows(rows, address, nativeTokenDecimals),
            nextCursor: parseHistoryCursor(rows, HISTORY_PAGE_SIZE),
        };
    } finally {
        clearTimeout(timeout);
        signal.removeEventListener("abort", abort);
    }
}
