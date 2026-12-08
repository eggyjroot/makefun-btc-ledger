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

- asset 24-candle return > +1.1%, 48-candle return > +0.3%,
  12-candle return > +0.5% (sustained, multi-horizon strength);
- price above its 48-candle SMA and within 0.2% of its 48-candle high
  (buying strength near highs, not catching knives);
- basket 24-candle return > +1.4% and basket 48-candle return > +0.2%
  (the regime is risk-on, not one asset spiking alone);
- the asset ranks in the top 2 of the cross-sectional momentum score.

Size scales from 50% to 70% of holdings with basket strength
(`basket_r24 / 3%`, capped), so a confirmed surge is ridden hard and a
marginal signal is probed small. At most 2 positions, at most one buy
per step (avoids pending-order rejections), 4-step cooldown per asset
after an exit.

**Add-on.** If a held asset is still near its high while the basket
24-candle return exceeds +1.4%, add 20% once (position cap 80%).

**Dip sleeve (secondary).** With no open position and the basket's
48-candle trend not broken (> −1%), buy 30% of an asset that is >3%
below its 96-candle high but recovering on two horizons (4-candle and
12-candle returns both positive, price back above 99.5% of its
48-candle SMA). Two-horizon confirmation keeps the sleeve from buying
falling knives.

**Late-window guard.** No new entries in the last 24 steps unless the
basket is strongly positive (> +3%): late entries pay two fees for
little remaining upside and can deepen the final drawdown.

**Minimum-trade fallback.** If the bot has somehow made no trade by
step 200, it buys 20% of the strongest asset (24-candle return > −0.5%)
so the entry always satisfies the one-filled-trade bar.

## Exits

Sell the whole position when any of these triggers:

- trailing stop: close falls `max(1.2%, min(6%, 12 × vol))` below the
  position's peak close (volatility-scaled, so quiet trends are given
  room and violent ones are cut fast);
- hard stop: 2% below the fill price;
- momentum decay: asset 24-candle return < −0.4%;
- regime off: basket 24-candle return < −0.3%;
- end of window: flatten in the last 2 steps so the final sale happens
  at a chosen open instead of the forced last close.

## Drawdown control

- The bot tracks its own equity peak. While drawdown exceeds 4.5%, new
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

## Round 2 — robustness maximization (2026-12-06)

The first submission scored 1.0154 on the practice window. Round 2
re-tuned for expected performance on the unseen final window, not the
practice peak:

- **Exact replica simulator** (integer ledger + strategy logic) verified
  against the official grade: 1.0154 / DD 2.16% reproduced exactly.
- **Sensitivity audit:** each parameter perturbed ±20% one at a time.
  The surface is mostly flat (no knife-edge); smaller sizes, a smaller
  add-on, a wider hard stop and a stricter add-on gate all helped.
- **Candidate search:** 500 parameter sets scored by a robustness
  objective (median + 10th percentile across mirrored, block-bootstrap
  and day-shuffled worlds, plus worst-decile 96-step windows).
- **Ensemble averaging:** the submitted parameters are the average of
  the best candidate (65%) and the centroid of five diverse top
  candidates (35%) — parameter averaging cuts variance versus a single
  winner. A 5-way voting ensemble was also tested; it traded too rarely
  (2 trades, capped upside), so averaging won.
- **Nested validation:** selection used bootstrap seeds 1–16; the final
  pick was confirmed on untouched seeds 101–120 and 201–220, time-split
  halves, and a 2× fee stress.

Before → after (validation worlds): practice score 1.0154 → 1.0223,
worst drawdown 2.16% → 1.91%, stress median 0.987 → 0.994, stress
10th percentile 0.918 → 0.969, worst stress world 0.892 → 0.962. The
round-2 bot trades less (6 vs 9 practice trades), holds at most one
position, sizes 35–53% instead of 50–70%, and gives trends more room
(wider trailing/hard stops, 8-step cooldown) — fewer, smaller, more
patient trades, which is what survives an unseen window.

## Round 3 — regime robustness (2026-12-07)

