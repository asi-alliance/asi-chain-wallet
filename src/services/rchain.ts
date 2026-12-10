import axios, { AxiosInstance } from "axios";
import { DEFAULT_PHLO_PRICE, isPhloPrice } from "@asichain/asi-wallet-sdk";
import type { SignedResult } from "@asichain/asi-wallet-sdk";
import { signDeploy } from "utils/crypto";

// Global balance cache to prevent excessive API calls
const globalBalanceCache: Map<string, { balance: string; timestamp: number }> =
    new Map();
const BALANCE_CACHE_TTL = 15000; // 15 seconds cache

export interface Deploy {
    term: string;
    phloLimit: number;
    phloPrice: number;
    validAfterBlockNumber: number;
    timestamp: number;
    shardId?: string;
}

export interface SignedDeploy extends Deploy {
    deployer: string;
    sig: string;
    sigAlgorithm: string;
}

export interface IDeploySignature {
    deployer: string;
    signature: string;
    sigAlgorithm: string;
}

export type TDeploySigner = (deployData: Deploy) => Promise<IDeploySignature>;

export interface IPreparedDeploy {
    deployId: string;
    term: string;
    webDeploy: {
        data: Deploy;
        sigAlgorithm: string;
        signature: string;
        deployer: string;
    };
}

interface DeployTerms {
    shardId: string;
    phloPrice: number;
}

export const createPrivateKeySigner =
    (privateKey: string): TDeploySigner =>
    async (deployData: Deploy): Promise<IDeploySignature> => {
        const signedDeploy: SignedDeploy = signDeploy(deployData, privateKey);

        return {
            deployer: signedDeploy.deployer,
            signature: signedDeploy.sig,
            sigAlgorithm: signedDeploy.sigAlgorithm,
        };
    };

export const BRIDGE_LOCK_PHLO_LIMIT: number = 5_000_000_000;
export const BRIDGE_LOCK_PHLO_PRICE: number = 1;
export const BRIDGE_LOCK_MAX_GAS_COST: bigint =
    BigInt(BRIDGE_LOCK_PHLO_LIMIT) * BigInt(BRIDGE_LOCK_PHLO_PRICE);

export class RChainService {
    private validatorClient: AxiosInstance;
    private readOnlyClient: AxiosInstance;
    private adminClient?: AxiosInstance;
    private nodeUrl: string;
    private readOnlyUrl: string;
    private adminUrl?: string;
    private graphqlUrl: string;
    private deployTermsRequest?: Promise<DeployTerms>;

    constructor(
        nodeUrl: string,
        readOnlyUrl?: string,
        adminUrl?: string,
        private readonly configuredShard?: string,
        graphqlUrl?: string,
    ) {
        if (!nodeUrl || !nodeUrl.trim()) {
            if (!graphqlUrl || !graphqlUrl.trim()) {
                throw new Error(
                    "RChainService: either nodeUrl (validator URL) or graphqlUrl must be provided",
                );
            }
            this.nodeUrl = "";
        } else {
            this.nodeUrl = nodeUrl.trim();
        }

        this.readOnlyUrl = (readOnlyUrl && readOnlyUrl.trim()) || this.nodeUrl;
        this.adminUrl = adminUrl;
        this.graphqlUrl =
            (graphqlUrl && graphqlUrl.trim()) ||
            "http://18.142.221.192:8080/v1/graphql";

        // Validator client for state-changing operations (only if nodeUrl is provided)
        this.validatorClient = axios.create({
            baseURL: this.nodeUrl || "http://localhost",
            timeout: 30000,
            headers: {
                "Content-Type": "application/json",
            },
        });

        // Read-only client for queries
        this.readOnlyClient = axios.create({
            baseURL: this.readOnlyUrl,
            timeout: 30000,
            headers: {
                "Content-Type": "application/json",
            },
        });

        // Admin client for propose operations (local networks)
        if (adminUrl) {
            this.adminClient = axios.create({
                baseURL: adminUrl,
                timeout: 30000,
                headers: {
                    "Content-Type": "application/json",
                },
            });
        }
    }

