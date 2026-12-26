const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { runInNewContext } = require("node:vm");

const comparison = readFileSync(join(__dirname, "../diditbeateth/js/main.js"), "utf8");
const pool = readFileSync(join(__dirname, "../js/grap_comp.js"), "utf8");

function comparisonPage() {
  let html;
  const $ = () => {}; // Ignore document ready.
  const render = runInNewContext(comparison + `
    userSelectedCurrency = "usd";
    userSelectedTimespan = "7d";
    tableContainer = table;
    (async (assets, historical) => {
      coins = assets;
      prices.historical = historical;
      await fetchCurrentPrices();
      renderTable();
    })
  `, { $, table: { html(value) { html = value; } }, console: { log() {} } });

  return async (historical, quotes) => {
    $.get = async () => quotes;
    const assets = Object.keys(historical).map(symbol => ({
      symbol, id: symbol === "ETH" ? "ethereum" : symbol.toLowerCase()
    }));
    await render(assets, historical);
    return html;
  };
}

const otherQuotes = { btc: { usd: 10 }, alt: { usd: 40 } };
const allQuotes = { ...otherQuotes, ethereum: { usd: 20 } };

test("ETH defines the comparison even when BTC is first", async () => {
  const html = await comparisonPage()({ BTC: 10, ETH: 10, ALT: 10 }, allQuotes);
  assert.match(html, /color-loser">BTC/);
  assert.match(html, /color-winner">ALT/);
  assert.match(html, /color-eth">ETH/);
  assert.doesNotMatch(html, /unavailable/i);
});

test("missing ETH history clears the previous comparison and keeps other returns neutral", async () => {
  const render = comparisonPage();
  await render({ ETH: 10, BTC: 10, ALT: 10 }, allQuotes);
  const html = await render({ ETH: null, BTC: 10, ALT: 10 }, allQuotes);
  assert.match(html, /ETH.*unavailable/i);
  assert.match(html, /color-white">ALT/);
  assert.match(html, /4\.0x/);
  assert.doesNotMatch(html, /color-(winner|loser)/);
});

test("missing or invalid current ETH quote cannot become a benchmark", async () => {
  const render = comparisonPage();
  for (const ethereum of [undefined, {}, { usd: null }, { usd: NaN }, { usd: Infinity }, { usd: 0 }]) {
    const html = await render({ ETH: 10, BTC: 10 }, { ...otherQuotes, ethereum });
    assert.match(html, /ETH.*unavailable/i);
    assert.match(html, /color-white">BTC/);
    assert.doesNotMatch(html, /NaN|Infinity|color-(winner|loser|eth)/);
  }
});

test("empty comparison data shows unavailable", async () => {
  const html = await comparisonPage()({ ETH: null, BTC: null }, allQuotes);
  assert.match(html, /ETH.*unavailable/i);
});

test("failed current-price request clears stale results and hides the spinner", async () => {
  let ready, submit, loading;
  let html = "old comparison";
  const $ = target => {
    if (typeof target === "function") {
      ready = target;
      return;
    }
    return {
      click(handler) { if (target === "#submitBtn") submit = handler; },
      change() {}, prop() {}, trigger() {},
      fadeIn() { loading = true; },
      fadeOut() { loading = false; }
    };
  };
  $.get = async () => { throw new Error("offline"); };
  runInNewContext(comparison + "\ntableContainer = table;", {
    $, table: { html(value) { html = value; } }, console: { log() {} }
  });
  await ready();
  await submit({ preventDefault() {} });
  assert.match(html, /ETH.*unavailable/i);
  assert.doesNotMatch(html, /old comparison/);
  assert.equal(loading, false);
});

async function poolPage(lookUpPrices) {
  const app = { YOUR_ADDRESS: "fixture", provider: {} };
  const stakingPool = { balanceOf: () => 2e18, earned: () => 3e18 };
  const token = { totalSupply: () => 100e18, balanceOf: who => who === app.YOUR_ADDRESS ? 5e18 : 10e18 };
  const lines = [];
  const updates = new Map();
  const links = new Map();
  const calls = [];
  let loading = true;
  const main = runInNewContext(pool + "\nmain", {
    $: selector => ({ text: value => updates.set(selector, value) }),
    print_warning() {},
    init_ethers: async () => app,
    COMP_TOKEN_ADDR: "comp", WETH_TOKEN_ADDR: "weth", CURVE_Y_POOL_ADDR: "curve",
    Y_STAKING_POOL_ABI: "pool", ERC20_ABI: "token", CURVE_Y_POOL_ABI: "curve",
    BALANCER_POOL_ABI: "balancer", YAM_TOKEN_ABI: "yam",
    ethers: {
      Contract: function (address, abi) {
        return abi === "pool" ? stakingPool : token;
      }
    },
    get_synth_weekly_rewards: async () => 70,
    getPeriodFinishForReward: async () => 0,
    forHumans: () => "fixture",
    toFixed: (n, digits) => n.toFixed(digits),
    toDollar: n => "$" + n.toFixed(2),
    _print: line => lines.push(line),
    _print_link: (label, action) => links.set(label, action),
    hideLoading: () => { loading = false; },
    lookUpPrices: () => lookUpPrices(links, loading),
    rewardsContract_unstake: () => calls.push("unstake"),
    rewardsContract_claim: () => calls.push("claim"),
    rewardsContract_exit: () => calls.push("exit"),
    rewardsContract_stake: () => calls.push("stake")
  });
  await main();
  const output = lines.join("\n").replace(/<span id="([^"]+)">([^<]*)<\/span>/g,
    (_, id, initial) => updates.get("#" + id) ?? initial);
  assert.equal(loading, false);
  assert.equal(calls.length, 0);
  return { output, links, calls };
}

test("failed quotes leave the on-chain amounts and working withdrawal links", async () => {
  const { output, links, calls } = await poolPage(async () => { throw new Error("offline"); });
  assert.match(output, /Claimable Rewards.*3\.0000 GRAP/);
  assert.match(output, /APY.*unavailable/i);
  assert.doesNotMatch(output, /NaN|Infinity|\$/);
  await links.get("Unstake 2 COMP")();
  await links.get("Claim 3 GRAP")();
  await links.get("Exit")();
  assert.equal(calls.join(","), "unstake,claim,exit");
});

test("links are ready before the quote request and valid quotes populate USD values", async () => {
  let ready;
  const { output } = await poolPage(async (links, loading) => {
    ready = !loading && links.has("Unstake 2 COMP") && links.has("Claim 3 GRAP") && links.has("Exit");
    return { "compound-governance-token": { usd: 100 }, "grap-finance": { usd: 2 } };
  });
  assert.equal(ready, true);
  assert.match(output, /Claimable Rewards.*\$6\.00/);
  assert.match(output, /Weekly ROI in USD.*14\.0000%/);
  assert.doesNotMatch(output, /unavailable|NaN|Infinity/i);
});

test("partial and malformed quotes never produce fictitious USD returns", async () => {
  for (const quotes of [null, {}, { "compound-governance-token": { usd: 100 } },
    { "compound-governance-token": { usd: 0 }, "grap-finance": { usd: Infinity } }]) {
    const { output, links } = await poolPage(async () => quotes);
    assert.match(output, /Claimable Rewards.*unavailable/i);
    assert.match(output, /Weekly ROI in USD.*unavailable/i);
    assert.doesNotMatch(output, /NaN|Infinity|\$0\.00/);
    assert.equal(links.has("Unstake 2 COMP"), true);
    assert.equal(links.has("Claim 3 GRAP"), true);
  }
});

test("a GRAP quote alone is enough to value rewards but not ROI", async () => {
  const { output } = await poolPage(async () => ({ "grap-finance": { usd: 2 } }));
  assert.match(output, /Claimable Rewards.*\$6\.00/);
  assert.match(output, /Weekly ROI in USD.*unavailable/i);
});
