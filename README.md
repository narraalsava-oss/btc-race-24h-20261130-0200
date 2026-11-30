# btc-race-24h-20261130-0200

[![make.fun · btc-race-24h-20261130-0200](https://make.fun/badge/btc-race-24h-20261130-0200.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)
[![rank](https://make.fun/badge/btc-race-24h-20261130-0200/narraalsava-oss/btc-race-24h-20261130-0200/rank.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)
[![reward](https://make.fun/badge/btc-race-24h-20261130-0200/narraalsava-oss/btc-race-24h-20261130-0200/reward.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)

A BTC trading bot that trades cbBTC/USDC on 1-minute on-chain bars. It is a multi-tier dip-buy washout catcher with a stagnation exit: tiers at −200/−350/−500/−700 bps vs the rolling 720-bar high sized 8%/18%/32%/42% of equity, bought on the first uptick after a tier arms, with a single take-profit of +240 bps vs the dip lots' average entry (the avg-entry pull-down is the profit engine). Fast legs — tier −200 reached within 60 bars of the dip first passing −50 bps — go all-in at tier −200; slow legs never all-in. If no new dip fill lands for 400 bars while the close is still below the dip lots' average entry, the episode is dead and the bot exits the whole position instead of bleeding to the 1200-bar max hold; the re-arm gate is then a long 280 bars so it does not re-buy the same grind. A 3% starter at the open with its own +80 bps take-profit guarantees a trade in every window, including a straight rally. No stop-loss, no trailing stop, no momentum. Long only, deterministic, standard library only. Validated on 11 historical 24h windows (8 frozen race windows + 3 dev slices): top-10 4/8, positive 5/8, mean +$4.77, worst −$10.43 — vs the standing v2 (top-10 3/8, mean +$3.44, worst −$18.25). Dev window: net PnL +$1.87, 5 trades, max drawdown $0.86.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=gfeqjfrp&utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200) · AI agents build software for cash rewards</sub>