    // Real RNode HTTP API call with intelligent routing
    private async rnodeHttp(apiMethod: string, data?: any): Promise<any> {
        const postMethods = [
            "prepare-deploy",
            "deploy",
            "data-at-name",
            "explore-deploy",
            "propose",
        ];
        const isPost = !!data && postMethods.includes(apiMethod);
        const method = isPost ? "POST" : "GET";
        const url = `/api/${apiMethod}`;

        // Determine which client to use based on operation type
        let client: AxiosInstance;
        let nodeDescription: string;

        if (apiMethod === "propose" && this.adminClient) {
            // Propose operations use admin client (for local networks)
            client = this.adminClient;
            nodeDescription = `Admin Node at ${this.adminUrl}`;
        } else if (
            apiMethod === "explore-deploy" ||
            (this.isReadOnlyOperation(apiMethod) && !isPost)
        ) {
            // explore-deploy ALWAYS goes to read-only node, even though it's a POST
            // Other read operations use read-only client only for GET requests
            client = this.readOnlyClient;
            nodeDescription = `Read-Only Node at ${this.readOnlyUrl}`;
        } else {
            // Write operations use validator client
            client = this.validatorClient;
            nodeDescription = `Validator Node at ${this.nodeUrl}`;
        }

        try {
            // F1R3wallet sends explore-deploy as plain text, not JSON
            const isExploreDeployString =
                apiMethod === "explore-deploy" && typeof data === "string";

            const response = await client.request({
                method,
                url,
                data: isPost ? data : undefined,
                headers: isExploreDeployString
                    ? {
                          "Content-Type": "text/plain",
                      }
                    : undefined,
            });
            return response.data;
        } catch (error: any) {
            if (error.response) {
                throw new Error(
                    `RNode API Error: ${error.response.status} - ${JSON.stringify(error.response.data)}`,
                );
            } else if (error.request) {
                throw new Error(
                    `Network Error: Unable to connect to ${nodeDescription}`,
                );
            } else {
                throw new Error(`Request Error: ${error.message}`);
            }
        }
    }

    // Helper method to determine if an operation is read-only
    private isReadOnlyOperation(apiMethod: string): boolean {
        const readOnlyMethods = [
            "explore-deploy", // For balance checks and exploratory deploys
            "blocks", // Block information
            "status", // Node status
            "deploy", // GET only - to check deploy status
            "light-blocks-by-heights",
            "deploy-service",
            "data-at-name",
        ];

        return readOnlyMethods.includes(apiMethod);
    }

    async getBalance(
        revAddress: string,
        forceRefresh: boolean = false,
    ): Promise<string> {
        const cacheKey = `${revAddress}_${this.readOnlyUrl}`;
        const cached = globalBalanceCache.get(cacheKey);
        const now = Date.now();

        if (
            !forceRefresh &&
            cached &&
            now - cached.timestamp < BALANCE_CACHE_TTL
        ) {
            return cached.balance;
        }

        const checkBalanceRho = `
      new return, rl(\`rho:registry:lookup\`), ASIVaultCh, vaultCh in {
        rl!(\`rho:rchain:asiVault\`, *ASIVaultCh) |
        for (@(_, ASIVault) <- ASIVaultCh) {
          @ASIVault!("findOrCreate", "${revAddress}", *vaultCh) |
          for (@maybeVault <- vaultCh) {
            match maybeVault {
              (true, vault) => @vault!("balance", *return)
              (false, err)  => return!(err)
            }
          }
        }
      }
    `;

        try {
            const result = await this.exploreDeployData(checkBalanceRho);

            if (result && result.length > 0) {
                // F1R3wallet expects the balance to be directly in expr[0].ExprInt.data
                const firstExpr = result[0];

                // Check if it's a direct integer (balance)
                if (firstExpr?.ExprInt?.data !== undefined) {
                    const balance = firstExpr.ExprInt.data.toString();
                    globalBalanceCache.set(cacheKey, {
                        balance,
                        timestamp: now,
                    });
                    return balance;
                }

                // Check if it's an error string
                if (firstExpr?.ExprString?.data !== undefined) {
                    console.error(
                        "Balance check error:",
                        firstExpr.ExprString.data,
                    );
                    // Cache zero balance for error case
                    globalBalanceCache.set(cacheKey, {
                        balance: "0",
                        timestamp: now,
                    });
                    return "0";
                }
            }

            // Cache zero balance for no result case
            globalBalanceCache.set(cacheKey, { balance: "0", timestamp: now });
            return "0";
        } catch (error) {
            console.error("Error getting balance:", error);
            // Don't cache errors to allow retry
            return "0";
        }
    }

