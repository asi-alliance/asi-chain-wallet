import {
    buildTransactionHistoryRequest,
    dedupeTransactions,
    historyEndpoint,
    IHistoryRow,
    mapHistoryRow,
    parseHistoryCursor,
    parseHistoryRows,
    readIndexedHistory,
} from "../indexerHistory";

const address = "11112LGXSXY6tiKPM7k2vuWFnHcV5mRwHPKoTykAXYW755Rv7JMq9c";
const otherAddress = "11114G38dQADKcXqA8hugPKHANWkU3jrprNYN4X2zdnTVrzecXtzE";

const row = (overrides: Partial<IHistoryRow> = {}): IHistoryRow => ({
    transfer_id: "56",
    deploy_id: "30440220abcd",
    block_number: "12570",
    timestamp: "1795907815648",
    type: "transfer",
    deployer_address: address,
    from_address: address,
    to_address: otherAddress,
    amount_asi: "100.00000000000000000000000000000000000000000000000000000000000000000000000000000",
    status: "success",
    ...overrides,
});

describe("indexer transaction history", () => {
    it("keeps a GraphQL endpoint and expands a bare indexer root", () => {
        expect(
            historyEndpoint("https://indexer.invalid/v1/graphql"),
        ).toBe("https://indexer.invalid/v1/graphql");
        expect(historyEndpoint("https://hasura.example/")).toBe(
            "https://hasura.example/v1/graphql",
        );
    });

    it("requests the first page without a cursor", () => {
        const request = buildTransactionHistoryRequest(address, 50);

        expect(request.query).toContain("transaction_history_view");
        expect(request.query).toMatch(/block_number: desc[\s\S]*deploy_id: desc[\s\S]*transfer_id: desc_nulls_last/);
        expect(request.variables).toEqual({ where: { _or: [
            { from_address: { _eq: address } },
            { to_address: { _eq: address } },
            { deployer_address: { _eq: address } },
        ] }, limit: 50 });
    });

    it("requests the next page after the last row", () => {
        const request = buildTransactionHistoryRequest(address, 50, {
            blockNumber: "12570",
            deployId: "30440220abcd",
            transferId: "56",
        });

        expect(request.variables.where).toMatchObject({
            _and: [expect.anything(), { _or: [
                { block_number: { _lt: "12570" } },
                { block_number: { _eq: "12570" }, deploy_id: { _lt: "30440220abcd" } },
                { block_number: { _eq: "12570" }, deploy_id: { _eq: "30440220abcd" }, transfer_id: { _lt: "56" } },
            ] }],
        });
    });

    it("resumes after a standalone deployment without a null comparison", () => {
        const { variables } = buildTransactionHistoryRequest(address, 50, {
            blockNumber: "12570", deployId: "standalone", transferId: null,
        });
        expect(variables.where).toMatchObject({
            _and: [expect.anything(), { _or: [
                { block_number: { _lt: "12570" } },
                { block_number: { _eq: "12570" }, deploy_id: { _lt: "standalone" } },
            ] }],
        });
    });

    it("returns no cursor for a short page and the last row cursor otherwise", () => {
        expect(parseHistoryCursor([row()], 50)).toBeNull();
        expect(
            parseHistoryCursor(
                Array.from({ length: 50 }, (_, index) =>
                    row({ transfer_id: String(index) }),
                ),
                50,
            ),
        ).toEqual({
            blockNumber: "12570",
            deployId: "30440220abcd",
            transferId: "49",
        });
        expect(
            parseHistoryCursor([row({ transfer_id: null, type: "not_transfer" })], 1),
        ).toEqual({
            blockNumber: "12570",
            deployId: "30440220abcd",
            transferId: null,
        });
    });

    it("maps outgoing and incoming transfers and trims the numeric scale", () => {
        expect(mapHistoryRow(row(), address, 18)).toMatchObject({
            id: "30440220abcd:56",
            deployId: "30440220abcd",
            type: "send",
            from: address,
            to: otherAddress,
            amount: "100",
            nativeTokenDecimals: 18,
            status: "completed",
        });
        expect(
            mapHistoryRow(
                row({ from_address: otherAddress, to_address: address }),
                address,
                18,
            ),
        ).toMatchObject({ type: "receive" });
        expect(
            mapHistoryRow(
                row({ amount_asi: "0.000000000004321257000000" }),
                address,
                18,
            )?.amount,
        ).toBe("0.000000000004321257");
    });

    it("maps a deployment without a transfer", () => {
        expect(
            mapHistoryRow(
                row({
                    transfer_id: null,
                    type: "not_transfer",
                    from_address: null,
                    to_address: null,
                    amount_asi: null,
                    status: null,
                }),
                address,
                18,
            ),
        ).toMatchObject({
            id: "30440220abcd",
            type: "deploy",
            from: address,
            to: "",
            amount: "",
            status: "completed",
        });
    });

    it("marks failed transfers and drops rows without a deployer", () => {
        expect(
            mapHistoryRow(row({ status: "failed" }), address, 18)?.status,
        ).toBe("failed");
        expect(
            mapHistoryRow(
                row({ from_address: null, deployer_address: null }),
                address,
                18,
            ),
        ).toBeNull();
    });

    it("validates rows and deduplicates accumulated pages", () => {
        expect(() => parseHistoryRows({})).toThrow();
        expect(() => parseHistoryRows(null)).toThrow();
        expect(parseHistoryRows([])).toEqual([]);
        expect(() => parseHistoryRows([row(), { bad: true }])).toThrow();

        const transaction = mapHistoryRow(row(), address, 18)!;
        const duplicate = { ...transaction, amount: "1" };

        expect(dedupeTransactions([transaction, duplicate])).toEqual([
            transaction,
        ]);
    });

    it("replaces a pending reservation with all transfers from that deploy", () => {
        const first = mapHistoryRow(row(), address, 18)!;
        const second = mapHistoryRow(row({ transfer_id: "55" }), address, 18)!;
        const pending = { ...first, id: first.deployId, status: "pending" as const };
        expect(dedupeTransactions([pending, first, second, first])).toEqual([first, second]);
    });

    it("does not label a third-party transfer in an account's deploy as incoming", () => {
        const thirdParty = mapHistoryRow(
            row({ from_address: otherAddress, to_address: address.toLowerCase() }),
            address, 18,
        );
        expect(thirdParty).toMatchObject({ type: "deploy", from: address, to: "", amount: "" });
    });

    it("preserves exact amounts and transfer IDs in a numeric GraphQL response", async () => {
        const fetchBefore = global.fetch;
        const data = JSON.stringify({ data: { transaction_history_view: [row()] } })
            .replace('"56"', '9007199254740993')
            .replace(/"100\.0+"/, '100.000000000000000001');
        global.fetch = jest.fn().mockResolvedValue({ ok: true, text: async () => data });
        try {
            const page = await readIndexedHistory(
                "https://indexer.invalid/graphql", address, 18, undefined, new AbortController().signal,
            );
            expect(page?.transactions[0]).toMatchObject({
                id: "30440220abcd:9007199254740993", amount: "100.000000000000000001",
            });
        } finally {
            global.fetch = fetchBefore;
        }
    });
});
