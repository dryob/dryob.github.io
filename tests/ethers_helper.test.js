const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { runInNewContext } = require("node:vm");

const source = readFileSync(join(__dirname, "../js/ethers_helper.js"), "utf8");

function fixture({
    balance = 5, allowance = 5, principal = 3, rewards = 2,
    rejectApproval = false, receipts = {}
} = {}) {
    const calls = [];
    const log = { innerHTML: "" };
    const alerts = [];
    const signer = { getAddress: async () => "signer" };
    const app = {
        YOUR_ADDRESS: "viewer",
        provider: {
            getSigner: () => signer,
            async waitForTransaction(hash) {
                calls.push(["wait", hash]);
                if (receipts[hash] instanceof Error) throw receipts[hash];
                return hash in receipts ? receipts[hash] : { status: 1 };
            }
        }
    };

    const read = (name, value) => async (...args) => {
        calls.push([name, ...args]);
        return value;
    };
    const send = name => async (...args) => {
        // Copy transaction options out of the helper's VM realm for strict comparison.
        if (args.at(-1)?.gasLimit) args[args.length - 1] = { ...args.at(-1) };
        calls.push([name, ...args]);
        if (name === "approve" && rejectApproval) throw new Error("Rejected");
        return { hash: name };
    };
    const token = {
        balanceOf: read("balance", balance),
        allowance: read("allowance", allowance),
        approve: send("approve")
    };
    const pool = {
        balanceOf: read("principal", principal),
        earned: read("earned", rewards),
        stake: send("stake"),
        withdraw: send("withdraw"),
        exit: send("exit"),
        getReward: send("getReward")
    };
    const loader = {
        visible: false,
        show() { this.visible = true; },
        hide() { this.visible = false; }
    };
    const actions = runInNewContext(source + `
        ({
            stake: () => rewardsContract_stake("token", "pool", app),
            reset: () => rewardsContract_resetApprove("token", "pool", app),
            unstake: () => rewardsContract_unstake("pool", app),
            exit: () => rewardsContract_exit("pool", app),
            claim: () => rewardsContract_claim("pool", app)
        })
    `, {
        app,
        ethers: {
            constants: { MaxUint256: "max" },
            Contract: function(address, abi, connectedSigner) {
                assert.equal(connectedSigner, signer);
                return { token, pool }[address];
            }
        },
        ERC20_ABI: [], YFFI_REWARD_CONTRACT_ABI: [], Y_STAKING_POOL_ABI: [],
        document: { getElementById: () => log },
        alert: message => alerts.push(message),
        $: () => ({ eq: () => loader })
    });
    return { actions, app, calls, alerts, loader, log };
}

const gas = { gasLimit: 250000 };

test("stake checks the signer and waits for approval before staking the exact balance", async () => {
    const balance = { toString: () => "1000000000000000001" };
    let approve;
    const pending = new Promise(resolve => { approve = resolve; });
    const f = fixture({ balance, allowance: "1000000000000000000", receipts: { approve: pending } });
    const result = f.actions.stake();
    await new Promise(setImmediate);
    assert.deepEqual(f.calls, [
        ["balance", "signer"], ["allowance", "signer", "pool"],
        ["approve", "pool", "max"], ["wait", "approve"]
    ]);
    assert.equal(f.loader.visible, true);
    assert.equal(f.log.innerHTML, "");
    approve({ status: 1 });
    assert.equal(await result, true);
    assert.deepEqual(f.calls.slice(-2), [["stake", balance, gas], ["wait", "stake"]]);
    assert.equal(f.app.YOUR_ADDRESS, "viewer");
    assert.equal(f.loader.visible, false);
});

test("sufficient allowance skips approval and zero balance skips staking", async () => {
    const f = fixture();
    assert.equal(await f.actions.stake(), true);
    assert.deepEqual(f.calls, [
        ["balance", "signer"], ["allowance", "signer", "pool"],
        ["stake", 5, gas], ["wait", "stake"]
    ]);
    const empty = fixture({ balance: 0 });
    assert.equal(await empty.actions.stake(), false);
    assert.deepEqual(empty.calls, [["balance", "signer"]]);
});

test("unstake uses only the signer's principal, including when rewards are zero", async () => {
    const f = fixture({ rewards: 0 });
    const result = await f.actions.unstake();
    assert.deepEqual(f.calls, [["principal", "signer"], ["withdraw", 3, gas], ["wait", "withdraw"]]);
    assert.equal(result, true);

    const empty = fixture({ principal: 0 });
    assert.equal(await empty.actions.unstake(), false);
    assert.deepEqual(empty.calls, [["principal", "signer"]]);
});

test("exit checks signer principal and claim checks signer rewards", async () => {
    const f = fixture();
    await f.actions.exit();
    await f.actions.claim();
    assert.deepEqual(f.calls, [
        ["principal", "signer"], ["exit", gas], ["wait", "exit"],
        ["earned", "signer"], ["getReward", gas], ["wait", "getReward"]
    ]);
    const empty = fixture({ principal: 0, rewards: 0 });
    assert.equal(await empty.actions.exit(), false);
    assert.equal(await empty.actions.claim(), false);
    assert.deepEqual(empty.calls, [["principal", "signer"], ["earned", "signer"]]);
});

for (const [reason, options] of Object.entries({
    rejected: { rejectApproval: true },
    reverted: { receipts: { approve: { status: 0 } } },
    missing: { receipts: { approve: null } },
    unconfirmed: { receipts: { approve: {} } },
    error: { receipts: { approve: new Error("Wait failed") } }
})) {
    test(`stake stops on approval failure (${reason})`, async () => {
        const f = fixture({ allowance: 0, ...options });
        const result = await f.actions.stake();
        await new Promise(setImmediate);
        assert.equal(f.calls.some(([name]) => name === "approve"), true);
        assert.equal(f.calls.some(([name]) => name === "stake"), false);
        assert.equal(result, false);
        assert.equal(f.alerts.length, 1);
        assert.doesNotMatch(f.log.innerHTML, /success/i);
        assert.equal(f.loader.visible, false);
    });
}

for (const [action, hash] of Object.entries({
    reset: "approve", stake: "stake", unstake: "withdraw", exit: "exit", claim: "getReward"
})) {
    test(`${action} reports success only after a status 1 receipt`, async () => {
        let confirm;
        const pending = new Promise(resolve => { confirm = resolve; });
        const f = fixture({ receipts: { [hash]: pending } });
        let settled = false;
        const result = f.actions[action]().then(success => {
            settled = true;
            return success;
        });
        await new Promise(setImmediate);
        if (action === "reset") assert.deepEqual(f.calls[0], ["approve", "pool", 0]);
        assert.deepEqual(f.calls.at(-1), ["wait", hash]);
        assert.equal(settled, false);
        assert.equal(f.log.innerHTML, "");
        assert.equal(f.loader.visible, true);
        confirm({ status: 1 });
        assert.equal(await result, true);
        assert.match(f.log.innerHTML, /success/i);
        assert.equal(f.loader.visible, false);

        for (const receipt of [{ status: 0 }, { status: "1" }, {}, null, new Error("Wait failed")]) {
            const failed = fixture({ allowance: 0, receipts: { [hash]: receipt } });
            assert.equal(await failed.actions[action](), false);
            assert.deepEqual(failed.calls.at(-1), ["wait", hash]);
            assert.doesNotMatch(failed.log.innerHTML, /success/i);
            assert.equal(failed.loader.visible, false);
        }
    });
}