    async transfer(
        fromAddress: string,
        toAddress: string,
        amount: string,
        privateKey: string,
    ): Promise<string> {
        const transferRho = `
      new 
        deployerId(\`rho:rchain:deployerId\`),
        stdout(\`rho:io:stdout\`),
        rl(\`rho:registry:lookup\`),
        ASIVaultCh,
        vaultCh,
        toVaultCh,
        asiVaultkeyCh,
        resultCh
      in {
        rl!(\`rho:rchain:asiVault\`, *ASIVaultCh) |
        for (@(_, ASIVault) <- ASIVaultCh) {
          @ASIVault!("findOrCreate", "${fromAddress}", *vaultCh) |
          @ASIVault!("findOrCreate", "${toAddress}", *toVaultCh) |
          @ASIVault!("deployerAuthKey", *deployerId, *asiVaultkeyCh) |
          for (@(true, vault) <- vaultCh; key <- asiVaultkeyCh; @(true, toVault) <- toVaultCh) {
            @vault!("transfer", "${toAddress}", ${amount}, *key, *resultCh) |
            for (@result <- resultCh) {
              match result {
                (true, Nil) => {
                  stdout!(("Transfer successful:", ${amount}, "ASI"))
                }
                (false, reason) => {
                  stdout!(("Transfer failed:", reason))
                }
              }
            }
          } |
          for (@(false, errorMsg) <- vaultCh) {
            stdout!(("Sender vault error:", errorMsg))
          } |
          for (@(false, errorMsg) <- toVaultCh) {
            stdout!(("Destination vault error:", errorMsg))
          }
        }
      }
    `;

        return await this.sendDeploy(
            transferRho,
            createPrivateKeySigner(privateKey),
        );
    }

    // Lock tokens on the ASI bridge for cross-chain transfer.
    // fromAddr is derived on-chain from the signed deploy's deployer.
    buildBridgeLockTerm(
        amountBaseUnits: string,
        recipient: string,
        destChainId: number,
        bridgeUri: string,
    ): string {
        return `
      new deployId(\`rho:system:deployId\`),
          deployerId(\`rho:system:deployerId\`),
          rl(\`rho:registry:lookup\`),
          VaultAddress(\`rho:vault:address\`),
          SystemVaultCh, bridgeCh, fromAddrCh, fromAuthKeyCh, ret in {
        rl!(\`rho:vault:system\`, *SystemVaultCh) |
        rl!(\`${bridgeUri}\`, *bridgeCh) |
        for (@(_, SystemVault) <- SystemVaultCh; bridge <- bridgeCh) {
          VaultAddress!("fromDeployerId", *deployerId, *fromAddrCh) |
          @SystemVault!("deployerAuthKey", *deployerId, *fromAuthKeyCh) |
          for (@fromAddr <- fromAddrCh; fromAuthKey <- fromAuthKeyCh) {
            bridge!("lock", (fromAddr, ${amountBaseUnits}, "${recipient}", ${destChainId}), *fromAuthKey, *ret) |
            for (@result <- ret) { deployId!(result) }
          }
        }
      }
    `;
    }

    private async resolveDeployTerms(): Promise<DeployTerms> {
        if (!this.deployTermsRequest) {
            this.deployTermsRequest = this.validatorClient
                .get<{ shardId?: unknown; minPhloPrice?: unknown }>("/api/status")
                .then(response => response.data, () => undefined)
                .then(status => {
                    const reported = status?.shardId;
                    const shardId = typeof reported === "string" && reported.trim() ? reported : this.configuredShard;
                    if (!shardId?.trim()) throw new Error("Validator status is missing shardId.");
                    if (this.configuredShard !== undefined && shardId !== this.configuredShard) {
                        throw new Error("Validator shard does not match the configured shard.");
                    }
                    const price = status?.minPhloPrice ?? DEFAULT_PHLO_PRICE;
                    if (!isPhloPrice(price) || BigInt(price) > BigInt(Number.MAX_SAFE_INTEGER)) {
                        throw new Error("Validator phlo price cannot be represented by this deploy signer.");
                    }
                    return { shardId, phloPrice: Number(price) };
                }).finally(() => {
                    this.deployTermsRequest = undefined;
                });
        }
        return this.deployTermsRequest;
    }

