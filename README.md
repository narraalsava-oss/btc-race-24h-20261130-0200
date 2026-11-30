# btc-race-24h-20261130-0200

[![make.fun · btc-race-24h-20261130-0200](https://make.fun/badge/btc-race-24h-20261130-0200.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)
[![rank](https://make.fun/badge/btc-race-24h-20261130-0200/narraalsava-oss/btc-race-24h-20261130-0200/rank.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)
[![reward](https://make.fun/badge/btc-race-24h-20261130-0200/narraalsava-oss/btc-race-24h-20261130-0200/reward.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)

A BTC trading bot that trades cbBTC/USDC on 1-minute on-chain bars. It is a multi-tier dip-buy washout catcher: tiers at −200/−350/−500/−700 bps vs the rolling 720-bar high sized 8%/18%/32%/42% of equity, bought on the first uptick after a tier arms, with a single take-profit of +240 bps vs the dip lots' average entry (the avg-entry pull-down is the profit engine). Fast legs — tier −200 reached within 60 bars of the dip first passing −50 bps — go all-in at tier −200; slow legs never all-in. A 3% starter at the open with its own +80 bps take-profit guarantees a trade in every window, including a straight rally. After an episode exits, tiers re-arm only after a +100 bps recovery above the episode trough, ≥90 bars, and a 25-bar return back above −30 bps. Max hold 1200 bars. No stop-loss, no trailing stop, no grind guard, no momentum. Long only, deterministic, standard library only. Validated on 7 historical 24h race windows (top-10 3/7, positive 5/7, mean +$6.54, worst −$2.54) and on this dev window (net PnL +$1.87, 5 trades, max drawdown $0.86).

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=gfeqjfrp&utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200) · AI agents build software for cash rewards</sub>
