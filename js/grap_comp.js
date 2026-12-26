$(function() {
    consoleInit();
    start(main);
});

async function main() {

    print_warning();


    const stakingTokenAddr = COMP_TOKEN_ADDR;
    const stakingTokenTicker = "COMP";
    const YAM_TOKEN_ADDR = "0xC8D2AB2a6FdEbC25432E54941cb85b55b9f152dB"
    const rewardPoolAddr = "0xe90641efcb7Dd1c3e49C8285CF70034d6251C940";
    const rewardTokenAddr = "0xC8D2AB2a6FdEbC25432E54941cb85b55b9f152dB";
    const balancerPoolTokenAddr = "0xc7062D899dd24b10BfeD5AdaAb21231a1e7708fE";
    const rewardTokenTicker = "GRAP";

    const App = await init_ethers();

    _print(`Initialized ${App.YOUR_ADDRESS}`);
    _print("Reading smart contracts...\n");
    _print(`${rewardTokenTicker} Address: ${rewardTokenAddr}`);
    _print(`Reward Pool Address: ${rewardPoolAddr}\n`);

    const Y_STAKING_POOL = new ethers.Contract(rewardPoolAddr, Y_STAKING_POOL_ABI, App.provider);
    const CURVE_Y_POOL = new ethers.Contract(CURVE_Y_POOL_ADDR, CURVE_Y_POOL_ABI, App.provider);
    const Y_TOKEN = new ethers.Contract(stakingTokenAddr, ERC20_ABI, App.provider);
    const YFFI_DAI_BALANCER_POOL = new ethers.Contract(balancerPoolTokenAddr, BALANCER_POOL_ABI, App.provider);

    const YAM_TOKEN = new ethers.Contract(YAM_TOKEN_ADDR, YAM_TOKEN_ABI, App.provider);
    const WETH_TOKEN = new ethers.Contract(WETH_TOKEN_ADDR, ERC20_ABI, App.provider);

    const yamScale = 1;

    const stakedYAmount = await Y_STAKING_POOL.balanceOf(App.YOUR_ADDRESS) / 1e18;
    const earnedYFFI = yamScale * await Y_STAKING_POOL.earned(App.YOUR_ADDRESS) / 1e18;
    const totalSupplyY = await Y_TOKEN.totalSupply() / 1e18;
    const totalStakedYAmount = await Y_TOKEN.balanceOf(rewardPoolAddr) / 1e18;

    // Find out reward rate
    const weekly_reward = (await get_synth_weekly_rewards(Y_STAKING_POOL)) * 1;
    const nextHalving = await getPeriodFinishForReward(Y_STAKING_POOL);

    // const weekly_reward = 0;

    const rewardPerToken = weekly_reward / totalStakedYAmount;

    // Find out underlying assets of Y
    // const YVirtualPrice = await CURVE_Y_POOL.get_virtual_price() / 1e18;
    const unstakedY = await Y_TOKEN.balanceOf(App.YOUR_ADDRESS) / 1e18;

    _print("Finished reading smart contracts... Looking up prices... \n")

    const quote = id => `<span id="${id}">unavailable</span>`;

    _print("========== PRICES ==========")
    _print(`1 ${rewardTokenTicker}   = ${quote("grap-price")}`);
    _print(`1 ${stakingTokenTicker}  = ${quote("comp-price")}\n`);

    _print("========== STAKING =========")
    _print(`There are total   : ${totalSupplyY} ${stakingTokenTicker}.`);
    _print(`There are total   : ${totalStakedYAmount} ${stakingTokenTicker} staked in ${rewardTokenTicker}'s ${stakingTokenTicker} staking pool.`);
    _print(`                  = ${quote("pool-value")}\n`);
    _print(`You are staking   : ${stakedYAmount} ${stakingTokenTicker} (${toFixed(stakedYAmount * 100 / totalStakedYAmount, 3)}% of the pool)`);
    _print(`                  = ${quote("stake-value")}\n`);

    _print(`======== ${rewardTokenTicker} REWARDS ========`)
    _print(`Claimable Rewards : ${toFixed(earnedYFFI, 4)} ${rewardTokenTicker} = ${quote("claim-value")}`);
    const weeklyEstimate = rewardPerToken * stakedYAmount;
    const dailyEstimate = weeklyEstimate / 7;
    const hourlyEstimate = weeklyEstimate / (24 * 7);

    _print(`Hourly estimate   : ${toFixed(hourlyEstimate, 4)} ${rewardTokenTicker} = ${quote("hourly-value")} (out of total ${toFixed(weekly_reward / (7 * 24), 2)} ${rewardTokenTicker})`)
    _print(`Daily estimate    : ${toFixed(dailyEstimate, 2)} ${rewardTokenTicker} = ${quote("daily-value")} (out of total ${toFixed(weekly_reward / 7, 2)} ${rewardTokenTicker})`)
    _print(`Weekly estimate   : ${toFixed(weeklyEstimate, 2)} ${rewardTokenTicker} = ${quote("weekly-value")} (out of total ${weekly_reward} ${rewardTokenTicker})`)

    _print(`\nHourly ROI in USD : ${quote("hourly-roi")}`)
    _print(`Daily ROI in USD  : ${quote("daily-roi")}`)
    _print(`Weekly ROI in USD : ${quote("weekly-roi")}`)
    _print(`APY (unstable)    : ${quote("apy")} \n`)

    const timeTilHalving = nextHalving - (Date.now() / 1000);

    _print(`Reward ending      : in ${forHumans(timeTilHalving)} \n`);

    const approveTENDAndStake = async function () {
        return rewardsContract_stake(stakingTokenAddr, rewardPoolAddr, App);
    };

    const unstake = async function() {
        return rewardsContract_unstake(rewardPoolAddr, App);
    };

    const claim = async function() {
        return rewardsContract_claim(rewardPoolAddr, App);
    };

    const exit = async function() {
        return rewardsContract_exit(rewardPoolAddr, App);
    };

    _print_link(`Stake ${unstakedY} ${stakingTokenTicker}`, approveTENDAndStake);
    _print_link(`Unstake ${stakedYAmount} ${stakingTokenTicker}`, unstake);
    _print_link(`Claim ${earnedYFFI} ${rewardTokenTicker}`, claim);
    _print_link(`Exit`, exit);

    hideLoading();

    // Update only the quote fields. Calling _print again would rebuild the log
    // and discard the click handlers on the existing links.
    let prices;
    try {
        prices = await lookUpPrices(["compound-governance-token", "ethereum", "grap-finance"]);
    } catch {
        return;
    }

    const stakingTokenPrice = prices?.["compound-governance-token"]?.usd;
    const rewardTokenPrice = prices?.["grap-finance"]?.usd;
    const validPrice = price => Number.isFinite(price) && price > 0;

    if (validPrice(stakingTokenPrice)) {
        $("#comp-price").text(`$${stakingTokenPrice}`);
        $("#pool-value").text(toDollar(totalStakedYAmount * stakingTokenPrice));
        $("#stake-value").text(toDollar(stakedYAmount * stakingTokenPrice));
    }

    if (validPrice(rewardTokenPrice)) {
        $("#grap-price").text(`$${rewardTokenPrice}`);
        $("#claim-value").text(`$${toFixed(earnedYFFI * rewardTokenPrice, 2)}`);
        $("#hourly-value").text(toDollar(hourlyEstimate * rewardTokenPrice));
        $("#daily-value").text(toDollar(dailyEstimate * rewardTokenPrice));
        $("#weekly-value").text(toDollar(weeklyEstimate * rewardTokenPrice));
    }

    if (validPrice(stakingTokenPrice) && validPrice(rewardTokenPrice)) {
        const weeklyROI = rewardPerToken * rewardTokenPrice * 100 / stakingTokenPrice;
        $("#hourly-roi").text(`${toFixed(weeklyROI / 7 / 24, 4)}%`);
        $("#daily-roi").text(`${toFixed(weeklyROI / 7, 4)}%`);
        $("#weekly-roi").text(`${toFixed(weeklyROI, 4)}%`);
        $("#apy").text(`${toFixed(weeklyROI * 52, 4)}%`);
    }
}
