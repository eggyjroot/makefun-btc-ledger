// BTC Ledger bot: regime-gated cross-sectional momentum with drawdown-aware sizing.
// Reads btc-ledger/v1 candle lines on stdin, answers one decision per line on stdout.
// Deterministic: decisions are a pure function of the candle lines seen so far.
import * as fs from "node:fs";

const PB = 1000000000000n;
const UNI = ["ETH", "SOL", "RAY"];
const TOTAL_STEPS = 288; // both the practice and final windows are 288 steps of 15 minutes

// Round 5: round-4 bot plus jump-regime entry control (see STRATEGY.md "Round 5"):
//  1. post-jump breakout block: no momentum-breakout entry within 3 steps after a
//     single-candle move larger than 2% in that asset (breakouts fired into the
//     first candles after a gap/jump are the main source of whipsaw drawdown and
//     fee bleed in gap-heavy regimes; dip entries stay allowed),
//  2. jump-intensity guard: when an asset has printed 3+ jumps larger than 1.5%
//     within the last 48 steps, breakout size is halved and dip entries are
//     blocked (a jump-cluster regime, not a tradeable trend).
// Round 4: round-3 bot plus efficiency-ratio-continuous sizing (see STRATEGY.md
// "Round 4"): breakout size x clamp(0.8 + 0.4 x ER48, 0.85, 1.2), so size follows
// trend quality continuously instead of only the binary chop guard, plus a
// minimum-trade floor (a valid breakout sized 14-19% is bumped to the 20% minimum
// instead of being silently skipped). Round 3: round-2 parameters plus four
// structural robustness mechanisms aimed at the unseen final window
// (see STRATEGY.md "Round 3"):
//  1. graduated drawdown brake (size scales down from 1.5% DD instead of a binary
//     brake at 4.43% that engaged after the damage),
//  2. chop guard: basket 48-step efficiency ratio < 0.18 halves conviction
//     (size x0.65, breakout bar x1.25) in directionless markets,
//  3. absolute volatility-targeted sizing: size x clamp(0.22%/vol32, 0.75, 1),
//  4. volatility-scaled hard stop: clamp(10 x vol32, 2%, 6%).
// Round 2 parameters: ensemble-averaged (65% best robust candidate + 35% centroid of
// 5 diverse robust candidates) selected by nested walk-forward validation on
// block-bootstrap / mirror / worst-window stresses. See STRATEGY.md.
const P = {
  r24In: 0.0124, r48In: 0.0043, r12In: 0.0057, nearHigh: -0.0023,
  bOn: 0.0156, bFull: 0.0309, bExit: -0.0044,
  topn: 2, maxPos: 1, sizeLo: 35, sizeHi: 53,
  trK: 12.1678, trMin: 0.0179, trMax: 0.0555, hard: 0.0256, r24Exit: -0.0048,
  brake: 0.0443, brakeScale: 0.4554, endFlat: 2, cool: 8,
  dip: -0.031, dipMom: -0.0023, dipBasket: -0.0013, sizeDip: 26,
  b48On: 0.0036, dipB48: -0.0136, bAdd: 0.0134, addSize: 15, maxAdds: 2, posCap: 0.8109,
  lateBlock: 27, lateB: 0.0333, fallbackStep: 200, fallbackR24: -0.005,
};

interface Candle { asset: string; t: number; o: bigint; h: bigint; l: bigint; c: bigint; }
interface Pending { asset: string; side: "buy" | "sell"; amount: bigint; step: number; }
interface Pos { px: number; peak: number; adds: number; }

let cash: bigint = PB;
const qty = new Map<string, bigint>(UNI.map((a) => [a, 0n]));
const latest = new Map<string, bigint>();
const hist = new Map<string, number[]>(UNI.map((a) => [a, []]));
let pending: Pending[] = [];
const pos = new Map<string, Pos>();
const cool = new Map<string, number>(UNI.map((a) => [a, -99]));
const lastBigJump = new Map<string, number>(UNI.map((a) => [a, -99]));
const jumpSteps = new Map<string, number[]>(UNI.map((a) => [a, []]));
let peakEq: bigint = PB;
let lastBuy = -99;
let tradesMade = 0;
let step = -1;
let lastT = -1;
let seenThisStep = new Set<string>();