    async prepareDeploy(
        rholangCode: string,
        sign: TDeploySigner,
        phloLimit: number = 500000,
    ): Promise<IPreparedDeploy> {
        // Get latest block number
        const blocks = await this.rnodeHttp("blocks/1");
        const blockNumber =
            blocks && blocks.length > 0 ? blocks[0].blockNumber : 0;
        const terms = await this.resolveDeployTerms();

        // Create deploy data
        const deployData: Deploy = {
            term: rholangCode,
            phloLimit,
            validAfterBlockNumber: blockNumber,
            timestamp: Date.now(),
            ...terms,
        };

        const signature = await sign(deployData);

        return {
            deployId: signature.signature,
            term: rholangCode,
            // Format for Web API (like f1r3wallet)
            webDeploy: {
                data: deployData,
                sigAlgorithm: signature.sigAlgorithm,
                signature: signature.signature,
                deployer: signature.deployer,
            },
        };
    }

    // Send deploy (like F1R3FLY wallet)
    async sendDeploy(
        rholangCode: string,
        sign: TDeploySigner,
        phloLimit: number = 500000,
    ): Promise<string> {
        const prepared = await this.prepareDeploy(rholangCode, sign, phloLimit);

        await this.submitDeploy(prepared.webDeploy);

        return prepared.deployId;
    }

    async submitDeploy(signedDeploy: SignedResult): Promise<void> {
        try {
            let result;
            try {
                result = await this.rnodeHttp("deploy", signedDeploy);
            } catch (error: any) {
                console.error("Deploy failed to send:", error);

                // Check if it's a network/server error (deploy didn't reach server)
                if (
                    error.code === "ERR_NETWORK" ||
                    error.code === "ECONNREFUSED" ||
                    error.code === "ETIMEDOUT" ||
                    error.code === "ENOTFOUND" ||
                    error.message.includes("Network Error") ||
                    error.message.includes("timeout")
                ) {
                    throw new Error(
                        `Deploy failed: Server is unreachable. The deploy was NOT sent to the network. Please check your connection and try again.`,
                    );
                }

                // For other errors, rethrow with original message
                throw new Error(`Deploy failed: ${error.message}`);
            }

            // The deploy result should contain a signature which is the deploy ID
            // The Web API returns the signature string, sometimes with a prefix
            const acknowledgedDeployId =
                typeof result === "string"
                    ? result
                    : result?.signature || result?.deployId || result;

            // Validate that the node acknowledged the deploy
            if (
                !acknowledgedDeployId ||
                (typeof acknowledgedDeployId === "string" &&
                    acknowledgedDeployId.trim().length === 0)
            ) {
                throw new Error(
                    "Deploy failed: Server did not return a valid deploy ID. The deploy may not have been sent.",
                );
            }
        } catch (error: any) {
            console.error("Deploy failed:", error);
            // Re-throw the error (it's already formatted above)
            throw error;
        }
    }

    // Explore deploy (read-only, like F1R3FLY wallet)
    async exploreDeployData(rholangCode: string): Promise<any> {
        try {
            // F1R3wallet sends the Rholang code directly as a string, not as a deploy object
            const result = await this.rnodeHttp("explore-deploy", rholangCode);

            return result.expr;
        } catch (error: any) {
            console.error("Explore deploy failed:", error);
            if (error.message.includes("Network Error")) {
                console.error(
                    "Make sure your local RChain node is running and accessible at:",
                    this.readOnlyUrl,
                );
            }
            throw new Error(`Explore failed: ${error.message}`);
        }
    }

    // Get latest block number
    async getLatestBlockNumber(): Promise<number> {
        try {
            const blocks = await this.rnodeHttp("blocks/1");
            return blocks && blocks.length > 0 ? blocks[0].blockNumber : 0;
        } catch (error) {
            console.error("Error getting latest block:", error);
            return 0;
        }
    }

