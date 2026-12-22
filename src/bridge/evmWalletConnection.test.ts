import { execFileSync } from "child_process";
import { readFileSync } from "fs";
import { join } from "path";
import { ModuleKind, ScriptTarget, transpileModule } from "typescript";

function runWithWagmi(scenario: string) {
    // CRA's Jest runner cannot load Wagmi's ESM exports. Run the production module in Node.
    const source = readFileSync(join(__dirname, "evmWalletConnection.ts"), "utf8");
    const { outputText } = transpileModule(source, {
        compilerOptions: { module: ModuleKind.ESNext, target: ScriptTarget.ES2020 },
    });
    execFileSync(process.execPath, ["--input-type=module"], {
        cwd: join(__dirname, "../.."),
        timeout: 8_000,
        input: outputText + scenario,
    });
}

test("disconnects locally and reconnects the explicitly chosen wallet with real Wagmi", () => {
    runWithWagmi(`
            import assert from "node:assert/strict";
            import { EventEmitter } from "node:events";
            import { createConfig, createConnector, http } from "wagmi";
            import { connect as wagmiConnect, getAccount } from "wagmi/actions";
            import { sepolia } from "wagmi/chains";
            import { injected } from "wagmi/connectors";

            const accountA = "0x1111111111111111111111111111111111111111";
            const accountB = "0x2222222222222222222222222222222222222222";
            const chainId = sepolia.id;
            Object.defineProperty(globalThis, "sessionStorage", {
                get: () => assert.fail("The bridge wallet selection must not use session storage"),
            });
            const calls = [];
            let rejectConnection = false;
            const wallet = (id, account) => createConnector(() => ({
                id, name: id, type: "test",
                getChainId: async () => chainId,
                getAccounts: async () => [account],
                connect: async () => {
                    calls.push(id);
                    if (rejectConnection) throw new Error("Connection declined");
                    return { accounts: [account], chainId };
                },
                disconnect: async () => assert.fail("Bridge must not call provider.disconnect"),
            }));
            const config = createConfig({
                chains: [sepolia],
                transports: { [chainId]: http() },
                connectors: [wallet("wallet-a", accountA), wallet("wallet-b", accountB)],
                storage: null,
            });
            const [a, b] = config.connectors;
            await wagmiConnect(config, { connector: a });
            assert.equal(getBridgeEvmConnection(config.state), undefined);
            await connectEvmWallet(config, a);
            assert.equal(getBridgeEvmConnection(config.state)?.accounts[0], accountA);

            disconnectEvmWallet();
            assert.equal(config.state.connections.size, 1);
            assert.equal(getBridgeEvmConnection(config.state), undefined);

            b.emitter.emit("connect", { accounts: [accountB], chainId });
            assert.equal(getAccount(config).address, accountB);
            assert.equal(getBridgeEvmConnection(config.state), undefined);
            await connectEvmWallet(config, b);
            assert.deepEqual(calls, ["wallet-a", "wallet-a", "wallet-b"]);
            assert.equal(getBridgeEvmConnection(config.state)?.accounts[0], accountB);
            assert.equal(config.state.connections.size, 2);

            a.emitter.emit("disconnect");
            a.emitter.emit("connect", { accounts: [accountA], chainId });
            assert.equal(getAccount(config).address, accountA);
            assert.equal(getBridgeEvmConnection(config.state)?.accounts[0], accountB);
            b.emitter.emit("disconnect");
            assert.equal(getBridgeEvmConnection(config.state), undefined);

            disconnectEvmWallet();
            rejectConnection = true;
            await assert.rejects(connectEvmWallet(config, a), /Connection declined/);
            assert.equal(getBridgeEvmConnection(config.state), undefined);
            rejectConnection = false;
            await connectEvmWallet(config, a);
            assert.equal(getBridgeEvmConnection(config.state)?.accounts[0], accountA);

            const provider = new EventEmitter();
            let address = accountA;
            let permissionRequests = 0;
            let networkRequests = 0;
            let walletChainId = 1;
            let pauseChainLookup;
            provider.request = async ({ method }) => {
                switch (method) {
                    case "eth_chainId": {
                        const reportedChainId = walletChainId;
                        if (pauseChainLookup) {
                            const wait = pauseChainLookup;
                            pauseChainLookup = undefined;
                            await wait();
                        }
                        return "0x" + reportedChainId.toString(16);
                    }
                    case "wallet_switchEthereumChain":
                    case "wallet_addEthereumChain":
                        networkRequests++;
                        throw new Error("Unexpected network change request");
                    case "eth_accounts": return address ? [address] : [];
                    case "wallet_requestPermissions":
                        permissionRequests++;
                        return [{ caveats: [{ value: address ? [address] : [] }] }];
                    default: assert.fail("Unexpected provider request: " + method);
                }
            };
            globalThis.window = { ethereum: provider };
            const browserWalletConfig = createConfig({
                chains: [sepolia],
                transports: { [chainId]: http() },
                connectors: [injected()],
                multiInjectedProviderDiscovery: false,
                storage: null,
            });
            const [browserWallet] = browserWalletConfig.connectors;
            await connectEvmWallet(browserWalletConfig, browserWallet);
            assert.equal(getBridgeEvmConnection(browserWalletConfig.state)?.accounts[0], accountA);
            assert.equal(getBridgeEvmConnection(browserWalletConfig.state)?.chainId, 1);
            walletChainId = chainId;
            provider.emit("chainChanged", "0x" + chainId.toString(16));
            assert.equal(getBridgeEvmConnection(browserWalletConfig.state)?.chainId, chainId);

            disconnectEvmWallet();
            address = accountB;
            provider.emit("accountsChanged", [accountB]);
            assert.equal(getBridgeEvmConnection(browserWalletConfig.state), undefined);
            await connectEvmWallet(browserWalletConfig, browserWallet);
            assert.equal(permissionRequests, 2);
            assert.equal(getBridgeEvmConnection(browserWalletConfig.state)?.accounts[0], accountB);

            address = accountA;
            provider.emit("accountsChanged", [accountA]);
            assert.equal(getBridgeEvmConnection(browserWalletConfig.state)?.accounts[0], accountA);

            provider.emit("accountsChanged", []);
            await new Promise(setImmediate);
            assert.equal(getBridgeEvmConnection(browserWalletConfig.state), undefined);
            address = accountB;
            provider.emit("accountsChanged", [accountB]);
            await new Promise(setImmediate);
            assert.equal(getAccount(browserWalletConfig).address, accountB);
            assert.equal(getBridgeEvmConnection(browserWalletConfig.state)?.accounts[0], undefined);

            await connectEvmWallet(browserWalletConfig, browserWallet);
            assert.equal(permissionRequests, 3);
            assert.equal(getBridgeEvmConnection(browserWalletConfig.state)?.accounts[0], accountB);

            for (const change of [
                () => { address = undefined; provider.emit("accountsChanged", []); },
                () => { address = accountA; provider.emit("accountsChanged", [accountA]); },
                () => { walletChainId = 1; provider.emit("chainChanged", "0x1"); },
            ]) {
                disconnectEvmWallet();
                let reachedChainLookup;
                let resumeChainLookup;
                const reached = new Promise((resolve) => { reachedChainLookup = resolve; });
                const resume = new Promise((resolve) => { resumeChainLookup = resolve; });
                // Pause Wagmi's chain lookup, after the connector has read the selected account.
                pauseChainLookup = () => { reachedChainLookup(); return resume; };
                const connecting = connectEvmWallet(browserWalletConfig, browserWallet);
                await reached;
                change();
                await new Promise(setImmediate);
                resumeChainLookup();

                await assert.rejects(connecting, /account or network changed/i);
                assert.equal(getBridgeEvmConnection(browserWalletConfig.state), undefined);

                address = accountB;
                walletChainId = chainId;
                await connectEvmWallet(browserWalletConfig, browserWallet);
                assert.equal(getBridgeEvmConnection(browserWalletConfig.state)?.accounts[0], accountB);
            }

            assert.equal(networkRequests, 0);

            // A full reload discards the page's selection even if Wagmi still exposes a connection.
            selectedConnectorUid = undefined;
            assert.equal(getAccount(browserWalletConfig).address, accountB);
            assert.equal(getBridgeEvmConnection(browserWalletConfig.state), undefined);
    `);
}, 10_000);