function equity(): bigint {
  let e = cash;
  for (const a of UNI) {
    const q = qty.get(a)!;
    if (q > 0n) e += (q * latest.get(a)!) / PB;
  }
  return e;
}
function afterFee(x: bigint): bigint { return (x * 9970n) / 10000n; }

function applyFillsFor(asset: string, open: bigint): void {
  const rest: Pending[] = [];
  for (const p of pending) {
    if (p.asset !== asset) { rest.push(p); continue; }
    if (p.side === "buy") {
      const q = (afterFee(p.amount) * PB) / open;
      if (q > 0n) {
        cash -= p.amount; qty.set(asset, qty.get(asset)! + q);
        pos.set(asset, { px: Number(open) / 1e12, peak: Number(open) / 1e12, adds: pos.get(asset)?.adds ?? 0 });
      }
    } else {
      const gross = (p.amount * open) / PB;
      cash += afterFee(gross);
      qty.set(asset, qty.get(asset)! - p.amount);
      if (qty.get(asset)! === 0n) pos.delete(asset);
    }
  }
  pending = rest;
}

interface Feats { c: number; r4: number | null; r12: number | null; r24: number | null; r48: number | null;
  sma48: number; dd48: number; dd96: number; vol: number | null; mom: number | null; }

function feats(a: string): Feats {
  const h = hist.get(a)!; const c = h[h.length - 1];
  const r = (n: number) => (h.length > n ? c / h[h.length - 1 - n] - 1 : null);
  const r4 = r(4), r12 = r(12), r24 = r(24), r48 = r(48);
  const w48 = h.slice(-48); const sma48 = w48.reduce((s, x) => s + x, 0) / w48.length;
  const mx48 = Math.max(...w48); const mx96 = Math.max(...h.slice(-96));
  let vol: number | null = null;
  if (h.length > 10) {
    const rs: number[] = [];
    for (let i = Math.max(1, h.length - 32); i < h.length; i++) rs.push(Math.log(h[i] / h[i - 1]));
    const m = rs.reduce((s, x) => s + x, 0) / rs.length;
    vol = Math.sqrt(rs.reduce((s, x) => s + (x - m) * (x - m), 0) / rs.length);
  }
  const mom = r24 === null ? null : 0.5 * (r4 ?? 0) + 1.0 * (r12 ?? 0) + 1.5 * r24 + 1.0 * (r48 ?? 0);
  return { c, r4, r12, r24, r48, sma48, dd48: c / mx48 - 1, dd96: c / mx96 - 1, vol, mom };
}

