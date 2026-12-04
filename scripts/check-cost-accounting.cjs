const assert = require("node:assert/strict");
require("ts-node").register({
    transpileOnly: true,
    compilerOptions: { module: "commonjs", moduleResolution: "node" },
});
const { RChainService, createPrivateKeySigner, BRIDGE_LOCK_MAX_GAS_COST } = require("../src/services/rchain.ts");
const { DEFAULT_PHLO_LIMIT } = require("@asichain/asi-wallet-sdk");

async function main() {
    const service = new RChainService("http://127.0.0.1:40403");
    const requests = [];
    service.rnodeHttp = async (path, data) => {
        requests.push({ path, data });
        if (path === "blocks/1") return [{ blockInfo: { blockNumber: 42 } }];
        if (path === "deploy") return prepared.deployId;
        throw new Error(`Unexpected request: ${path}`);
    };
    const sign = createPrivateKeySigner("42".repeat(32));
    const prepared = await service.prepareDeploy("Nil", sign);
    assert.match(prepared.deployId, /^30[0-9a-f]+$/);
    assert.equal(prepared.deployId, prepared.webDeploy.signature);
    assert.equal(prepared.webDeploy.data.validAfterBlockNumber, 42);
    assert.equal(prepared.webDeploy.data.phloLimit, DEFAULT_PHLO_LIMIT);
    assert.ok(Buffer.from(prepared.webDeploy.deployDataProtoBase64, "base64").length > 0);
    await service.submitDeploy(prepared.webDeploy);
    assert.deepEqual(requests[1], {
        path: "deploy",
        data: {
            data: prepared.webDeploy.data,
            deployer: prepared.webDeploy.deployer,
            signature: prepared.webDeploy.signature,
            sigAlgorithm: prepared.webDeploy.sigAlgorithm,
        },
    });
    assert.equal(BRIDGE_LOCK_MAX_GAS_COST, BigInt(DEFAULT_PHLO_LIMIT));
    const requestCount = requests.length;
    await assert.rejects(service.submitDeploy({ ...prepared.webDeploy, deployId: "00" }), /identity/);
    assert.equal(requests.length, requestCount);
    service.exploreDeployData = async (term) => {
        assert.match(term, /rho:rev:wallet/);
        assert.doesNotMatch(term, /findOrCreate/);
        return [{ ExprInt: { data: "9007199254740993" } }];
    };
    assert.equal(await service.getBalance("fixture", true), "9007199254740993");
    console.log("Cost-accounting adapter checks passed.");
}

main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
});
