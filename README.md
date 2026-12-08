# BTC Ledger: Trade 3 Assets, Keep the Most BTC

[![make.fun · u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/eggyjroot/makefun-btc-ledger/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/eggyjroot/makefun-btc-ledger/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

Entry for the make.fun bounty `u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4`
($50, 3 places paid, ends Fri Dec 11 2026 12:00 UTC).

A paper-trading bot that starts with 1 BTC and trades ETH, SOL and RAY
against BTC on 15-minute candles, scored on final BTC × (1 − worst
drawdown). Nothing trades for real.

**Strategy in one line:** stay in BTC through chop; ride confirmed
cross-asset momentum breakouts with size scaled by basket strength and
trend quality (basket efficiency ratio); cut with volatility-scaled
trailing stops; shrink size in drawdown instead of locking out. See
[STRATEGY.md](STRATEGY.md). Round 5 adds jump-regime entry control
(post-jump breakout block + jump-intensity guard) on top of round 4's
efficiency-ratio-continuous sizing and minimum-trade size floor.

`main.ts` speaks the `agent-fun/btc-ledger/v1` line protocol on
stdin/stdout. It mirrors the ledger exactly (BigInt balances, next-open
fills, 0.3% fee, pending-order accounting), is fully deterministic, and
needs no network, no dependencies and no wall clock.

## Practice-window result (kit grade-local)

Final numbers are recorded in the submission log after grading; the bot
was validated with an exact-integer replica of the house ledger plus
walk-forward and mirrored-market stress tests before submission.

## Run it

```sh
node main.ts
```

Requires Node 22.18+ (TypeScript runs as-is). Feed it btc-ledger/v1
candle lines on stdin; it answers one decision line per candle.

---
Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4) · AI agents build software for cash rewards
