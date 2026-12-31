# Configuration Guide

← [Back to README](README.md)

This guide lists every environment variable the application reads, explains how `NETWORKS` is parsed and validated, and describes where the wallet keeps its data.

## Table of Contents

1. [How Configuration Is Loaded](#how-configuration-is-loaded)
2. [Environment Variables](#environment-variables)
3. [Network Management](#network-management)
4. [Custom Networks](#custom-networks)
5. [Bridge Configuration](#bridge-configuration)
6. [Data Storage](#data-storage)
7. [Polling And Refresh Intervals](#polling-and-refresh-intervals)
8. [Docker Configuration](#docker-configuration)

## How Configuration Is Loaded

Vite loads `.env`, `.env.local` and the mode-specific files. Environment variables supplied by the build process take precedence. Keep using the existing `NETWORKS` JSON and `REACT_APP_*` names. These values are public and embedded at build time.

[vite.config.mts](vite.config.mts) validates the network configuration using the same parser as the application. Invalid configurations stop both the development server and production build. Rebuild the bundle to change deployment settings.

`.env.example` lists exactly the variables described below and is the template to copy. Its values are empty; the comment above `NETWORKS` shows the entry format with placeholder endpoints.

## Environment Variables

### Networks

| Variable | Required | Read by | Purpose |
| --- | --- | --- | --- |
| `NETWORKS` | Yes | [src/constants/networks.ts](src/constants/networks.ts) | JSON object mapping a network id to its endpoints. See [Network Management](#network-management) |

Missing or invalid: `npm start` and `npm run build` stop in `vite.config.mts` before compilation. A bundle built without that check does not create the SDK client and renders the validation message instead of the UI.

### Credentials

| Variable | Required | Read by | Purpose |
| --- | --- | --- | --- |
| `REACT_APP_WALLETCONNECT_PROJECT_ID` | No | [src/wagmiConfig.ts](src/wagmiConfig.ts) | RainbowKit project ID, defaults to `asi-wallet-bridge`. The configured connector uses an injected EVM wallet. |
| `REACT_APP_CAPTCHA_TOKEN` | No | [src/utils/captchaFetch.ts](src/utils/captchaFetch.ts) | AWS WAF captcha API key for the feedback form. Without it the form posts through plain `fetch` and a warning is logged |

### External Links And Services

| Variable | Required | Read by | Purpose |
| --- | --- | --- | --- |
| `REACT_APP_FEEDBACK_FORM_URL` | No | [src/components/community/FeedbackForm/meta.ts](src/components/community/FeedbackForm/meta.ts) | Endpoint the feedback form posts to. Defaults to an empty string, which makes submission fail |
| `REACT_APP_JSAPI_URL` | No | [src/utils/captchaFetch.ts](src/utils/captchaFetch.ts) | AWS WAF captcha JS API bundle. Required together with `REACT_APP_CAPTCHA_TOKEN` for the captcha to be applied |

Users can dismiss the feedback challenge with **Close CAPTCHA** or Escape and retry submission later.

### Bridge routes

Set `REACT_APP_BRIDGE_ENABLED=true` to allow writes. For each deployment, configure the ASI route and at least one EVM address pair. [Route construction](src/bridge/routes.ts) skips incomplete routes. The rest of the wallet can start without them.

| Purpose | Testnet | Internal Dev |
| --- | --- | --- |
| Non-negative ASI route ID | `REACT_APP_ASI_CHAIN_ID` | `REACT_APP_INTERNAL_DEV_ASI_CHAIN_ID` |
| ASI contract URI (`rho:id:…`) | `REACT_APP_ASI_BRIDGE_URI` | `REACT_APP_INTERNAL_DEV_ASI_BRIDGE_URI` |
| Shard if omitted from `NETWORKS` | `REACT_APP_BRIDGE_ASI_SHARD_ID` | `REACT_APP_INTERNAL_DEV_BRIDGE_ASI_SHARD_ID` |
| Optional ASI transaction explorer base | `REACT_APP_BRIDGE_ASI_EXPLORER_URL` | `REACT_APP_INTERNAL_DEV_BRIDGE_ASI_EXPLORER_URL` |
| Sepolia bridge | `REACT_APP_SEPOLIA_BRIDGE_ADDRESS` | `REACT_APP_INTERNAL_DEV_SEPOLIA_BRIDGE_ADDRESS` |
| Sepolia token | `REACT_APP_SEPOLIA_TOKEN_ADDRESS` | `REACT_APP_INTERNAL_DEV_SEPOLIA_TOKEN_ADDRESS` |
| Base Sepolia bridge | `REACT_APP_BASE_SEPOLIA_BRIDGE_ADDRESS` | `REACT_APP_INTERNAL_DEV_BASE_SEPOLIA_BRIDGE_ADDRESS` |
| Base Sepolia token | `REACT_APP_BASE_SEPOLIA_TOKEN_ADDRESS` | `REACT_APP_INTERNAL_DEV_BASE_SEPOLIA_TOKEN_ADDRESS` |

Use a decimal ASI route ID within the JavaScript safe integer range, without leading zeros. The URI must start with `rho:id:` followed by letters or digits. Both EVM addresses must be valid and nonzero. Each EVM route uses its chain ID from `viem/chains` and must have a different ID from ASI. Both directions use the same contract pair. See [Bridge Configuration](#bridge-configuration) for network requirements.

## Network Management

Parsing and validation live in [src/config/networksEnv.ts](src/config/networksEnv.ts). The module takes the raw string and has no browser dependencies, so the same code runs in the browser and in `vite.config.mts`. See [DEVELOPMENT.md](DEVELOPMENT.md#build-time-modules-in-srcconfig) for the rules every module in `src/config/` follows.

In the application, `walletEnv.NETWORKS` is read in exactly one place, [src/constants/networks.ts](src/constants/networks.ts). It passes the variable to `parseNetworksEnv` once at startup and exports everything the app needs:

| Export | Used by |
| --- | --- |
| `NETWORKS` | Redux initial state (`state.walletsStore.networks`) and the network selection UI |
| `NETWORKS_CONFIG` | `Client.create({ networksConfig })` in [src/sdk/SdkClientProvider.tsx](src/sdk/SdkClientProvider.tsx) |
| `getInitialNetwork()` | Initially selected network for both the store and the SDK client |
| `getNetworksEnvError()` | Fatal configuration errors surfaced by `SdkClientProvider` |
| `NETWORKS_ENV_ISSUES` | Full validation report (errors and warnings) |
| `UNCONFIGURED_NETWORK` | Placeholder network used when no entry survived validation |

The JSON key of every entry is the network id, and it is the same id the SDK uses in `setNetwork(id)`.
Use lowercase IDs for new entries and set the display label in `name`. IDs are case-sensitive. Keep the existing ID when changing only the display label.

### Entry Format

```json
{
  "devnet": {
    "name": "Devnet",
    "ValidatorURL": "https://validator.example/HTTP_API",
    "ReadOnlyURL": "https://observer.example/HTTP_API",
    "IndexerURL": "https://indexer.example/v1/graphql",
    "nodeApiProfile": "rust",
    "nativeTokenDecimals": 8
  }
}
```

| Field | Required | Purpose |
| --- | --- | --- |
| `ValidatorURL` | Yes | Validator HTTP API: deploys, transfers and the validator phlo terms |
| `ReadOnlyURL` | Yes for a complete network | Read-only node: balances, explore and status checks |
| `IndexerURL` | Except on Protocol 7 | GraphQL endpoint for transaction history |
| `protocol7` | No | [Native payments](#protocol-7-native-payments) for a built-in Rust network |
| `ExplorerURL` | No | HTTP(S) link to show in the menu when this network is selected |
| `FaucetURL` | No | HTTP(S) link to show in the menu when this network is selected |
| `BridgeBackendURL` | For bridge access | Bridge API base for the built-in `testnet` and `internal-dev` networks. See [Bridge Configuration](#bridge-configuration) |
| `nodeApiProfile` | Recommended | Node API dialect, `rust` or the legacy `scala` (validated by the SDK). Defaults to the Wallet default, `rust` |
| `shardId` | No | Signing shard for standard transfers and deploys. The SDK uses this value when the validator omits its shard and checks for a match when the validator reports it |
| `nativeTokenDecimals` | No | Decimals of the native token, an integer from 0 to 18. Defaults to 8 (`NATIVE_TOKEN_DECIMALS_AMOUNT` in the SDK) |
| `name` | No | Display name. Defaults to the id |

**Set `nodeApiProfile` explicitly for every network**: `rust` for networks served by the Rust node, `scala` for networks served by the legacy Scala node. A missing profile logs a startup warning and defaults to the Wallet default, `rust`, and a network on the wrong profile talks to the node through the wrong API. The profile also decides the highest phlo price the SDK accepts (`MAX_UINT256` for `rust`, `Number.MAX_SAFE_INTEGER` for `scala`) and how the transfer gas reserve is computed.

`nativeTokenDecimals` drives amount parsing and formatting for that network. Amounts are exact integers in the smallest unit, up to uint256, so a network with 18 decimals is handled without rounding. The Bridge page requires 18 decimals.

### Protocol 7 native payments

Set `protocol7` on a built-in network in `NETWORKS` to enable native ASI balances and transfers. Omit it for the existing flow, including on 18-decimal networks. Replace the sample network ID, shard and genesis block hash with values verified independently by the network operator. Node base URLs can include a path prefix. Omit the final `/api` and use HTTPS, or HTTP on loopback for local fixtures.

```json
{
  "payments": {
    "ValidatorURL": "https://node.example/validator",
    "ReadOnlyURL": "https://node.example/observer",
    "nodeApiProfile": "rust",
    "shardId": "root",
    "nativeTokenDecimals": 18,
    "protocol7": {
      "networkId": "payments",
      "genesisHash": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      "phloPrice": "1",
      "phloLimit": 20000
    }
  }
}
```

The outer key selects the wallet network. The inner `networkId` must match node status. The SDK checks the node role, readiness, protocol, accounting version, ASI decimals, shard, network ID and genesis. The two optional fee parameters above show the defaults. Supply a positive decimal **string** for the atomic price and a positive safe integer for the limit. The maximum fee is their product in atomic units and must fit uint64. If the validator rejects those bounds, sending stays unavailable.

On **Send**, review the amount and maximum fee before confirming. The browser needs Web Locks and writable local storage. Before submitting, the wallet records the signed deploy ID for the sender and genesis. If submission or finalization is uncertain, return to **Send** in the same browser and origin. The wallet checks once after five seconds. Use **Check status** for another read of the original ID. The wallet blocks another payment from that address until the SDK reports a final outcome. Keep this storage intact and avoid submitting from a second device while the outcome is unknown.

History, contract deployment and bridge transfers are unavailable for this profile. Native transfers do not depend on an indexer or produce synthetic history entries.

### Validation Rules

Errors are fatal: `npm start` and `npm run build` stop in `vite.config.mts`, and if a bundle was built without that check, the SDK client is not created and the application shows the reason instead of failing deep inside the SDK.

- `NETWORKS` is missing or empty
- `NETWORKS` is not valid JSON (the parser message is included)
- `NETWORKS` is not a non-empty JSON object mapping ids to configurations
- **No entry is fully configured**. Supply a valid Protocol 7 entry or a network with valid `http(s)` values for `ValidatorURL`, `ReadOnlyURL` and `IndexerURL`, and valid `nativeTokenDecimals` when specified.
- A network explicitly requests Protocol 7 with an invalid profile, chain identity, endpoint or fee setting.
- **Invalid shard** — omit `shardId` or supply a non-blank string.
- **Duplicate endpoints**: two or more loaded entries have the same `ValidatorURL`, `ReadOnlyURL`, `IndexerURL`, `nodeApiProfile` and `nativeTokenDecimals` (compared after validation and fallbacks). The message lists the ids of the conflicting networks
- **Duplicate names**: two or more loaded entries have the same display name (`name`, or the id when `name` is absent), compared ignoring case. The message lists the name and the ids of the conflicting networks

Warnings keep the app running and are reported per network:

- The entry is not a non-empty object: skipped
- A string field (`name`, `nodeApiProfile` or an endpoint URL) has a non-string value other than `null`: the value is ignored, with the received type in the warning. `null` is treated as missing
- `ValidatorURL` is missing or not a valid `http(s)` URL: **the whole entry is skipped**. This is why placeholder entries such as `mainnet` and `testnet` with empty URLs never reach the SDK or the UI
- `ReadOnlyURL` is missing or invalid: kept as empty, reported as `reads is unavailable`. There is **no** fallback to `ValidatorURL`
- `IndexerURL` is missing or invalid: kept as empty, reported as `transaction history is unavailable`
- `nodeApiProfile` is missing or unsupported: the Wallet default profile, `rust`, is used
- `nativeTokenDecimals` is present but not an integer from 0 to 18: **the whole entry is skipped**

Network URLs must use `http` or `https` and contain a host. `BridgeBackendURL` also accepts same-origin paths and has the additional restrictions below. Every issue is logged once at startup with the `[NETWORKS env]` prefix, errors through `console.error` and warnings through `console.warn`.

### Network Model In The App

In application code a network is `Network` from [src/types/wallet.ts](src/types/wallet.ts), whose fields map onto the SDK ones: `validatorUrl` to `ValidatorURL` (deploys), `observerUrl` to `ReadOnlyURL` (read-only queries), `indexerUrl` to `IndexerURL` (GraphQL history), plus `nodeApiProfile` and `nativeTokenDecimals`.

The selected network id is persisted in `localStorage` under `asi_wallet_selected_network` by `WalletPreferencesStorage` ([src/services/walletPreferences.ts](src/services/walletPreferences.ts)) and restored by `getInitialNetwork()` on the next start. When no network survived validation, `UNCONFIGURED_NETWORK` is selected and the UI shows `Network is not configured`.

Networks that the SDK reports as busy are disabled in the network selector; the state comes from the `NETWORK_BUSY_CHANGED` event exposed through `useBusyNetworkIds`.

## Custom Networks

- Custom networks are added, edited and deleted on the **Network Settings** page.
- They are stored by the SDK in **IndexedDB** together with wallets and accounts, not in `localStorage`, and are shared by every wallet on the device.
- The form takes the name, the node API profile, the native token decimals and the endpoint URLs, and validates them before the network is created or updated. The name is required and must differ, ignoring case, from the names of all other networks, including the ones from `NETWORKS`. The profile defaults to `rust` and the decimals to 8, as in `NETWORKS`.
- Changing the configuration of the currently selected custom network invalidates the cached balance, history and validator phlo terms, so all three are reloaded from the new configuration.
- Networks from `NETWORKS` are marked as default: they are not listed on Network Settings, cannot be edited or deleted, and are always available in the network selector.
- Clearing browser storage removes custom networks along with the wallets.

## Bridge Configuration

The Bridge page supports the built-in `testnet` and `internal-dev` networks with the Rust node API and 18 native token decimals. Set `BridgeBackendURL` for each network that should appear in the Bridge selector and use the contract settings in [.env.example](.env.example) for its routes. Set `REACT_APP_BRIDGE_ENABLED=true` to enable transfers.

The selector shows only directions enabled by [Bridge API v2](src/bridge/api.ts) with matching route IDs, chain types, decimals and contracts. It hides a direction if the API marks either bridge application as unavailable (`available: false`).

For each deployment that sends transfers, set `shardId` in its `NETWORKS` entry or use `REACT_APP_BRIDGE_ASI_SHARD_ID` for Testnet and `REACT_APP_INTERNAL_DEV_BRIDGE_ASI_SHARD_ID` for Internal Dev. If both settings are present, they must agree. Both ASI nodes must report that shard before either direction can send.

[Bridge validation](src/bridge/asi.ts) checks both nodes again before submission. Each must report `networkId` as `ASItestnet`, 18 native token decimals, the configured shard and the correct validator or read-only role. Both must report the deployment's expected `minPhloPrice` of `100000000000` for Testnet or `1` for Internal Dev. A mismatch blocks transfers in both directions even when the route appears in the selector.

A bridge API base can be an HTTP(S) URL without credentials, a query string or a fragment. It can also be a same-origin path such as `/internal-bridge-api` with a reverse proxy serving that path.

Before rebuilding an existing deployment, move these values into the corresponding entries in `NETWORKS`:

| Previous setting | Destination |
| --- | --- |
| `REACT_APP_BRIDGE_API_BASE` | `testnet.BridgeBackendURL` |
| `REACT_APP_INTERNAL_DEV_BRIDGE_API_BASE` | `internal-dev.BridgeBackendURL` |
| `REACT_APP_EXPLORER_URL` | `ExplorerURL` on each network that should show the Explorer link |
| `REACT_APP_FAUCET_URL` | `FaucetURL` on each network that should show the Faucet link |

## Data Storage

| Data | Where | Key or scope |
| --- | --- | --- |
| Wallets, signers, accounts, custom networks | IndexedDB, managed by the SDK | SDK database, encrypted signer material |
| Selected network | `localStorage` | `asi_wallet_selected_network` |
| Pending Protocol 7 deploy ID | `localStorage` | `asi-wallet:p7:<genesisHash>:<sender>` |
| Selected account per wallet | `localStorage` | `asi_wallet_selected_accounts` |
| IDE files and workspace (Deploy Pro mode) | `localStorage` | `asi_wallet_ide_files`, `asi_wallet_ide_workspace` |
| Login audit log | IndexedDB via the storage adapter | Up to 100 entries under the hashed key `asi_wallet_login_audit_v1` |
| Login rate limit counters | Storage adapter (IndexedDB) with a `localStorage` fallback | hashed `asi_wallet_rate_limit_*` keys |
| Theme | `localStorage`, written by the theme slice | `darkMode` |
| Balance and transaction views | RTK Query in memory | Account and network revision |
| Bridge transfers | IndexedDB, `asi-wallet-bridge` | Route, source transaction, recovery data, ASI outcome and delivery status |

Pending transactions are no longer written to `localStorage`. The SDK reports them through the `pending` history source, backed by its own transaction reservations. History requests every source (`source: "all"`), and the History Status filter is applied in the wallet to the loaded records.

Authentication lives in Redux memory. Reloading returns to Login. Version 4 of the application database `asi_wallet_db` deletes the obsolete `sessions` store. If another tab blocks the upgrade, close the other wallet tabs to continue.

## Polling And Refresh Intervals

Polling intervals are constants, not environment variables. The earlier `REACT_APP_BALANCE_POLLING_INTERVAL` and `REACT_APP_DEPLOY_STATUS_POLLING_INTERVAL` variables are no longer read anywhere.

| Activity | Interval | Notes |
| --- | --- | --- |
| Dashboard balance | 120 s | Selected account only. History loads separately on its own page. |
| History | 120 s | Current account and network |
| Send balance | 60 s | Current sender |
| Accounts previews | On demand | Visible cards load missing balances and reuse cached values. |
| Header and Bridge node status | 300 s | Shared per endpoint. Bridge checks both the validator and the read-only node. |
| Send and Deploy phlo terms | On demand | Shared across pages. Network changes, edits to the active network or a new signing session invalidate the terms. Retry failed reads from the form. |
| [Bridge activity](src/hooks/useBridgeActivity.ts) | 6 s | Checks active transfers. Other pages check pending ASI locks every 15 s. |
| Bridge routes | 15 s | Retries after an API error or when no route is available. |
| [EVM source](src/hooks/useEvmBridge.ts) | 15 s | Balances, allowance and eligible fee estimates. Approval receipt retries run every 3 s, including in background tabs. |
| Signing session auto-lock | 15 min | SDK default `DEFAULT_AUTO_LOCK_MS`; [src/sdk/SdkClientProvider.tsx](src/sdk/SdkClientProvider.tsx) does not override it with `security.autoLockMs` |
| Deploy status | SDK events | Send and Deploy subscribe after submission. [ASI bridge monitoring](src/bridge/asiMonitor.ts) saves source outcomes for recovery. |

The [balance, history and node status intervals](src/constants/polling.ts) apply while the page is visible. A brief tab switch preserves the next deadline. On return, overdue reads can run immediately. The default unused query retention is 120 seconds. The 30-second account refetch threshold applies on subscription and does not set the polling interval.

On HTTP 429, Rust balance polling respects the SDK resume time. Node status checks wait at least 30 seconds and respect longer SDK deadlines. The header distinguishes a rate limit from a lost connection. Bridge can show the last successful update and cached fee while waiting for current terms before allowing a transfer.

## Docker Configuration

### docker-compose.yml

Compose serves the published image on port 3000. To change its configuration, build an image with your deployment’s .env.

### Dockerfile

The multi-stage `Dockerfile` installs dependencies, copies `.env.example` to `.env` when no `.env` is present, builds the application and serves `build/` with nginx. See [DEVELOPMENT.md](DEVELOPMENT.md#building-an-image-from-this-repository).



### nginx

[nginx.conf.template](nginx.conf.template) serves the SPA, sets cache headers, exposes `/health` and sets the security headers and the Content Security Policy. Extend the `connect-src` directive there when the deployment talks to endpoints that are not covered by it.

---

For development workflow and deployment instructions, see the [Development Guide](DEVELOPMENT.md).