Round 2 was diagnosed per market regime on synthetic worlds built from
practice returns (strong up/down trends, detrended chop, whipsaw chop,
2.5× volatility, gap jumps, V-reversal, blow-off crash, single-asset
pump-dump) plus held-out variants with different constructions. Round 2's
minus list: chop whipsaw bleed (0.9641, worst DD 2.89%), extreme-vol
drawdown tax (final 1.0085 but DD 4.44% → score 0.9638), gap churn
(0.9652), and a binary drawdown brake at 4.43% that engaged only after
the damage the score taxes. Round 3 closes those minus with four
structural mechanisms — no parameter was tuned to the practice window:

1. **Graduated drawdown brake.** Size scales 1.0 → 0.7 → 0.5 → 0.35 as
   drawdown passes 1.5% / 3% / 4.5% (dip entries stop past 3%). The
   score taxes worst drawdown multiplicatively, so exposure shrinks
   early instead of after a 4.43% cliff.
2. **Chop guard.** The basket's 48-step efficiency ratio (|net move| /
   path length) below 0.18 marks a directionless market: breakout size
   ×0.65 and the 24-candle entry bar ×1.25. Breakouts in chop are mostly
   fee bleed.
3. **Absolute volatility-targeted sizing.** Momentum and dip sizes scale
   by clamp(0.22% / 32-candle realized vol, 0.75, 1): the same percent
   size in 2.5× volatility is 2.5× the drawdown risk, so size follows
   risk, not just signal strength.
4. **Volatility-scaled hard stop.** clamp(10 × vol, 2%, 6%) instead of a
   fixed 2.56%, so noise in violent regimes stops triggering churn exits
   while quiet-regime losses still cut at 2%.

Rejected after A/B testing: gap-entry delay (worse worst-DD), portfolio
DD stop (worse fresh-seed tail), 2-step breakout confirmation (kills
trend entries), time stop, two-position diversification (helps
idiosyncratic regimes, hurts correlated stress and downtrends),
relative-vol sizing (fails uniform-vol regimes), divergence exit and
add-on profit gate (no measurable effect).

Before → after (exact-replica simulator, verified against official
grade-local): practice score 1.0223 → 1.0109 with worst DD 1.91% →
0.96% and fees halved; selection-suite worst world 0.9415 → 0.9524;
fresh-seed (301–340) worst 0.9356 → 0.9595; regime-suite worst 0.9638 →
0.9780 with worst regime DD 4.44% → 2.59%; held-out regime worst 0.9156
→ 0.9517 with worst DD 5.22% → 2.54% (vol-3×-down world 0.9156 → 1.0292,
vol-2× 0.9392 → 1.0114, vol-extreme-down 0.9638 → 0.9961). The cost is
upside in clean strong trends (trend-up world 1.2403 → 1.2067): round 3
trades a slice of best-case trend capture for a materially higher floor
in the regimes where round 2 bled. All new constants were perturbed
±20% with no knife-edge (robust objective 0.9918–0.9956 throughout).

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

## Round 4 — trend-quality sizing (2026-12-07)

Round 3's chop guard was binary: efficiency ratio below 0.18 cut size,
above it size ignored trend quality entirely. Round 4 makes breakout
size follow trend quality continuously and fixes a silent failure the
binary guard hid:

1. **Efficiency-ratio sizing.** Breakout size scales by
   clamp(0.8 + 0.4 × ER48, 0.85, 1.2), where ER48 is the basket's
   48-step efficiency ratio (|net move| / path length). Directionless
   markets (ER near 0) probe at 85% size; clean trends (ER above 0.5)
   size up to 120%. In practice the multiplier mostly shrinks chop
   entries a little further and leaves confirmed trends untouched —
   the drawdown brake and volatility sizing still govern risk.
2. **Minimum-trade floor.** A valid breakout whose scaled size lands
   at 14–19% is bumped to the 20% minimum trade instead of being
   silently skipped. Without the floor, ER sizing pushed marginal
   entries under the minimum in gap-heavy worlds and changed the
   bot's path for the worse (held-out worst world 0.9108 without the
   floor, 0.9366 with it, vs round 3's 0.9339).