function decide(cd: Candle): string {
  const a = cd.asset;
  // step rollover: pending from two steps ago whose asset never appeared last step is rejected
  if (cd.t !== lastT) {
    step += 1;
    if (step >= 2) pending = pending.filter((p) => p.step >= step - 1);
    seenThisStep = new Set<string>();
    lastT = cd.t;
  }
  seenThisStep.add(a);
  applyFillsFor(a, cd.o);
  latest.set(a, cd.c);
  hist.get(a)!.push(Number(cd.c) / 1e12);
  {
    const h = hist.get(a)!;
    if (h.length > 1) {
      const lastRet = h[h.length - 1] / h[h.length - 2] - 1;
      if (Math.abs(lastRet) > 0.02) lastBigJump.set(a, step);
      if (Math.abs(lastRet) > 0.015) jumpSteps.get(a)!.push(step);
    }
  }
  const F = feats(a);
  const eq = equity();
  if (eq > peakEq) peakEq = eq;
  const dd = 1 - Number(eq) / Number(peakEq);
  const q = qty.get(a)!;
  const last = TOTAL_STEPS - 1 - step;
  const allf = new Map<string, Feats>();
  for (const x of UNI) if (hist.get(x)!.length > 0) allf.set(x, feats(x));
  const r24s = [...allf.values()].map((f) => f.r24).filter((x): x is number => x !== null);
  const basketR24 = r24s.length ? r24s.reduce((s, x) => s + x, 0) / r24s.length : null;
  const r48s = [...allf.values()].map((f) => f.r48).filter((x): x is number => x !== null);
  const basketR48 = r48s.length ? r48s.reduce((s, x) => s + x, 0) / r48s.length : null;
  // Basket efficiency ratio over 48 steps: |net move| / path length of the
  // equal-weight basket log index. Near 0 = directionless chop; near 1 = clean trend.
  let effRatio: number | null = null;
  {
    const hs = UNI.map((x) => hist.get(x)!).filter((h) => h.length > 48);
    if (hs.length) {
      const L = Math.min(...hs.map((h) => h.length));
      const idx: number[] = [];
      for (let i = L - 48; i < L; i++) idx.push(hs.reduce((s, h) => s + Math.log(h[i] / h[L - 48]), 0) / hs.length);
      let path = 0; for (let i = 1; i < idx.length; i++) path += Math.abs(idx[i] - idx[i - 1]);
      effRatio = path > 0 ? Math.abs(idx[idx.length - 1] - idx[0]) / path : null;
    }
  }
  const chop = effRatio !== null && effRatio < 0.18;
  const volScale = F.vol ? Math.max(0.75, Math.min(1, 0.0022 / F.vol)) : 1;
  const moms = new Map<string, number>();
  for (const [x, f] of allf) if (f.mom !== null) moms.set(x, f.mom);
  const ranked = [...moms.keys()].sort((x, y) => moms.get(y)! - moms.get(x)!);
  const rank = ranked.indexOf(a);
  const npos = UNI.filter((x) => qty.get(x)! > 0n).length;
  const cashFrac = Number(cash) / Number(eq);

  if (q > 0n) {
    let P0 = pos.get(a);
    if (!P0) { P0 = { px: F.c, peak: F.c, adds: 0 }; pos.set(a, P0); }
    if (F.c > P0.peak) P0.peak = F.c;
    const trail = F.vol ? Math.max(P.trMin, Math.min(P.trMax, P.trK * F.vol)) : P.trMin;
    const hardEff = F.vol ? Math.max(0.02, Math.min(0.06, 10 * F.vol)) : P.hard;
    if (F.c < P0.peak * (1 - trail) || F.c < P0.px * (1 - hardEff) ||
        (F.r24 !== null && F.r24 < P.r24Exit) ||
        (basketR24 !== null && basketR24 < P.bExit) || last <= P.endFlat) {
      cool.set(a, step); pos.delete(a);
      pending.push({ asset: a, side: "sell", amount: q, step }); tradesMade += 1;
      return JSON.stringify({ action: "sell", pct: 100 });
    }
    const posFrac = Number((q * cd.c) / PB) / Number(eq);
    if (basketR24 !== null && basketR24 > P.bAdd && F.dd48 > P.nearHigh && P0.adds < P.maxAdds &&
        posFrac < P.posCap && cashFrac > 0.21 && step - lastBuy >= 1 && last > P.endFlat + 8) {
      const waiting = pending.filter((p) => p.side === "buy").reduce((s, p) => s + p.amount, 0n);
      const avail = cash - waiting;
      let pct = Math.min(P.addSize, Math.floor(cashFrac * 100) - 1);
      let spend = (eq * BigInt(Math.max(pct, 0))) / 100n;
      while (pct >= 20 && spend > avail) { pct -= 1; spend = (eq * BigInt(pct)) / 100n; }
      if (pct >= 20 && spend > 0n) {
        pending.push({ asset: a, side: "buy", amount: spend, step });
        P0.adds += 1; lastBuy = step; tradesMade += 1;
        return JSON.stringify({ action: "buy", pct });
      }
    }
    return JSON.stringify({ action: "hold" });
  }

  const hold = JSON.stringify({ action: "hold" });
  if (last <= P.endFlat + 2 || step - cool.get(a)! < P.cool || step - lastBuy < 1) return hold;
  if (cashFrac < 0.21 || npos >= P.maxPos || F.mom === null || basketR24 === null) return hold;
  if (last < P.lateBlock && basketR24 < P.lateB) return hold;
  // Graduated drawdown brake: the score taxes worst drawdown multiplicatively,
  // so size shrinks early (from 1.5% DD) instead of waiting for a 4.43% binary brake.
  const ddScale = dd <= 0.015 ? 1 : dd <= 0.03 ? 0.7 : dd <= 0.045 ? 0.5 : 0.35;
  const jumps48 = jumpSteps.get(a)!.filter((s) => step - s < 48).length;
  const jumpHit = jumps48 >= 3;
  const postJumpBlock = step - lastBigJump.get(a)! < 3;
  const bo = !postJumpBlock && F.r24 !== null && F.r24 > P.r24In * (chop ? 1.25 : 1) && F.r48 !== null && F.r48 > P.r48In &&
    F.r12 !== null && F.r12 > P.r12In && F.c > F.sma48 && F.dd48 > P.nearHigh && basketR24 > P.bOn && (basketR48 === null || basketR48 > P.b48On);
  const tryBuy = (sizePct: number): string => {
    const waiting = pending.filter((p) => p.side === "buy").reduce((s, p) => s + p.amount, 0n);
    const avail = cash - waiting;
    let pct = sizePct;
    let spend = (eq * BigInt(pct)) / 100n;
    while (pct >= 20 && spend > avail) { pct -= 1; spend = (eq * BigInt(pct)) / 100n; }
    if (pct < 20 || spend <= 0n) return hold;
    pending.push({ asset: a, side: "buy", amount: spend, step });
    lastBuy = step; tradesMade += 1;
    return JSON.stringify({ action: "buy", pct });
  };
  if (bo && rank >= 0 && rank < P.topn) {
    const strength = Math.min(1, basketR24 / P.bFull);
    // Round 4: size follows trend quality continuously via the basket efficiency
    // ratio (near 0 = directionless chop, near 1 = clean trend), and a valid
    // breakout sized just under the 20% minimum trade is bumped to 20 instead
    // of being silently skipped.
    const erMult = effRatio !== null ? Math.max(0.85, Math.min(1.2, 0.8 + 0.4 * effRatio)) : 1;
    let size = Math.round((P.sizeLo + (P.sizeHi - P.sizeLo) * strength) * ddScale * volScale * (chop ? 0.65 : 1) * erMult * (jumpHit ? 0.5 : 1));
    if (size >= 14 && size < 20) size = 20;
    return tryBuy(Math.min(size, Math.floor(cashFrac * 100) - 1));
  }
  if (dd <= 0.03 && npos === 0 && !jumpHit && (basketR48 === null || basketR48 > P.dipB48)) {
    const dip = F.dd96 < P.dip && F.r4 !== null && F.r4 > 0 && F.r12 !== null && F.r12 > 0 &&
      F.mom > P.dipMom && basketR24 > P.dipBasket && F.c > F.sma48 * 0.995;
    if (dip) return tryBuy(Math.min(Math.round(P.sizeDip * volScale), Math.floor(cashFrac * 100) - 1));
  }
  if (tradesMade === 0 && step >= P.fallbackStep && rank === 0 && F.r24 !== null && F.r24 > P.fallbackR24) {
    return tryBuy(Math.min(20, Math.floor(cashFrac * 100) - 1));
  }
  return hold;
}

function handleLine(line: string): void {
  const s = line.trim();
  if (!s) return;
  let out = JSON.stringify({ action: "hold" });
  try {
    const d = JSON.parse(s);
    if (typeof d.asset === "string" && UNI.includes(d.asset) && typeof d.t === "number") {
      const cd: Candle = { asset: d.asset, t: d.t, o: BigInt(d.open), h: BigInt(d.high), l: BigInt(d.low), c: BigInt(d.close) };
      if (cd.o > 0n && cd.c > 0n) out = decide(cd);
    }
  } catch { /* malformed input: hold */ }
  fs.writeSync(1, out + "\n");
}
let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buf += chunk;
  let i: number;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    handleLine(line);
  }
});
process.stdin.on("end", () => { if (buf.trim()) handleLine(buf); });