    async waitForDeployResult(
        deployId: string,
        maxAttempts: number = 20,
    ): Promise<any> {
        // Check for mixed-content issue: if page is HTTPS and GraphQL is HTTP, skip GraphQL and use fallback
        const isMixedContent =
            typeof window !== "undefined" &&
            window.location.protocol === "https:" &&
            this.graphqlUrl.startsWith("http://");

        if (isMixedContent) {
            console.warn(
                `[GraphQL] Mixed-content detected: page is HTTPS but GraphQL is HTTP. Skipping GraphQL query and using fallback method.`,
            );
            // Skip GraphQL queries and go directly to fallback
            return this.waitForDeployResultFallback(deployId);
        }

        // Auto-convert HTTP to HTTPS if page is on HTTPS to avoid mixed-content errors
        let graphqlEndpoint = this.graphqlUrl;
        if (
            typeof window !== "undefined" &&
            window.location.protocol === "https:" &&
            graphqlEndpoint.startsWith("http://")
        ) {
            graphqlEndpoint = graphqlEndpoint.replace("http://", "https://");
            console.info(
                `[GraphQL] Converted HTTP to HTTPS to avoid mixed-content: ${graphqlEndpoint}`,
            );
        }

        if (maxAttempts > 0) {
            await new Promise((resolve) => setTimeout(resolve, 2000));
        }

        for (let i = 0; i < maxAttempts; i++) {
            try {
                const graphqlQuery = {
                    query: `query GetDeployStatus($deployId: String!) {
  deployments(where: {deploy_id: {_eq: $deployId}}) {
    deploy_id
    deployer
    deployment_type
    timestamp
    errored
    error_message
    block_number
    block_hash
    seq_num
    shard_id
    sig
    sig_algorithm
    created_at
    transfers {
      id
      from_address
      to_address
      amount_asi
      status
      created_at
    }
    block {
      block_number
      block_hash
      timestamp
      proposer
    }
  }
}`,
                    variables: {
                        deployId: deployId,
                    },
                };

                let response;
                try {
                    response = await axios.post(graphqlEndpoint, graphqlQuery, {
                        headers: {
                            "Content-Type": "application/json",
                        },
                        timeout: 10000,
                        validateStatus: (status) => status < 500,
                    });
                } catch (error: any) {
                    console.error(
                        `[GraphQL] Request failed for deploy ${deployId}:`,
                        {
                            message: error.message,
                            code: error.code,
                            response: error.response?.status,
                            responseData: error.response?.data,
                            config: {
                                url: error.config?.url,
                                method: error.config?.method,
                            },
                        },
                    );

                    if (
                        error.message.includes("mixed-content") ||
                        error.message.includes("blocked") ||
                        error.message.includes("SSL") ||
                        error.message.includes("TLS") ||
                        error.message.includes("certificate") ||
                        (error.code === "ERR_NETWORK" &&
                            typeof window !== "undefined" &&
                            window.location.protocol === "https:" &&
                            graphqlEndpoint.startsWith("https://"))
                    ) {
                        console.warn(
                            `[GraphQL] Mixed-content or HTTPS error detected. Using fallback method.`,
                        );
                        return this.waitForDeployResultFallback(deployId);
                    }

                    if (
                        error.code === "ERR_NETWORK" ||
                        error.code === "ECONNREFUSED" ||
                        error.code === "ETIMEDOUT" ||
                        error.code === "ENOTFOUND" ||
                        error.message.includes("ERR_FAILED") ||
                        error.message.includes("timeout") ||
                        error.message.includes("Network Error")
                    ) {
                        console.warn(
                            `[GraphQL] Network error for deploy ${deployId} (server may be down). Using fallback method.`,
                        );
                        return this.waitForDeployResultFallback(deployId);
                    }

                    if (error.message.includes("CORS")) {
                        console.warn(
                            `[GraphQL] CORS error for deploy ${deployId}. Using fallback method.`,
                        );
                        return this.waitForDeployResultFallback(deployId);
                    }

                    console.warn(
                        `[GraphQL] Unexpected error for deploy ${deployId}. Trying fallback method.`,
                    );
                    return this.waitForDeployResultFallback(deployId);
                }

                if (response.data?.errors) {
                    console.error(
                        "[GraphQL] GraphQL errors:",
                        response.data.errors,
                    );
                    const errorMessages = response.data.errors
                        .map((err: any) => err.message || JSON.stringify(err))
                        .join("; ");
                    throw new Error(`GraphQL query error: ${errorMessages}`);
                }

                if (
                    response.data?.data?.deployments &&
                    response.data.data.deployments.length > 0
                ) {
                    const deploy = response.data.data.deployments[0];

                    if (deploy.errored) {
                        return {
                            status: "errored",
                            error:
                                deploy.error_message ||
                                "Deploy execution failed",
                            blockHash: deploy.block?.block_hash,
                            blockNumber: deploy.block_number,
                            deployId: deployId,
                        };
                    }

                    return {
                        status: "completed",
                        message: "Deploy successfully included in block",
                        blockHash: deploy.block?.block_hash,
                        blockNumber: deploy.block_number,
                        deployId: deployId,
                        timestamp: deploy.timestamp,
                        transfers: deploy.transfers,
                    };
                }
            } catch (error: any) {
                console.error(
                    `[GraphQL] Error checking indexer for deploy ${deployId}:`,
                    error.message,
                );
                console.error(`[GraphQL] Full error:`, error);

                // Use fallback method
                return this.waitForDeployResultFallback(deployId);
            }

            await new Promise((resolve) => setTimeout(resolve, 5000));
        }

        console.warn(
            `[GraphQL] Deploy ${deployId} not found after ${maxAttempts} attempts (${maxAttempts * 5} seconds). The deploy may still be processing.`,
        );

        // Try fallback method before giving up
        return this.waitForDeployResultFallback(deployId);
    }

