<div align="center">

# ASI Chain Wallet

[![Status](https://img.shields.io/badge/Status-BETA-FFA500?style=for-the-badge)](https://github.com/asi-alliance/asi-chain-wallet)
[![Version](https://img.shields.io/badge/Version-0.3.0-A8E6A3?style=for-the-badge)](https://github.com/asi-alliance/asi-chain-wallet/releases)
[![License](https://img.shields.io/badge/License-Apache%202.0-1A1A1A?style=for-the-badge)](LICENSE)
[![Docs](https://img.shields.io/badge/Docs-Available-C4F0C1?style=for-the-badge)](https://docs.asichain.io)

<h3>A modern wallet for ASI Chain</h3>

Part of the [**Artificial Superintelligence Alliance**](https://superintelligence.io) ecosystem

*Uniting Fetch.ai, SingularityNET, and CUDOS*

</div>

---

## Table of Contents

1. [Overview](#overview)
2. [Branches and Testnet Image](#branches-and-testnet-image)
3. [Key Features](#key-features)
4. [Wallets and Accounts](#wallets-and-accounts)
5. [Wallet Session and Auto-Lock](#wallet-session-and-auto-lock)
6. [Fees, Deploy Pricing and Node Refusals](#fees-deploy-pricing-and-node-refusals)
7. [Bridge](#bridge)
8. [Built on the ASI Wallet SDK](#built-on-the-asi-wallet-sdk)
9. [Known Limitations](#known-limitations)
10. [Quick Start](#quick-start)
11. [Architecture Overview](#architecture-overview)
12. [Security Model](#security-model)
13. [Project Structure](#project-structure)
14. [Commands](#commands)
15. [E2E Testing](#e2e-testing)
16. [Documentation](#documentation)
17. [Contributing](#contributing)
18. [Quick Troubleshooting](#quick-troubleshooting)
19. [License](#license)

---

## Overview

ASI Chain Wallet is a web wallet for ASI Chain, built with React and TypeScript. It runs entirely in the browser: there is no backend of its own, and it talks directly to the configured validator, read-only and indexer endpoints.

Every wallet operation - key generation, storage, unlocking, balances, transfers, Rholang deploys and transaction history - is served by the [ASI Wallet SDK](#built-on-the-asi-wallet-sdk) (`@asichain/asi-wallet-sdk`). The application layer owns the UI, the Redux state and the cross-chain bridge flow.

The wallet also supports Rholang deployment in Lite and Pro modes and two-way transfers between ASI Chain and configured EVM networks.

## Branches and Testnet Image

`main` is the default branch on GitHub. Start development branches from `dev`
and target `dev` when opening a pull request.

For a testnet release from `public.ecr.aws/l2u2v4a8/asi-chain/wallet`, pin the
image digest and check the startup instructions for that release. Images packaged
with the testnet entrypoint listen on port 8080. At startup, supply public URLs
in `WALLET_VALIDATOR_URL`, `WALLET_OBSERVER_URL` and `WALLET_INDEXER_URL`.

The [repository Dockerfile](Dockerfile) builds a static site served on port 80.
See [Using Docker](#using-docker) for the image and ports used by Compose.

## Key Features

- **HD wallet model** - one wallet per Secret Recovery Phrase, with multiple accounts derived from it on demand
- **Keyfile export and import** - export the open wallet as an encrypted keyfile, import a keyfile as a new wallet or import selected accounts from it into an existing one
- **Private key wallets** - generate a new private key or import an existing one; either way the result is a single-account wallet that cannot derive further accounts
- **Send and Receive** - address validation, QR code for the account address, QR scanning for the recipient, confirmation modal with the SDK's transfer gas reserve
- **Bridge** - transfer ASI in either direction between a supported ASI network and Sepolia or Base Sepolia, and track delivery in [Bridge](#bridge)
- **Rholang deployment** - Lite mode for a single contract, Pro mode with a Monaco editor, file explorer, tabs, workspace import and export, and a console; deploys are signed with the validator minimum phlo price or a higher price set in Pro mode (see [Fees, Deploy Pricing and Node Refusals](#fees-deploy-pricing-and-node-refusals))
- **Exact amounts** - balances, transfers and fees are exact integers in the smallest unit, up to uint256, for native tokens with up to 18 decimals
- **Node refusals with a reason** - when the node refuses a transaction, the wallet shows the reason or a standard error message
- **Transaction history** - auto-refreshed every two minutes while History is visible, with Date, Type, Status, From, To, Amount and Details column filters, a transaction details modal and deploy id copying (see [Known Limitations](#known-limitations))
- **Multiple networks** - networks from the `NETWORKS` environment variable plus custom networks added at runtime, each with its node API profile (`scala` or `rust`) and native token decimals, with busy networks disabled in the selector
- **Wallet session with SDK auto-lock** - the password is requested again as soon as the signing session expires
- **Dark and light theme**
- **Progressive Web App** - installable, with a service worker registered in production builds

## Wallets and Accounts

The wallet follows the HD model of the SDK.

- A **wallet** is one signer, created from a Secret Recovery Phrase and protected by a password. The recovery phrase is shown once at creation and is never stored in readable form.
- An **account** is derived from that wallet. New accounts are added on the Accounts page with **Create Account**, which asks for the wallet password (no new password is created) and derives the next account.
- Only **one wallet is open at a time**. The Login page lists every wallet stored on the device, and opening one closes any other open wallet.
- The selected account is remembered per wallet in `localStorage`; accounts can be renamed, and both accounts and wallets can be removed. Removing the last account of a wallet, or the only account of a private key wallet, deletes the whole wallet from the device after a confirmation. Account cards reuse cached balances and request missing values as they scroll into view.
- The Accounts page shows the primary account, the derived accounts under **Your sub-accounts** (hidden when there are none) and a **Wallet backup** section with **Export Keyfile**.
- **Keyfile export** produces an encrypted file for the open wallet. Anyone with that file and its password controls the wallet.
- **Keyfile import** either registers a new wallet or, when the keyfile belongs to a wallet that already exists on the device, imports the selected accounts into it. The second case is an import, not a login: the Login page says so explicitly and offers to select the affected wallet.
- **Private key wallets** are created from a newly generated key or imported from an existing one, for example for wallets created before the HD model. Either way the result is a wallet of type `PRIVATE_KEY` with exactly one account, and the Accounts page hides **Create Account** for it because nothing can be derived from a bare key.
- **Recovery phrase input** accepts a whole phrase pasted into any word field and spreads it over the fields from that position. A phrase with the wrong number of words is reported, and non-Latin letters are rejected with a keyboard layout hint.

Entry points: the first-run widget on the Accounts page and the Login page offer the same five actions under the same labels. An **Account Type** selector (HD wallet or Private key wallet) chooses which pair of create and import actions is shown; keyfile import is always available.

| Account Type | Action | Result |
| --- | --- | --- |
| HD wallet | Create Wallet | New HD wallet from a generated recovery phrase |
| HD wallet | Import Wallet | HD wallet restored from a recovery phrase |
| Private key wallet | Create Private Key Wallet | New wallet of type `PRIVATE_KEY` from a generated private key, shown once for backup |
| Private key wallet | Import Private Key | New wallet of type `PRIVATE_KEY` holding exactly one account, not an account added to an existing HD wallet |
| Any | Import Wallet from keyfile | New wallet, or the selected accounts imported into the wallet the keyfile belongs to |

## Wallet Session and Auto-Lock

The previous fixed session timeout is gone. The session is now split in two layers.

**Open wallet.** Logging in opens the wallet in the SDK with its password. While it is open, the app can read addresses, balances and history without any further prompt. The authenticated state lives in Redux memory only, so reloading the page ends the session and returns to the Login page; **Logout** closes every open wallet explicitly.

**Signing session.** Unlocking also starts a signing session that holds the decrypted key material for **15 minutes**. This is the SDK default (`DEFAULT_AUTO_LOCK_MS`): [src/sdk/SdkClientProvider.tsx](src/sdk/SdkClientProvider.tsx) does not pass `security.autoLockMs` to `Client.create`. The timer starts when the wallet is unlocked and is not extended by activity. When it elapses, the SDK wipes the secret and emits a lock event; the wallet itself stays open.

**After auto-lock.** Any operation that needs the key - a transfer, a Rholang deploy, a bridge lock - is retried with a password prompt: the shared [useWalletSessionAction](src/hooks/useWalletSessionAction.ts) hook detects the locked wallet, opens the password modal, and replays the same action with the password supplied there. Operations that always take the password explicitly (deriving an account, exporting a keyfile) ask for it regardless of the session state.

In practice signed operations go through without a prompt for 15 minutes after the wallet is unlocked, and the first signed operation after that asks for the password again.

## Fees, Deploy Pricing and Node Refusals

Validators can require a minimum phlo price above 1 and cap the phlo limit; the Rust Testnet does both. The wallet reads these **validator phlo terms** through the SDK and uses them for transfers and contract deploys. It does not query the validator status itself.

- **Terms.** `SdkWalletService.getPhloTerms` returns the minimum phlo price, the maximum phlo limit (when the node sets one) and the transfer gas reserve. Send and Deploy share cached terms across page changes. A new signing session invalidates the previous terms. The wallet reloads them when the selected network changes or its configuration is updated, and may recheck the validator status when the SDK returns price 1. The terms follow the network `nodeApiProfile`, see [CONFIGURATION.md](CONFIGURATION.md#entry-format).
- **Send.** The amount check, **Max** and the confirmation fee use the SDK transfer gas reserve. The Rust profile uses the maximum phlo charge as its reserve. The Scala profile uses the SDK's fixed reserve. Send and Max stay unavailable until the terms are loaded, and a load failure is shown on the page. The confirmation keeps the reserve it was opened with.
- **Deploy, Lite mode.** The deploy is signed with the validator minimum phlo price, shown read-only.
- **Deploy, Pro mode.** The price starts at the minimum and accepts a higher whole number. It returns to the minimum when the network changes.
- **Phlo limit.** The default limit is 20,000,000. It is not reduced to the validator maximum automatically: a higher limit is reported on the field together with the node maximum.
- **Checks.** The phlo limit and price are checked with the SDK `validatePhloSettings`, so the form shows the same messages the SDK uses when it signs. The confirmed price is the one that is signed and the one the cost and balance check use.
- **Node refusals.** When the node refuses a transaction, the wallet shows the node's reason for some errors and a standard message for others. For some temporary refusals it suggests retrying later. If the submission outcome is unknown, the wallet asks the user to check transaction history before retrying.

## Bridge

Bridge shows the directions that match both the [local configuration](CONFIGURATION.md#bridge-configuration) and the Bridge API. Transfers require a built-in ASI network (`testnet` or `internal-dev`) with the Rust API and 18 decimals, a configured ASI shard, a Sepolia or Base Sepolia route and `REACT_APP_BRIDGE_ENABLED=true`.

1. Select the ASI network and direction. Connect an injected EVM wallet and check both account addresses.
2. **From ASI**, review the amount and fee before signing the lock. The wallet checks the validator and read-only node against the configured shard. It uses the validator minimum phlo price and caps the requested 5,000,000,000 phlo at the validator maximum (20,000,000 if omitted).
3. **From EVM**, select **Approve ASI** if the token allowance is insufficient. After confirmation, check the refreshed allowance and select **Lock** on the source chain. **Stop waiting** ends approval tracking only. The approval can still confirm.
4. Follow the source transaction and destination delivery separately in Bridge activity. **Disconnect EVM wallet** ends the connection. Reconnect after a reload or disconnection to perform another wallet action.

### Recovering a pending lock

If the wallet cannot confirm submission, check the sending wallet before trying again. For an EVM lock, select **Check Lock status**. If **Recovery options** appears, check the displayed network, sender and nonce. Paste the lock or replacement transaction hash and select **Verify hash**.

If the original request is still open in the wallet, decline it before requesting cancellation. Cancellation requires the sending account and submits a zero-ETH self-transfer with the same nonce. It costs a network fee and the original lock can still confirm first.

For an ASI lock, check the deploy ID in Bridge activity. The wallet saves the source outcome locally so it can resume tracking delivery. Until the source outcome is known, the wallet keeps the reserved amount out of the spendable balance even if the SDK reservation expires.

## Built on the ASI Wallet SDK

Wallet operations are served by `@asichain/asi-wallet-sdk`, installed from the npm registry (`^2.4.0` in `package.json`; 2.4.0 is the minimum). The client is created once in [src/sdk/SdkClientProvider.tsx](src/sdk/SdkClientProvider.tsx) and wrapped for the app by [src/sdk/SdkWalletService.ts](src/sdk/SdkWalletService.ts).

The SDK provides mnemonic generation and validation, wallet creation, opening and closing, account derivation, renaming and removal, keyfile export, preview and import, address and amount conversion, available balance (net of reservations), transfers, deploys, the validator phlo terms and their checks, node refusal reasons, explore, deploy status watching, transaction history, the network registry with node API profiles, custom networks and busy-network events, and the session policy with auto-lock.

### Temporarily Disabled by the Migration

| Item | Where | Condition for restoring it |
| --- | --- | --- |
| History pagination and the load more control | [src/pages/History/History.tsx](src/pages/History/History.tsx), `HISTORY_LIMIT` in [src/store/WalletsStore/api.ts](src/store/WalletsStore/api.ts) | An indexer root field that returns the combined ordered timeline under one offset and limit, and an SDK `getTransactionsHistory` built on it (see [Known Limitations](#known-limitations)) |
| CSV and JSON export of history | [src/pages/History/History.tsx](src/pages/History/History.tsx) | The SDK exposes a history download flow |
| ETH address format on the Receive page | [src/pages/Receive/Receive.tsx](src/pages/Receive/Receive.tsx) | The SDK exposes the Ethereum address of an account |

### Removed and Relocated Functionality

- The standalone **IDE page is gone**. Its functionality is **Pro mode on the Deploy page**: the mode selector switches between Lite mode (a single contract editor) and Pro mode ([DeployProModeWidget](src/components/DeployProModeWidget)), which provides the Monaco editor, the file explorer, tabs, workspace import and export and the console. There is no `/ide` route.
- **Settings is now Network Settings only.** The page adds, edits and deletes custom networks. The former auto-lock timer entry is gone, replaced by the SDK auto-lock described above; theme switching lives in the header.
- **Wallet storage** belongs to the SDK. The application initializes its separate [storage adapter](src/services/storage) for login protection. The version 4 upgrade removes the obsolete sessions store.
- **Multisig, hardware wallet, two-factor authentication, biometric authentication, backup and recovery, and token swap** modules have been removed. They were written against the pre-SDK vault and were not reachable from any route or UI control.
- **Background refresh** follows the [visible page and network](CONFIGURATION.md#polling-and-refresh-intervals). Dashboard loads the selected balance. Opening History loads the transaction list. Send and Deploy subscribe to SDK updates, and ASI bridge locks share a [deploy monitor](src/bridge/asiMonitor.ts).
- The `/keys` route still serves the standalone key generator; it is not linked from the navigation.

## Known Limitations

### Transaction History Has No Pagination

History loads one page of pending and executed transactions. Filters apply only to loaded rows. Older transactions may be missing without warning.

The wallet requests 50 records. SDK 2.4.0 applies the limit separately to transfers and deployments, so the merged list can exceed 50 rows. When merging pending records, the SDK caps the combined page at 50. A shared offset cannot reliably paginate both lists. See [asi-chain-wallet-sdk#178](https://github.com/asi-alliance/asi-chain-wallet-sdk/issues/178).

**Blocked by:** Devnet migration to the Rust indexer, a single indexer root field returning the combined ordered timeline under one offset and limit, and an updated `getTransactionsHistory` in the SDK built on that root field.

**Once unblocked:** restore pagination or a load more control in the history page, move the column filters to the server side query so they cover the full timeline, re-enable CSV and JSON export, and update this section.

### Other Limitations

- **A page reload ends the session.** The authenticated state is not persisted, so the wallet must be opened with its password again after every reload.
- **Bridge availability depends on both ASI nodes.** During rate limiting, Bridge can show a cached fee and the last successful update time. A transfer requires fresh terms.
- **A cached validator minimum can become stale.** If the validator raises its minimum and rejects a transaction, reload the page or switch networks to read the latest terms.
- **Source builds embed configuration.** Vite reads the deployment settings at build time. Rebuild after changing [`NETWORKS`](CONFIGURATION.md#network-management) or other build settings.

## Quick Start

### Local Development

The ASI Wallet SDK is installed from the npm registry together with the other dependencies.

```bash
# 1. Clone the repository
git clone --branch dev https://github.com/asi-alliance/asi-chain-wallet.git
cd asi-chain-wallet

# 2. Install dependencies
npm ci

# 3. Configure the environment
cp .env.example .env
# Set NETWORKS. Configure bridge routes if needed.

# 4. Start the development server
npm start
```

> **Important**: a missing or invalid `NETWORKS` stops `npm start` and `npm run build` before compilation. For existing deployments, see how to [move the service URLs into `NETWORKS`](CONFIGURATION.md#bridge-configuration).

The wallet will be available at [http://localhost:3000](http://localhost:3000).

### Using Docker

The checked-in [docker-compose.yml](docker-compose.yml) runs
`public.ecr.aws/f6y9h6x4/asi-chain/wallet:latest` and maps host port 3000 to
container port 80. It uses the published image as-is, without building the
checkout or passing `NETWORKS`. For the separate testnet image, see
[Branches and Testnet Image](#branches-and-testnet-image).

```bash
docker-compose up -d     # wallet at http://localhost:3000
docker-compose down
```

To use your own networks, set `NETWORKS` in `.env` and [build an image from this repository](DEVELOPMENT.md#building-an-image-from-this-repository).

### Production Build

```bash
npm run build     # production build into build/
npm run serve     # serve the build locally
npm run deploy:gh # publish build/ to GitHub Pages
```

## Architecture Overview

```
┌──────────────────────────────────────────────────────────────────────┐
│                               Browser                                │
├──────────────────────────────────────────────────────────────────────┤
│  ┌────────────────┐  ┌───────────────────┐  ┌────────────────────┐   │
│  │   React UI     │  │  Redux Toolkit    │  │  Browser storage   │   │
│  │  pages /       │  │  slices +         │  │  IndexedDB (SDK)   │   │
│  │  components    │  │  RTK Query cache  │  │  localStorage (UI) │   │
│  └───────┬────────┘  └─────────┬─────────┘  └──────────┬─────────┘   │
│          │                     │                       │             │
│  ┌───────▼─────────────────────▼───────────────────────▼──────────┐  │
│  │                 ASI Wallet SDK client (src/sdk)                │  │
│  │  keys and signers - accounts - balances - transfers - deploys  │  │
│  │  history - networks - session policy and auto-lock             │  │
│  └───────┬────────────────────────────────────────────────────────┘  │
│          │                                                           │
│  ┌───────▼────────────────────────────────────────────────────────┐  │
│  │  App layer: EVM bridge (wagmi / viem), IDE storage,            │  │
│  │  captcha, feedback form                                        │  │
│  └───────┬────────────────────────────────────────────────────────┘  │
└──────────┼───────────────────────────────────────────────────────────┘
           │
   ┌───────┴───────────┬────────────────────┬─────────────────────┐
   │                   │                    │                     │
┌──▼───────┐   ┌───────▼─────┐   ┌──────────▼────────┐   ┌────────▼─────────┐
│ Validator│   │  Read-only  │   │  Indexer GraphQL  │   │  External chains │
│   node   │   │    node     │   │                   │   │ EVM + Bridge      │
└──────────┘   └─────────────┘   └───────────────────┘   └──────────────────┘
                        ASI Chain
```

## Security Model

### Keys

- Key material is generated, encrypted and stored by the SDK in IndexedDB. The application layer holds account metadata and addresses, never a private key.
- The wallet password decrypts the signer. It is required to open a wallet, to derive an account, to export a keyfile, and to sign once the 15-minute signing session has elapsed.
- The Secret Recovery Phrase is displayed only at creation. There is no recovery: losing the phrase, or the keyfile together with its password, means losing the wallet.

### Access Control

- Login is rate limited: 5 failed attempts within 15 minutes lock that wallet for 15 minutes. The counter is shared across tabs and stored with the storage adapter, and login attempts are written to an audit log.
- Concurrent login attempts are serialized with a cross-tab lock, and the rate limit is re-checked inside it.
- Only one wallet is open at a time; opening another one closes the previous.

### Network

- The wallet contacts the configured validator, read-only node and indexer. Bridge also uses the configured bridge API and EVM RPC endpoints.
- Endpoints come from configuration, not from user-generated content; custom networks are validated before they are added.
- The production nginx image sets a Content Security Policy, `X-Frame-Options`, `X-Content-Type-Options` and a referrer policy.

## Project Structure

```
asi-chain-wallet/
├── src/
│   ├── components/   # UI foundation (Button, Input, Select, ModalWindow, ...),
│   │                 # modals and wallet forms
│   ├── pages/        # Dashboard, Send, Receive, Bridge, Accounts,
│   │                 # History, Deploy, Settings, Login, KeyGenerator
│   ├── sdk/          # SDK client, provider and SdkWalletService wrapper
│   ├── store/        # Redux: Auth, WalletsStore (+ RTK Query api), theme, ...
│   ├── hooks/        # useWalletSessionAction, useDeployContract, history
│   │                 # filters, focus trap, bridge hooks, ...
│   ├── bridge/       # routes, transfer journal, source monitoring and recovery
│   ├── services/     # IDE storage, login protection and concurrency limits
│   ├── config/       # NETWORKS parsing and validation, shared with the build
│   ├── constants/    # networks, gas, polling, token
│   ├── contracts/    # EVM bridge and token ABIs
│   ├── styles/       # theme tokens and global styles
│   ├── utils/        # crypto, validation, exact amounts and formatting,
│   │                 # deploy fees, history filters
│   └── types/        # wallet, transactions, bridge session types
├── public/           # Static assets, manifest and service worker
├── tests-automation/ # WebdriverIO configuration and page objects
├── CONFIGURATION.md  # Environment variables, NETWORKS, storage
├── DEVELOPMENT.md    # Setup, scripts, Docker, CI/CD, troubleshooting
├── vite.config.mts       # Vite configuration: env loading, polyfills, chunks
└── buildspec.example.yml # AWS CodeBuild example
```

## Commands

```bash
# Development
npm start              # dev server on port 3000 (PORT=3001 npm start to change it)
npm run lint           # ESLint over src
npm run type-check     # tsc --noEmit
npm run knip           # check unused files, exports and dependencies
npm run gate           # type-check, lint and Knip
npm test -- --watchAll=false --runInBand # run all unit tests once

# Building
npm run build          # production build into build/
npm run serve          # serve build/ locally
npm run analyze        # build with source maps and analyze build/assets

# Deployment
npm run deploy:gh      # publish build/ to GitHub Pages
```

See [Development](DEVELOPMENT.md#testing) for test setup and [CI checks](DEVELOPMENT.md#cicd-pipeline).

## E2E Testing

E2E tests use **WebdriverIO** with **LambdaTest** cloud execution. The repository currently contains the configuration and the page objects, but **no spec files**: both configs point at `./TestSuites/**/*.test.js` under `tests-automation/`, and that directory is not in the repository.

It also cannot be committed as it stands: the root `.gitignore` excludes `*.test.*` and `*-test.*`, so spec files matching the configured pattern stay untracked. Bringing specs back means either adding an exception such as `!tests-automation/**/*.test.js` to `.gitignore`, or renaming the spec pattern (for example `*.e2e.js`) and updating `specs` in both configs. See [DEVELOPMENT.md](DEVELOPMENT.md#e2e-tests).

```
tests-automation/
├── pages/              # AccountsPage, DashboardPage, DeployPage, HistoryPage,
│                       # NavbarPage, NetworkPage, ReceivePage, TransactionsPage, BasePage
├── wdio.web.conf.js    # Windows 11 and macOS Sonoma browsers on LambdaTest
└── wdio.mobile.conf.js # mobile capabilities on LambdaTest
```

Both configs read credentials from the **repository root** `.env`:

```ini
LT_USER_NAME=your_username
LT_ACCESS_KEY=your_access_key
URL_TO_TEST=http://localhost:3000
```

Run them from `tests-automation/` once spec files exist:

```bash
cd tests-automation
npx wdio run wdio.web.conf.js
npx wdio run wdio.mobile.conf.js
```

Test results: [https://automation.lambdatest.com](https://automation.lambdatest.com)

## Documentation

- **[CONFIGURATION.md](CONFIGURATION.md)** - environment variables, `NETWORKS` parsing and validation, storage, Docker
- **[DEVELOPMENT.md](DEVELOPMENT.md)** - setup, the SDK dependency, scripts, Docker, CI/CD, troubleshooting
- **[docs.asichain.io](https://docs.asichain.io)** - user-facing documentation

## Contributing

Known issues and bugs are tracked in the [Issues](https://github.com/asi-alliance/asi-chain-wallet/issues) section.
If you encounter a problem that is not listed, please open a new issue and provide as much detail as possible.

1. Fork the repository and start from its current `dev`
2. Create your feature branch (`git checkout -b feature/AmazingFeature`)
3. Commit your changes (`git commit -m 'Add some AmazingFeature'`)
4. Push to the branch (`git push origin feature/AmazingFeature`)
5. Open a Pull Request targeting `dev`

## Quick Troubleshooting

- **No Bridge routes appear**. Check the network ID and contracts against [Bridge configuration](CONFIGURATION.md#bridge-configuration). Confirm that the Bridge API lists the requested direction and does not mark either bridge application as unavailable.
- **`npm start` or `npm run build` stops with `[vite.config] Invalid NETWORKS env config`**: `NETWORKS` is missing, is not valid JSON, contains no fully configured network, or contains duplicate networks (same endpoints, `nodeApiProfile` and `nativeTokenDecimals`, or same name). The message names the problem and the conflicting ids. See [CONFIGURATION.md](CONFIGURATION.md#validation-rules).
- **The app renders a configuration message instead of the UI**: the bundle was built without the build-time check and `NETWORKS` fails validation. The exact reason is in the message and in the `[NETWORKS env]` console output.
- **`@asichain/asi-wallet-sdk` cannot be resolved**: dependencies are not installed or the install failed; run `npm ci` again.
- **Send, Max or Deploy is unavailable while loading fees**: wait for the wallet to load the validator phlo terms. If loading fails, select **Retry loading transfer fee** on Send or **Retry loading phlo terms** on Deploy. See [DEVELOPMENT.md](DEVELOPMENT.md#troubleshooting).
- **`Not accepted by the node: ...`**: the wallet shows the node's reason for some errors and a standard message for others. See [Fees, Deploy Pricing and Node Refusals](#fees-deploy-pricing-and-node-refusals).
- **Memory error during a build**: `export NODE_OPTIONS=--max_old_space_size=4096`.
- **Port already in use**: free port 3000 or run `PORT=3001 npm start`.
- **The password is requested again after a while**: expected. The signing session lasts 15 minutes from unlocking and is not extended by activity, see [Wallet Session and Auto-Lock](#wallet-session-and-auto-lock).

For more detail, see [CONFIGURATION.md](CONFIGURATION.md) and [DEVELOPMENT.md](DEVELOPMENT.md).

## License

This project is licensed under the Apache License 2.0. See [LICENSE](LICENSE).

## Support

- **Documentation**: [CONFIGURATION.md](CONFIGURATION.md), [DEVELOPMENT.md](DEVELOPMENT.md) and [docs.asichain.io](https://docs.asichain.io)
- **Issues**: report bugs on GitHub Issues
- **Community**: ASI Alliance community channels

---

**Remember**: this is a self-custodial wallet with no backend. You control your keys and your data.
