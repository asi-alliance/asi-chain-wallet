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

All configuration is **build time**. The application reads `process.env` only, and Create React App inlines those values into the bundle when it is built.

1. Create React App loads `.env.development.local`, `.env.local`, `.env.development` and `.env` in its usual order and exposes every `REACT_APP_*` variable.
2. [config-overrides.js](config-overrides.js) additionally parses `.env.local` if it exists, otherwise `.env`, with its own parser that unescapes the quoted `NETWORKS` JSON, and writes the result into `process.env`.
3. `DefinePlugin` then inlines `process.env.NETWORKS` and `process.env.NODE_ENV` explicitly. `NETWORKS` needs this because it is not prefixed with `REACT_APP_` and CRA would otherwise drop it.

Startup logs from that step are prefixed with `[config-overrides]` and report whether `NETWORKS` was found, its length and the network ids it contains.

`config-overrides.js` also validates `NETWORKS` with the same rules the application applies at startup (see [Validation Rules](#validation-rules)). Warnings are logged, and any error aborts both `npm start` and `npm run build` before webpack compiles anything, so a bundle with an invalid or duplicated network configuration is never produced or deployed.

> **There is no runtime configuration.** `docker-entrypoint.sh` still writes a `window._env_` object into `index.html`, but nothing in the application reads it. Changing environment variables requires a rebuild.

`.env.example` lists exactly the variables described below and is the template to copy. Its values are empty; the comment above `NETWORKS` shows the entry format with placeholder endpoints.

## Environment Variables

### Networks

| Variable | Required | Read by | Purpose |
| --- | --- | --- | --- |
| `NETWORKS` | Yes | [src/constants/networks.ts](src/constants/networks.ts) | JSON object mapping a network id to its endpoints. See [Network Management](#network-management) |

Missing or invalid: `npm start` and `npm run build` stop in `config-overrides.js` before webpack runs. A bundle built without that check does not create the SDK client and renders the validation message instead of the UI.

### Credentials

| Variable | Required | Read by | Purpose |
| --- | --- | --- | --- |
| `REACT_APP_WALLETCONNECT_PROJECT_ID` | No | [src/wagmiConfig.ts](src/wagmiConfig.ts) | WalletConnect project id used by RainbowKit when connecting an EVM destination wallet. Falls back to the literal `asi-wallet-bridge`, which is not a valid project id, so WalletConnect transports fail without a real value |
| `REACT_APP_CAPTCHA_TOKEN` | No | [src/utils/captchaFetch.ts](src/utils/captchaFetch.ts) | AWS WAF captcha API key for the feedback form. Without it the form posts through plain `fetch` and a warning is logged |

### External Links And Services

| Variable | Required | Read by | Purpose |
| --- | --- | --- | --- |
| `REACT_APP_FEEDBACK_FORM_URL` | No | [src/components/community/FeedbackForm/meta.ts](src/components/community/FeedbackForm/meta.ts) | Endpoint the feedback form posts to. Defaults to an empty string, which makes submission fail |
| `REACT_APP_JSAPI_URL` | No | [src/utils/captchaFetch.ts](src/utils/captchaFetch.ts) | AWS WAF captcha JS API bundle. Required together with `REACT_APP_CAPTCHA_TOKEN` for the captcha to be applied |

### Bridge: ASI Source Chain

Bridge is optional. The variables in the Bridge tables below are read only when
Bridge is enabled by a complete deployment; a build with none of them starts as a
wallet-only application. See [Bridge Configuration](#bridge-configuration).

| Variable | Required | Type | Purpose |
| --- | --- | --- | --- |
| `REACT_APP_ASI_CHAIN_ID` | Yes | number | Route id of ASI Chain in the bridge contracts |
| `REACT_APP_ASI_BRIDGE_URI` | Yes | string | `rho:id:...` URI of the bridge contract used by the lock deploy |

### Bridge: EVM Destinations

| Variable | Required | Type | Purpose |
| --- | --- | --- | --- |
| `REACT_APP_SEPOLIA_BRIDGE_ADDRESS` | Yes | address | Bridge contract on Sepolia |
| `REACT_APP_SEPOLIA_TOKEN_ADDRESS` | Yes | address | Wrapped ASI token on Sepolia |
| `REACT_APP_BASE_SEPOLIA_BRIDGE_ADDRESS` | Yes | address | Bridge contract on Base Sepolia |
| `REACT_APP_BASE_SEPOLIA_TOKEN_ADDRESS` | Yes | address | Wrapped ASI token on Base Sepolia |

Route ids for these two chains are not configurable: they come from `sepolia.id` and `baseSepolia.id` in `viem/chains`.

### Bridge: Cosmos Destination (Fetch.ai Dorado)

| Variable | Required | Type | Purpose |
| --- | --- | --- | --- |
| `REACT_APP_FETCHHUB_DORADO_ROUTE_ID` | Yes | number | Route id used by the bridge contracts |
| `REACT_APP_FETCHHUB_DORADO_CHAIN_ID` | Yes | string | Cosmos chain id, for example `dorado-1` |
| `REACT_APP_FETCHHUB_DORADO_BRIDGE_ADDRESS` | Yes | string | CosmWasm bridge contract address |
| `REACT_APP_FETCHHUB_DORADO_DENOM` | Yes | string | Native denom used for balances and fees |
| `REACT_APP_FETCHHUB_DORADO_RPC_URL` | Yes | url | Tendermint RPC endpoint |
| `REACT_APP_FETCHHUB_DORADO_REST_URL` | Yes | url | REST (LCD) endpoint |

### Bridge: Cardano Destination (Preprod)

| Variable | Required | Type | Purpose |
| --- | --- | --- | --- |
| `REACT_APP_CARDANO_PREPROD_ROUTE_ID` | Yes | number | Route id used by the bridge contracts |
| `REACT_APP_CARDANO_PREPROD_NETWORK_ID` | Yes | string | Cardano network name, for example `preprod` |
| `REACT_APP_CARDANO_PREPROD_NETWORK_MAGIC` | Yes | number | Network magic of that network |
| `REACT_APP_CARDANO_PREPROD_BRIDGE_ADDRESS` | Yes | string | Bridge script address |
| `REACT_APP_CARDANO_PREPROD_POLICY_ID` | Yes | string | Policy id of the bridged asset |
| `REACT_APP_CARDANO_PREPROD_ASSET_NAME` | Yes | string | Hex encoded asset name |
| `REACT_APP_CARDANO_PREPROD_KOIOS_URL` | No | url | Koios API used to build the lock transaction. Defaults to an empty string, which makes transaction building fail |

## Network Management

Parsing and validation live in [src/config/networksEnv.ts](src/config/networksEnv.ts). The module takes the raw string and has no browser dependencies, so the same code runs in the browser and in `config-overrides.js`, which loads it through `ts-node`. See [DEVELOPMENT.md](DEVELOPMENT.md#build-time-modules-in-srcconfig) for the rules every module in `src/config/` follows.

In the application, `process.env.NETWORKS` is read in exactly one place, [src/constants/networks.ts](src/constants/networks.ts). It passes the variable to `parseNetworksEnv` once at startup and exports everything the app needs:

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
| `IndexerURL` | Yes for a complete network | Indexer GraphQL endpoint: transaction history |
| `ExplorerURL` | No | HTTP(S) link to show in the menu when this network is selected |
| `FaucetURL` | No | HTTP(S) link to show in the menu when this network is selected |
| `BridgeBackendURL` | For bridge access | Bridge API base for the built-in `testnet` and `internal-dev` networks. See [Bridge Configuration](#bridge-configuration) |
| `nodeApiProfile` | Recommended | Node API dialect, `rust` or the legacy `scala` (validated by the SDK). Defaults to the Wallet default, `rust` |
| `shardId` | No | Signing shard for standard transfers and deploys. The SDK uses this value when the validator omits its shard and checks for a match when the validator reports it |
| `nativeTokenDecimals` | No | Decimals of the native token, an integer from 0 to 18. Defaults to 8 (`NATIVE_TOKEN_DECIMALS_AMOUNT` in the SDK) |
| `name` | No | Display name. Defaults to the id |

**Set `nodeApiProfile` explicitly for every network**: `rust` for networks served by the Rust node, `scala` for networks served by the legacy Scala node. A missing profile logs a startup warning and defaults to the Wallet default, `rust`, and a network on the wrong profile talks to the node through the wrong API. The profile also decides the highest phlo price the SDK accepts (`MAX_UINT256` for `rust`, `Number.MAX_SAFE_INTEGER` for `scala`) and how the transfer gas reserve is computed.

`nativeTokenDecimals` drives amount parsing and formatting for that network. Amounts are exact integers in the smallest unit, up to uint256, so a network with 18 decimals is handled without rounding. The Bridge page requires 18 decimals.

### Validation Rules

Errors are fatal: `npm start` and `npm run build` stop in `config-overrides.js`, and if a bundle was built without that check, the SDK client is not created and the application shows the reason instead of failing deep inside the SDK.

- `NETWORKS` is missing or empty
- `NETWORKS` is not valid JSON (the parser message is included)
- `NETWORKS` is not a non-empty JSON object mapping ids to configurations
- **No entry is fully configured**: at least one network needs valid `http(s)` values for `ValidatorURL`, `ReadOnlyURL` and `IndexerURL`, and a valid `nativeTokenDecimals` when specified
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

Bridge is optional and is gated by configuration rather than by a separate
build. [src/bridge/routes.ts](src/bridge/routes.ts) builds a deployment only
when `BridgeBackendURL`, the ASI route id and bridge URI, and at least one EVM
destination are valid. When no deployment is complete, the Wallet starts
normally, hides the Bridge navigation item and redirects `/bridge` to the
wallet; incomplete values are simply not used and do not stop startup. When a
deployment is complete, the Bridge page loads on demand, so a wallet-only build
does not include the wagmi, RainbowKit or chain SDK code paths.

For each deployment that sends transfers, set `shardId` in its `NETWORKS` entry or use `REACT_APP_BRIDGE_ASI_SHARD_ID` for Testnet and `REACT_APP_INTERNAL_DEV_BRIDGE_ASI_SHARD_ID` for Internal Dev. If both settings are present, they must agree. Both ASI nodes must report that shard before either direction can send.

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
| Selected account per wallet | `localStorage` | `asi_wallet_selected_accounts` |
| IDE files and workspace (Deploy Pro mode) | `localStorage` | `asi_wallet_ide_files`, `asi_wallet_ide_workspace` |
| Login rate limit counters | Storage adapter (IndexedDB) with a `localStorage` fallback | hashed `asi_wallet_rate_limit_*` keys |
| Theme | `localStorage`, written by the theme slice | `darkMode` |
| Transaction history and balances | Not persisted: RTK Query cache in memory, refetched from the indexer | |

Pending transactions are no longer written to `localStorage`. The SDK reports them through the `pending` history source, backed by its own transaction reservations. The History and Dashboard pages request every source (`source: "all"`), and the History Status filter is applied in the wallet to the loaded records.

The session itself is not persisted: the authenticated state lives in Redux memory, so a reload returns to the Login page. The `sessionStorage` and IndexedDB session helpers under `src/services` belong to the pre-SDK implementation and are not part of the current flow.

## Polling And Refresh Intervals

Polling intervals are constants, not environment variables. The earlier `REACT_APP_BALANCE_POLLING_INTERVAL` and `REACT_APP_DEPLOY_STATUS_POLLING_INTERVAL` variables are no longer read anywhere.

| Interval | Value | Defined in |
| --- | --- | --- |
| Balance and history refresh on Dashboard and History, balance refresh on Send | 30 s | `ACCOUNT_DATA_POLLING_INTERVAL_SECONDS` in [src/constants/polling.ts](src/constants/polling.ts) |
| Network status check in the header | 60 s, and immediately on a network switch; results of checks started for the previous network are dropped | [src/components/Layout/Layout.tsx](src/components/Layout/Layout.tsx) |
| Validator phlo terms (minimum phlo price, maximum phlo limit, transfer gas reserve) | Not polled | Cached by the SDK network session (`SdkWalletService.getPhloTerms`, the `getPhloTerms` query in [src/store/WalletsStore/api.ts](src/store/WalletsStore/api.ts)). The wallet reloads the terms when the selected network changes or its configuration is updated, and may recheck the validator status when the SDK returns price 1 |
| Signing session auto-lock | 15 min | SDK default `DEFAULT_AUTO_LOCK_MS`; [src/sdk/SdkClientProvider.tsx](src/sdk/SdkClientProvider.tsx) does not override it with `security.autoLockMs` |
| Deploy status | Event driven | The SDK deploy watcher, wired in [src/store/WalletsStore/thunks.ts](src/store/WalletsStore/thunks.ts): the `subscribe` callback returned by `transfer` and `deploy` for transfers and contract deploys, and `SdkWalletService.watchDeploy` for bridge locks |

## Docker Configuration

### docker-compose.yml

`docker-compose.yml` runs the **published image** and passes a single variable:

```yaml
services:
  asi-chain-wallet:
    image: public.ecr.aws/f6y9h6x4/asi-chain/wallet:latest
    container_name: asi-chain-wallet
    ports:
      - "3000:80"
    environment:
      - NETWORKS=${NETWORKS:-<default devnet/testnet/mainnet JSON>}
    restart: unless-stopped
```

Because configuration is baked in at build time, setting `NETWORKS` on the container only affects an image that is built with it. To run your own configuration, build an image from a tree whose `.env` contains the values you need.

### Dockerfile

The multi-stage `Dockerfile` installs dependencies, copies `.env.example` to `.env` when no `.env` is present, builds the application and serves `build/` with nginx. See [DEVELOPMENT.md](DEVELOPMENT.md#building-an-image-from-this-repository).

### docker-entrypoint.sh

The entrypoint writes `/usr/share/nginx/html/env-config.js` with `window._env_` (`REACT_APP_WALLETCONNECT_PROJECT_ID` and three `REACT_APP_RCHAIN_*` variables), injects the script tag into `index.html` and runs `envsubst` over the nginx template. None of this reaches the application: the `REACT_APP_RCHAIN_*` variables are not read by any current code path, the nginx template contains no placeholders to substitute, and no application code reads `window._env_`.

### nginx

[nginx.conf.template](nginx.conf.template) serves the SPA, sets cache headers, exposes `/health` and sets the security headers and the Content Security Policy. Extend the `connect-src` directive there when the deployment talks to endpoints that are not covered by it.

---

For development workflow and deployment instructions, see the [Development Guide](DEVELOPMENT.md).
