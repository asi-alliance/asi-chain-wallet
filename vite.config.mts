import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseDotenv } from "dotenv";
import react from "@vitejs/plugin-react";
import {
    defineConfig,
    loadEnv,
    normalizePath,
    type Plugin,
    type Rolldown,
} from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import wasm from "vite-plugin-wasm";
import {
    formatNetworksEnvIssue,
    getNetworksEnvErrorMessage,
    parseNetworksEnv,
} from "./src/config/networksEnv.ts";

const LOG_PREFIX = "[vite.config]";

const ROOT_DIR = fileURLToPath(new URL(".", import.meta.url));

const SRC_DIR = normalizePath(path.resolve(ROOT_DIR, "src"));

const SRC_MODULE_FILE_PATTERN = /^(?!.*\.d\.ts$).+\.tsx?$/;

const SRC_ROOT_ENTRIES = new Set(
    fs
        .readdirSync(SRC_DIR, { withFileTypes: true })
        .filter(
            (entry) =>
                entry.isDirectory() || SRC_MODULE_FILE_PATTERN.test(entry.name),
        )
        .map((entry) =>
            entry.isDirectory() ? entry.name : path.parse(entry.name).name,
        ),
);

const NODE_PERSIST_STUB_ID = "\0node-persist-stub";

const SERVICE_WORKER_SOURCE = path.resolve(SRC_DIR, "service-worker.js");

const SERVICE_WORKER_FILE_NAME = "service-worker.js";

const SERVICE_WORKER_PUBLIC_FILES = [
    "manifest.json",
    "favicon.ico",
    "walletconnect-error-handler.js",
];

const srcBaseUrlAliases = (): Plugin => ({
    name: "src-base-url-aliases",
    enforce: "pre",
    resolveId(source, importer, options) {
        if (!importer || !normalizePath(importer).startsWith(SRC_DIR)) {
            return null;
        }

        const [rootSegment] = source.split("/");

        if (!SRC_ROOT_ENTRIES.has(rootSegment)) {
            return null;
        }

        return this.resolve(path.posix.join(SRC_DIR, source), importer, {
            ...options,
            skipSelf: true,
        });
    },
});

const nodePersistStub = (): Plugin => ({
    name: "node-persist-stub",
    enforce: "pre",
    resolveId(source) {
        return source === "node-persist" ? NODE_PERSIST_STUB_ID : null;
    },
    load(id) {
        return id === NODE_PERSIST_STUB_ID ? "export default {};" : null;
    },
});

const collectInitialFiles = (bundle: Rolldown.OutputBundle): string[] => {
    const files = new Set<string>();

    const visitChunk = (fileName: string): void => {
        const chunk = bundle[fileName];

        if (chunk?.type !== "chunk" || files.has(fileName)) {
            return;
        }

        files.add(fileName);
        chunk.viteMetadata?.importedCss.forEach((cssFileName) =>
            files.add(cssFileName),
        );
        chunk.imports.forEach(visitChunk);
    };

    Object.values(bundle).forEach((output) => {
        if (output.type === "chunk" && output.isEntry) {
            visitChunk(output.fileName);
        }
    });

    return [...files];
};

const serviceWorker = (): Plugin => ({
    name: "service-worker",
    apply: "build",
    enforce: "post",
    generateBundle(_options, bundle) {
        const precacheUrls = [
            "./",
            ...SERVICE_WORKER_PUBLIC_FILES.map((fileName) => `./${fileName}`),
            ...collectInitialFiles(bundle).map((fileName) => `./${fileName}`),
        ];
        const html = bundle["index.html"];
        if (html?.type !== "asset") throw new Error("Missing built index.html");

        const hash = createHash("sha256").update(html.source);
        for (const fileName of SERVICE_WORKER_PUBLIC_FILES) {
            hash.update(fs.readFileSync(path.join(ROOT_DIR, "public", fileName)));
        }
        const buildId = hash
            .update(Object.keys(bundle).sort().join("\n"))
            .digest("hex")
            .slice(0, 12);

        this.emitFile({
            type: "asset",
            fileName: SERVICE_WORKER_FILE_NAME,
            source: fs
                .readFileSync(SERVICE_WORKER_SOURCE, "utf8")
                .replace("self.__SW_BUILD_ID", JSON.stringify(buildId))
                .replace(
                    "self.__SW_PRECACHE_URLS",
                    JSON.stringify(precacheUrls),
                ),
        });
    },
});

const validateNetworksEnv = (networksEnv: string | undefined): void => {
    const { networks, issues } = parseNetworksEnv(networksEnv);

    issues.forEach((issue) => {
        const text = `${LOG_PREFIX} ${formatNetworksEnvIssue(issue)}`;

        if (issue.level === "error") {
            console.error(text);

            return;
        }

        console.warn(text);
    });

    const networksEnvError = getNetworksEnvErrorMessage(issues);

    if (networksEnvError) {
        throw new Error(
            `${LOG_PREFIX} Invalid NETWORKS env config: ${networksEnvError}`,
        );
    }

    console.log(
        `${LOG_PREFIX} Networks found:`,
        networks.map(({ id }) => id).join(", "),
    );
};

// Some existing .env files store NETWORKS as a JSON string containing escaped JSON.
// Vite's dotenv parser stops at its first escaped quote. Decode that format only.
const readNetworks = (mode: string, value: string | undefined) => {
    if (process.env.NETWORKS !== undefined) return value;

    for (const name of [`.env.${mode}.local`, `.env.${mode}`, ".env.local", ".env"]) {
        const file = path.join(ROOT_DIR, name);
        if (!fs.existsSync(file)) continue;
        const raw = parseDotenv(fs.readFileSync(file)).NETWORKS;
        if (raw === undefined) continue;
        return /^\s*\{\s*\\"/.test(raw) ? JSON.parse(`"${raw}"`) as string : value;
    }
    return value;
};

export default defineConfig(({ mode, isPreview }) => {
    const env = loadEnv(mode, ROOT_DIR, "");
    const networks = readNetworks(mode, env.NETWORKS);
    if (!isPreview) {
        validateNetworksEnv(networks);
    }

    return {
        base: "./",
        envPrefix: "REACT_APP_",
        define: {
            "import.meta.env.NETWORKS": JSON.stringify(networks ?? ""),
        },
        plugins: [
            srcBaseUrlAliases(),
            nodePersistStub(),
            react(),
            wasm(),
            nodePolyfills({
                include: ["buffer", "process", "crypto", "stream", "assert"],
                globals: { Buffer: true, process: true, global: true },
            }),
            serviceWorker(),
        ],
        resolve: {
            preserveSymlinks: true,
        },
        optimizeDeps: {
            exclude: ["@emurgo/cardano-serialization-lib-browser"],
            rolldownOptions: {
                plugins: [nodePersistStub()],
            },
        },
        server: {
            port: Number(env.PORT || 3000),
        },
        build: {
            outDir: "build",
            target: ["es2022", "safari16"],
            chunkSizeWarningLimit: 1000,
            rolldownOptions: {
                output: {
                    codeSplitting: {
                        groups: [
                            {
                                name: "monaco",
                                test: /monaco-editor[/\\]esm[/\\]vs[/\\](base|editor|platform)[/\\]/,
                            },
                            { name: "ethers", test: /node_modules[/\\](ethers|@ethersproject)[/\\]/ },
                        ],
                    },
                },
            },
        },
    };
});
