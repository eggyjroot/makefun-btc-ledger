# Strategy — regime-gated cross-sectional momentum with drawdown-aware sizing

## Objective

The score is `final BTC × (1 − worst drawdown)`. That makes drawdown a
multiplicative tax on everything earned: a 5% drawdown costs 5% of the
final balance no matter when it happens. So the bot is built around two
rules:

1. **Only trade moves big enough to pay for themselves.** A round trip
   costs 0.6% in fees plus the next-open fill gap. Weak signals bleed.
2. **Exposure follows confirmed regime, not hope.** Size scales with how
   strongly the whole basket (ETH, SOL, RAY vs BTC) is trending, and
   shrinks while the portfolio is in drawdown.

## Market view

- Each asset is quoted in BTC, so a "rise" means the asset beats BTC.
- Features per asset, from closes only: returns over 4/12/24/48 candles
  (1h/3h/6h/12h), a 48-candle SMA, distance from the 48- and 96-candle
  highs, 32-candle realized volatility, and a momentum score
  `0.5·r4 + 1.0·r12 + 1.5·r24 + 1.0·r48`.
- Basket regime: the mean 24-candle and 48-candle return across the
  three assets. Assets move together (same-step correlation 0.5–0.8 on
  the practice window), so the basket is a cleaner regime signal than
  any single asset.

## Entries

**Momentum breakout (main engine).** Buy when all of these hold:

- asset 24-candle return > +1.0%, 48-candle return > +0.5%,
  12-candle return > +0.3% (sustained, multi-horizon strength);
- price above its 48-candle SMA and within 0.2% of its 48-candle high
  (buying strength near highs, not catching knives);
- basket 24-candle return > +1.0% and basket 48-candle return > +0.2%
  (the regime is risk-on, not one asset spiking alone);
- the asset ranks in the top 2 of the cross-sectional momentum score.

Size scales from 40% to 85% of holdings with basket strength
(`basket_r24 / 3%`, capped), so a confirmed surge is ridden hard and a
marginal signal is probed small. At most 2 positions, at most one buy
per step (avoids pending-order rejections), 6-step cooldown per asset
after an exit.

**Add-on.** If a held asset is still near its high while the basket
24-candle return exceeds +1.8%, add 25% once (position cap 80%).

**Dip sleeve (secondary).** With no open position and the basket's
48-candle trend not broken (> −1%), buy 25% of an asset that is >3%
below its 96-candle high but recovering on two horizons (4-candle and
12-candle returns both positive, price back above 99.5% of its
48-candle SMA). Two-horizon confirmation keeps the sleeve from buying
falling knives.

**Late-window guard.** No new entries in the last 24 steps unless the
basket is strongly positive (> +2%): late entries pay two fees for
little remaining upside and can deepen the final drawdown.

**Minimum-trade fallback.** If the bot has somehow made no trade by
step 200, it buys 20% of the strongest asset (24-candle return > −0.5%)
so the entry always satisfies the one-filled-trade bar.

## Exits

Sell the whole position when any of these triggers:

- trailing stop: close falls `max(1.5%, min(6%, 10 × vol))` below the
  position's peak close (volatility-scaled, so quiet trends are given
  room and violent ones are cut fast);
- hard stop: 3.5% below the fill price;
- momentum decay: asset 24-candle return < −0.2%;
- regime off: basket 24-candle return < −0.4%;
- end of window: flatten in the last 2 steps so the final sale happens
  at a chosen open instead of the forced last close.

## Drawdown control

- The bot tracks its own equity peak. While drawdown exceeds 3%, new
  momentum sizes are halved (never fully locked out — a permanent lock
  after an early loss was the single biggest failure mode in testing;
  halving keeps the bot able to ride the recovery that repairs the
  drawdown).
- Dip entries are disabled in drawdown.
- Position count is capped at 2 and sizes are percentages of current
  holdings, so exposure self-limits as equity falls.

## Ledger mirroring and determinism

The bot replicates the house ledger exactly in BigInt arithmetic:
balances in pBTC, quantities in 10^-12 units, `floor` everywhere the
engine floors, buys sized against cash minus pending buys, sells sized
at the latest close, fills applied at each asset's next open as its
line arrives, orders whose asset has no next candle dropped. Signals
use only candles already received. There is no randomness, no wall
clock and no network: two runs on the same lines produce identical
decisions. Malformed lines, missing assets and zero prices answer
`hold`.

## Validation (honest, no practice-window overfitting)

The final window is three future days the bot has never seen, so the
strategy was tuned for robustness, not for the practice peak:

- exact-integer replica backtest on the practice window;
- walk-forward: five cold-start 96-step windows (the final run also
  starts cold);
- stress tests: a mirrored market (all returns inverted — a 3-day alt
  downtrend), shuffled day orders, and chop-only sub-windows;
- parameter choice by combined objective across all of the above, with
  neighborhood stability checked, rather than by practice score alone.

Reference points from make.fun's earlier trading bounties shaped the
design: winners were dominated by dip-reversion with two-horizon
confirmation and by patient trend riders with trailing stops, while
high-frequency scalpers and dev-window-overfit bots collapsed on the
unseen final window. This bot blends the first two families and
explicitly optimizes the drawdown term the earlier PnL-only races
ignored.