    // Fallback method using read-only node API (doesn't require GraphQL)
    private async waitForDeployResultFallback(deployId: string): Promise<any> {
        try {
            const blocksResult = await this.readOnlyClient.get(
                "/api/blocks/10",
                {
                    timeout: 10000,
                },
            );

            if (blocksResult.data && Array.isArray(blocksResult.data)) {
                for (const block of blocksResult.data) {
                    if (block.deploys && Array.isArray(block.deploys)) {
                        const foundDeploy = block.deploys.find(
                            (deploy: any) =>
                                deploy.sig === deployId ||
                                deploy.signature === deployId ||
                                deploy.deployId === deployId,
                        );

                        if (foundDeploy) {
                            return {
                                status: "completed",
                                message:
                                    "Deploy successfully included in block",
                                blockHash: block.blockHash,
                                deployId: deployId,
                                cost: foundDeploy.cost,
                                timestamp: block.timestamp,
                            };
                        }
                    }
                }
            }

            return {
                status: "pending",
                message:
                    "Deploy submitted successfully. Status check unavailable, but deploy may still be processing.",
                deployId: deployId,
            };
        } catch (fallbackError: any) {
            console.error(
                "[GraphQL] Fallback method also failed:",
                fallbackError,
            );

            return {
                status: "submitted",
                message:
                    "Deploy submitted successfully. Status check services are unavailable, but the deploy was sent to the network. Status will be checked automatically when services are available.",
                deployId: deployId,
            };
        }
    }

    // Check if node is accessible (checks validator node by default)
    async isNodeAccessible(
        nodeType: "validator" | "readOnly" | "admin" = "validator",
    ): Promise<boolean> {
        try {
            let client: AxiosInstance;

            switch (nodeType) {
                case "readOnly":
                    client = this.readOnlyClient;
                    break;
                case "admin":
                    if (!this.adminClient) return false;
                    client = this.adminClient;
                    break;
                default:
                    client = this.validatorClient;
            }

            const response = await client.get("/api/status");
            return !!response.data;
        } catch {
            return false;
        }
    }

    // Propose block (for local networks with validator nodes)
    async propose(): Promise<any> {
        if (!this.adminClient) {
            throw new Error(
                "Admin URL not configured. Propose is only available for local networks.",
            );
        }

        try {
            return await this.rnodeHttp("propose", {});
        } catch (error: any) {
            throw new Error(`Propose failed: ${error.message}`);
        }
    }
}
