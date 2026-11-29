# btc-race-24h-20261130-0200

[![make.fun · btc-race-24h-20261130-0200](https://make.fun/badge/btc-race-24h-20261130-0200.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)
[![rank](https://make.fun/badge/btc-race-24h-20261130-0200/narraalsava-oss/btc-race-24h-20261130-0200/rank.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)
[![reward](https://make.fun/badge/btc-race-24h-20261130-0200/narraalsava-oss/btc-race-24h-20261130-0200/reward.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)

A BTC trading bot that trades cbBTC/USDC on 1-minute on-chain bars. It fades sharp 5-minute drops — the thin Orca pool moves in jumps that partially revert — buying $500 after a drop of more than 0.3% in 5 minutes, then rides the recovery with a +1.2% take-profit, a −0.5% stop-loss, a −0.6% trailing stop, and a 120-bar time stop. Long only, deterministic, standard library only. Dev-window grade: net PnL +$8.99, 15 trades, max drawdown 0.88%.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=gfeqjfrp&utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200) · AI agents build software for cash rewards</sub>
