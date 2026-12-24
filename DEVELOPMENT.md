# Development Guide

← [Back to README](README.md)

This guide covers setup, the SDK dependency, the available scripts, Docker, CI/CD and troubleshooting.

Use `dev` for current development. For the published testnet container's registry and runtime settings, see [Branches and Testnet Image](README.md#branches-and-testnet-image).

For configuration details, see the [Configuration Guide](CONFIGURATION.md).

## Table of Contents

1. [Prerequisites](#prerequisites)
2. [Installation](#installation)
3. [Working With The SDK](#working-with-the-sdk)
4. [Available Scripts](#available-scripts)
5. [Build Configuration](#build-configuration)
6. [Docker](#docker)
7. [Testing](#testing)
8. [CI/CD Pipeline](#cicd-pipeline)
9. [Building For Production](#building-for-production)
10. [Troubleshooting](#troubleshooting)

## Prerequisites

- **Node.js** 22.12 or later. The gate and build run on Node.js 22. The unit test workflow runs on Node.js 24.
- **npm** 10 or later
- **Git**
- **Docker** (optional) for running the published image or building a local image

## Installation

### 1. Clone The Repository

```bash
git clone --branch dev https://github.com/asi-alliance/asi-chain-wallet.git
cd asi-chain-wallet
```

### 2. Install Dependencies

```bash
npm ci
```

The lockfile includes the published ASI Wallet SDK.

### 3. Configure The Environment

```bash
cp .env.example .env
```

Set `NETWORKS` to include at least one complete network. Follow the [validation rules](CONFIGURATION.md#validation-rules). Bridge settings are optional.

See [CONFIGURATION.md](CONFIGURATION.md) for every variable and for what each one does.

### 4. Start The Development Server

```bash
npm start
```

The wallet is served at `http://localhost:3000` with hot reload. Use `PORT=3001 npm start` to change the port. The startup log includes `[vite.config]` lines reporting the parsed `NETWORKS`, and `[NETWORKS env]` warnings for any entry that was skipped or degraded. An invalid `NETWORKS`, including duplicate networks, stops the dev server before it starts.

## Working With The SDK

- `package.json` requests `@asichain/asi-wallet-sdk` version `^2.4.0`. The lockfile pins 2.4.0.
- To try unreleased SDK changes, build the SDK in a local checkout of [asi-chain-wallet-sdk](https://github.com/asi-alliance/asi-chain-wallet-sdk) (`npm run build`) and point the wallet at it temporarily, for example with `npm link`. Restart the dev server after every SDK rebuild, and do not commit a `package.json` that references a local path.
- The SDK statically imports `node-persist` for its Node storage backend. In the browser it uses IndexedDB, so [vite.config.mts](vite.config.mts) stubs `node-persist`. Keep that alias when touching the Vite configuration.
- The SDK is the source of truth for wallet behaviour: session policy, auto-lock, key storage, reservations, history and deploy pricing. Before adding an application-side workaround, check whether the SDK already exposes the capability.
- Deploy pricing goes through the SDK. `SdkWalletService.getPhloTerms` reads the bounds from the SDK network session and the reserve from `Client.getTransferGasReserve`. If the SDK returns price 1 from its cache or as a fallback, the service may recheck the validator status through the SDK and refresh the session. Phlo limit and price checks wrap the SDK `validatePhloSettings` in [src/utils/deployFees.ts](src/utils/deployFees.ts), so the form shows the same messages the SDK uses when it signs.
- Read the transfer reserve through `getPhloTerms` so that the SDK loads the validator bounds first. On Rust, the synchronous `Client.getTransferGasReserve` can otherwise compute the reserve using the fallback price of 1 (`DEFAULT_PHLO_PRICE`). On Scala, the SDK returns its fixed `GasFee.MAX` reserve.
- The wallet relies on SDK defaults where it does not configure them, notably the signing session auto-lock (see [The password is requested again after a while](#the-password-is-requested-again-after-a-while)). When upgrading the SDK, update `package.json` and `package-lock.json` and check those defaults against the session notes in the README and in this guide.

### Requests and deploy monitoring

- Scope [cached reads](src/store/WalletsStore/api.ts) to the account and network revision that started them. Pre-submit balance checks bypass the [UI queue](src/store/WalletsStore/balanceReads.ts).
- Reuse the [refresh intervals](CONFIGURATION.md#polling-and-refresh-intervals) and SDK retry deadlines.
- Register each [deploy watch](src/store/WalletsStore/thunks.ts) before subscribing because the SDK can report a result synchronously.
- Check the [transfer journal](src/bridge/activity.ts) before resuming an [ASI lock watch](src/bridge/asiMonitor.ts). Source confirmation and destination delivery are separate.

## Available Scripts

Working scripts:

| Script | Command | Notes |
| --- | --- | --- |
| `npm start` | `vite` | Dev server with hot reload |
| `npm run build` | `npm run lint && npm run type-check && vite build` | Production build into `build/` |
| `npm run lint` | `eslint src --ext .ts,.tsx` | Currently reports warnings only |
| `npm run type-check` | `tsc --noEmit && tsc --noEmit -p tsconfig.node.json` | Checks the wallet and the Vite config |
| `npm run knip` | `knip` | Checks unused files, exports and dependencies using [knip.json](knip.json) |
| `npm run gate` | `npm run type-check && npm run lint && npm run knip` | Runs static checks in order. Run tests and the build separately. |
| `npm test -- --watchAll=false --runInBand` | `jest --watchAll=false --runInBand` | Runs all unit tests once without watch mode |
| `npm run serve` | `vite preview` | Serves an existing build |
| `npm run analyze` | `vite build --sourcemap` and `source-map-explorer` | Builds with source maps and analyzes `build/assets/` |
| `npm run deploy:gh` | `gh-pages -d build` | Publishes `build/` to GitHub Pages |

Scripts that do not work in the current tree:

| Script | Why |
| --- | --- |
| `npm run wdio`, `npm run TA`, `npm run TA-lambda` | Point at `wdio.conf.js`, `index.js` and `wdio.lambdatest.conf.js` in the repository root; none of them exist |
| `npm run test:lt:web`, `test:lt:web:homePage`, `test:lt:android`, `test:lt:ios` | The referenced configs are either missing (`wdio.android.conf.js`, `wdio.ios.conf.js`) or live in `tests-automation/` and must be run from there. The `homePageTests` suite is not defined in any config |

## Build Configuration

[vite.config.mts](vite.config.mts) validates the existing `NETWORKS` configuration, resolves imports relative to `src` and provides browser polyfills. The production build checks TypeScript before emitting assets and a service worker into `build/`.

### Build-Time Modules In `src/config`

The network parser runs in both Node and the browser. Keep its runtime imports relative and independent of browser APIs.

## Docker

### Running The Published Image

```bash
docker-compose up -d           # pulls public.ecr.aws/f6y9h6x4/asi-chain/wallet:latest
docker-compose logs -f asi-chain-wallet
docker-compose down
```

The `asi-chain-wallet` service maps `http://localhost:3000` to port 80 in the published image. The [Compose file](docker-compose.yml) has no local build step or environment overrides.

### Building An Image From This Repository

```bash
docker build -t asi-chain-wallet .
docker run -d -p 3000:80 asi-chain-wallet    # wallet at http://localhost:3000
```

The [Dockerfile](Dockerfile) runs `npm ci` and `npm run build` on Node.js 22, then serves `build/` with nginx on port 80. If the build context lacks `.env`, the Dockerfile copies `.env.example`, which leaves `NETWORKS` empty. Set a [valid network configuration](CONFIGURATION.md#validation-rules) in `.env` before building. Changing `NETWORKS` at container startup leaves the compiled bundle unchanged.

`start-wallet.sh` is outdated. It builds and looks for an `asi-wallet-v2` image and container, while `docker-compose.yml` now runs the published image under a different name.

## Testing

### Unit Tests

After [installation](#installation), run `npm test -- --watchAll=false --runInBand`. The tests use mocked services and require no wallet credentials or live nodes.

Place new tests in `src/**/*.test.ts` or `src/**/*.test.tsx`.

### E2E Tests

WebdriverIO against LambdaTest, under `tests-automation/`:

- `wdio.web.conf.js` - Chrome, Firefox and Edge on Windows 11, Safari, Chrome and Firefox on macOS Sonoma
- `wdio.mobile.conf.js` - mobile capabilities
- `pages/` - page objects: `AccountsPage`, `BasePage`, `DashboardPage`, `DeployPage`, `HistoryPage`, `NavbarPage`, `NetworkPage`, `ReceivePage`, `TransactionsPage`

Both configs resolve specs from `./TestSuites/**/*.test.js`, and that directory is not in the repository, so a run currently finds no specs.

Adding specs under that pattern is not enough, because the root `.gitignore` excludes `*.test.*` and `*-test.*`: the files would work locally and stay untracked. Pick one of these before writing them:

- add an exception to `.gitignore`, for example `!tests-automation/**/*.test.js` after the existing rules;
- or rename the spec pattern, for example `tests-automation/TestSuites/**/*.e2e.js`, and update `specs` in `wdio.web.conf.js` and `wdio.mobile.conf.js` accordingly.

Credentials are loaded from the **repository root** `.env`. `tests-automation/.env.example` lists the same variables plus a few more (`PROJECT_NAME`, `LT_API_URL`, `PRIVATE_KEY`), but neither config reads a `.env` inside `tests-automation/`:

```ini
LT_USER_NAME=your_username
LT_ACCESS_KEY=your_access_key
URL_TO_TEST=http://localhost:3000
```

Run them from the `tests-automation/` directory:

```bash
cd tests-automation
npx wdio run wdio.web.conf.js
npx wdio run wdio.mobile.conf.js
```

The page objects address elements through the `id` attributes set in the application (`#create-account-button`, `#send-transaction-button`, `#deploy-contract-button`, `#sidebar-menu-button` and so on). Keep those ids when reworking a screen, and expect some of them to have drifted already: `#history-refresh-button`, for example, no longer exists in the application.

## CI/CD Pipeline

Workflows live in `.github/workflows/`.

### Static checks and production build

[gate.yml](.github/workflows/gate.yml) runs on pushes and pull requests targeting `dev` or `main`. It installs dependencies from the committed lockfile with `npm ci` on Node.js 22, runs `npm run gate`, then builds with `CI=false` and a placeholder Rust network with 18 decimals.

### Pull Request Tests

[tests.yml](.github/workflows/tests.yml) installs dependencies from the committed lockfile with `npm ci` and runs Jest on Node.js 24 for pull requests targeting `dev`.

### Development Deployment

**File**: `deploy-wallet-frontend-dev.yml`, **trigger**: push to `dev`.

Checks out the repository, assumes an AWS role through OIDC in `us-east-1` and starts the CodeBuild project `asi-chain-wallet-frontend`.

### Production Deployment

**File**: `deploy-wallet-frontend-prod.yml`, **trigger**: manual (`workflow_dispatch`).

Same steps against the CodeBuild project `asi-chain-wallet-prod-frontend`. The push trigger is commented out, so production deployments are always started by hand.

### Code Quality

**File**: `sonar.yml`, **trigger**: push to `main` or `dev` and pull requests. Runs the SonarQube scan with `SONAR_TOKEN` and `SONAR_HOST_URL`; settings are in `sonar-project.properties`.

### AWS CodeBuild

CodeBuild runs the build and publishes to S3 and CloudFront. Configure the build environment with the same NETWORKS and REACT_APP_* variables used locally.

## Building For Production

```bash
npm run build     # output in build/
npm run serve     # check the build locally
```

The build is code split, minified and tree shaken, generates the PWA service worker, and emits `build/` ready for any static host. Remember that the environment is baked in: a build carries the `.env` it was built with.

## Troubleshooting

### `Cannot find module '@asichain/asi-wallet-sdk'` or stale SDK behaviour

The dependencies are not installed or the install failed. Run `npm ci` again and restart the dev server. When the wallet is temporarily linked to a local SDK checkout (see [Working With The SDK](#working-with-the-sdk)), check that its `dist/` is built and up to date; a running dev server sometimes keeps the old SDK bundle cached, and restarting it is the reliable fix.

Keep the tracked lockfile. The clean install replaces the existing dependency tree. If npm reports a mismatch, check whether a dependency change omitted its lockfile update.

### Wallet storage upgrade waits for another tab

Close other ASI Wallet tabs using the same origin. The waiting tab continues automatically once IndexedDB can upgrade `asi_wallet_db` to version 4. The upgrade drops the old `sessions` store. Avoid clearing site data because it also removes local wallets.

### `npm start` or `npm run build` fails with `Invalid NETWORKS env config`

`vite.config.mts` validates `NETWORKS` before compilation and throws if the variable is missing, is invalid JSON, contains no fully configured network, or contains duplicates. A fully configured network needs valid `ValidatorURL`, `ReadOnlyURL` and `IndexerURL` values. An invalid `nativeTokenDecimals` excludes the entry even when all three URLs are valid. Duplicates share the same endpoints, `nodeApiProfile` and `nativeTokenDecimals` or the same name (ignoring case). The error lines prefixed with `[vite.config]` name the problem and the conflicting network ids. See [CONFIGURATION.md](CONFIGURATION.md#validation-rules).

### The app shows a configuration message instead of the UI

The bundle was built without the build-time check, and `NETWORKS` fails the same validation at startup. The message states the reason. Startup warnings prefixed with `[NETWORKS env]` list the entries that were skipped or degraded.

### The password is requested again after a while

Expected. The SDK signing session auto-locks 15 minutes after the wallet is unlocked, and it is not extended by activity. The wallet does not pass `security.autoLockMs` to `Client.create` in [src/sdk/SdkClientProvider.tsx](src/sdk/SdkClientProvider.tsx), so the SDK default `DEFAULT_AUTO_LOCK_MS` (900000 ms) applies. To change it, pass `security.autoLockMs` there; treat it as a security decision, not a convenience setting.

### Logged out after a page reload

Expected. The authenticated state is held in Redux memory and the SDK reopens with every wallet closed, so the wallet must be opened with its password again.

### Balance or history does not update

Open the relevant page in a visible tab. Dashboard refreshes the selected balance and History loads its own records. Check the read-only endpoint and the history indexer. If the header reports rate limiting, allow the SDK retry window to expire. See [Polling And Refresh Intervals](CONFIGURATION.md#polling-and-refresh-intervals).

### Send, Max or Deploy is unavailable while loading fees

Send, Max and signed deploys require the validator phlo terms. **Explore** in Deploy Pro can still run while they load. If loading fails, select **Retry loading transfer fee** on Send or **Retry loading phlo terms** on Deploy. If it fails again, check that the validator endpoint answers `/api/status` and that `nodeApiProfile` matches the node.

### A deploy is refused with `Phlo price must not be less than the node minimum` or `Phlo limit ... must not be greater than the node maximum`

The SDK checks the phlo price and limit against the validator terms before it signs. Raise the price in Deploy Pro mode or lower the limit. If the validator minimum changed after the terms were loaded, reload the page or switch the network.

### A transaction is refused with `Not accepted by the node: ...`

The node refused the deploy at admission. The wallet may show the node's reason or a standard message for that error. Follow the on-screen guidance before retrying.

### Docker container will not start

```bash
docker-compose logs asi-chain-wallet
```

A common cause is port 3000 already being in use.

### PWA not installing

Serve over HTTPS, verify that the service worker is registered in DevTools (it is registered only in production builds), check that `manifest.json` is reachable and clear the cache.

---

For configuration details, see the [Configuration Guide](CONFIGURATION.md).

For general information, see the [README](README.md).