Selection followed the round-3 protocol with one addition: a second
held-out suite (different constructions — W-shaped paths, sine chop,
volatility clustering, late crash, new gap seeds) used only for final
confirmation. Candidates had to beat round 3 on held-out v1, on the
selection stress suite, on fresh seeds, and on held-out v2. Rejected
after A/B: partial take-profit (protects drawdown, 2.59% → 2.11%
worst regime DD, but cuts trend worlds by ~0.09 — the wrong trade
when only the top 3 of one unseen window pay), trend-gated add-ons
and larger add-ons (tail damage), pullback entries, larger base
sizes, and 2-step exit confirmation (held-out regression).

Before → after (exact-replica simulator, verified against official
grade-local): practice score 1.0109 → 1.0094 with worst DD 0.96% →
0.87%; robust objective 0.9935 → 0.9943; selection worst world
0.9524 → 0.9556; fresh-seed worst 0.9595 → 0.9638; regime worst
0.9780 → 0.9799; held-out v1 worst 0.9517 → 0.9563 and median
1.0158 → 1.0460; held-out v2 worst 0.9339 → 0.9366, p10 0.9549 →
0.9627, worst DD 3.56% → 3.42%; blow-off world 1.1900 → 1.1988.
All ER-sizing constants were perturbed (slope 0.3–0.6, floor
0.7–0.85, cap 1.15–1.3) with no knife-edge: robust stayed
0.9941–0.9945 and the held-out v2 worst world was identical.

## Round 5

Round 4's worst unseen worlds were gap worlds: an asset gaps more
than 2% in one candle, the breakout signal fires into the jump, and
the position whipsaws out through the trailing stop — fee bleed
plus drawdown, repeated (18 trades and 3.42% worst DD in the worst
held-out v2 world). Round 5 adds jump-regime entry control, the
entry-side analogue of volatility targeting (size follows the
volatility regime instead of assuming every breakout is equal):

1. **Post-jump breakout block.** No momentum-breakout entry within
   3 steps after a single-candle move larger than 2% in that asset.
   A breakout printed by the jump candle itself is not confirmed
   strength; waiting three candles lets the signal re-form on real
   follow-through. Dip entries stay allowed — blocking them after
   down-jumps was tested and hurt (it delays mean-reversion entries
   in high-volatility downtrends).
2. **Jump-intensity guard.** When an asset has printed 3 or more
   jumps larger than 1.5% within the last 48 steps, breakout size
   is halved and dip entries are blocked. A jump cluster is a
   news/gap regime, not a tradeable trend; exposure is cut until
   the cluster ages out.

Selection kept the round-4 protocol and tightened it: a third
held-out suite (fat-tailed noise, OU chop, decorrelated assets,
double tops, volatility-spike days, bear grinds, staircases) and
two untouched fresh-seed blocks (401–440 for selection, 501–540
for final confirmation only) were built before any round-5
mechanism was tested. The candidate had to beat round 4 on the
worst-case floor without losing any upside world. Rejected after
A/B: EWMA volatility targeting (RiskMetrics λ=0.94 for sizing —
raises the floor but costs 0.019 in smooth-trend worlds, because
EWMA reads accelerating trends as higher volatility and shrinks
exactly the entries that pay), CPPI-style partial exits on
position drawdown (sells trend pullbacks, −0.03 in vol-trend
worlds — the known CPPI failure mode), two-sided vol targeting,
downside semi-deviation sizing, breadth gates, loss-streak
cooldowns, trade budgets, 2-position risk parity (destroys the
held-out floor), and chop dip-sleeve removal (raises the floor
further but costs 0.035 of held-out median — dip entries earn
their keep in V-shaped recoveries).

Before → after (exact-replica simulator): practice score
unchanged at 1.0094 (the mechanism never fires on the practice
window — by design it only acts in jump regimes); robust
objective unchanged 0.9943; held-out v2 worst world 0.9366 →
0.9575 with worst DD 3.42% → 2.75%; held-out v3 worst world
0.9606 → 0.9872; regime worst 0.9799 → 0.9801, median 1.0020 →
1.0046; held-out v1 p10 0.9718 → 0.9737; every upside world
preserved (trend 1.2067, blow-off 1.1988, staircase 1.0758 →
1.0817); fee-doubling stress floor (held-out v2+v3 at 60 bps)
0.9174 → 0.9204. Sensitivity: block length 3–6 steps is
identical, jump threshold 1.8–2.0% identical (2.5%+ loses the
vol-spike-day gain), so the constants sit on a plateau, not a
knife-edge.
