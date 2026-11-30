// V5-C1 — dip-buy washout catcher for make.fun btc-race-24h-20261130-0200.
//
// Design (validated on 7 historical 24h race windows + this dev window
// with a walk-corrected simulator; own parameters, not a copy of any kit):
//   * Multi-tier dip-buy vs the rolling 720-bar high: tiers at -200 / -350 /
//     -500 / -700 bps sized 8% / 18% / 32% / 42% of equity, bought on the
//     first uptick (rev1) after a tier arms. One position, long only.
//   * ONE take-profit, +240 bps vs the average entry of the DIP lots only,
//     selling the whole position at once. The avg-entry pull-down is the
//     profit engine: per-leg exits were tested and destroy it.
//   * Velocity all-in: when the leg reaches tier -200 within 60 bars of
//     the dip first passing -50 bps, tier -200 buys ALL cash (100%). Slow
//     legs never all-in (that rule lost $14.10 on its first live leg).
//   * Starter: 3% of equity at the open, with its own take-profit +80 bps
//     (sells the starter lot only). Guarantees at least one trade in every
//     window, including a straight rally with no dip at all.
//   * After an episode exits: tiers re-arm only after the close has risen
//     >=100 bps above the episode trough AND >=90 bars have passed AND the
//     25-bar return is back above -30 bps.
//   * Max hold 1200 bars from the first dip fill. No stop-loss, no trailing
//     stop, no grind guard, no momentum leg, no pyramid — every one of those
//     was tested on the 8 historical windows and rejected with numbers.
//   * Min notional here is $1 (24h race), guardrail >=1 trade, maxDD <=25%.
//     Single order per tier buy, max_slippage 80 bps.
//
// All decisions use exact integer (bigint) comparisons on closes, no
// floats, no wall clock, no environment, no randomness: the same hello and
// the same batch stream always produce the same orders, bar by bar.

import { runBars, type BarsState, type Batch, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const BPS = 10_000n;
/** $1 in micro-USDC: the minimum buy / partial-sell notional. */
const MIN_NOTIONAL = 1_000_000n;
/** 10^7: raw price units per micro-USDC of one satoshi. */
const PRICE_DIV = 10_000_000n;
/** Max slippage vs the latest close, in bps. */
const MAX_SLIPPAGE_BPS = 80;
/** Rolling-high lookback, in bars. */
const REF_BARS = 720;
/** Tiers: [dip in bps vs rolling high, size in % of equity]. */
const TIERS: Array<readonly [number, number]> = [
  [200, 8],
  [350, 18],
  [500, 32],
  [700, 42],
];
/** Single take-profit vs the dip lots' average entry, in bps. */
const TP_BPS = 240;
/** Max bars held from the first dip fill. */
const MAX_HOLD_BARS = 1200;
/** Re-arm only after the close rises this far above the episode trough. */
const RESET_BPS = 100;
/** Re-arm gate: bars since the last exit, and 25-bar return threshold. */
const REARM_DELAY_BARS = 90;
const REARM_RET_BPS = 30;
/** A leg is FAST when tier -200 is reached within this many bars of the
 *  dip first passing -50 bps; fast legs all-in at tier -200. */
const VEL_WINDOW_BARS = 60;
/** Starter at the open: % of equity, and its own take-profit in bps. */
const STARTER_PCT = 3;
const STARTER_TP_BPS = 80;

type LotKind = 'starter' | 'dip';
interface Lot {
  qty: bigint;
  px: bigint;
  kind: LotKind;
}

/** Closes received, in arrival order (only batches with a CBBTC bar). */
const closes: bigint[] = [];
/** Batch counter, counting only batches that carried a CBBTC bar. */
let barIdx = -1;
/** Lots currently held, in fill order (FIFO). */
const lots: Lot[] = [];
/** client_id -> kind, for buy orders sent and not yet filled/rejected. */
const pendingKinds = new Map<string, LotKind>();

/* Episode state. */
const tiersBought = new Set<number>();
let trough: bigint | null = null;
let firstDipPx: bigint | null = null;
let firstDipNotional = 0n;
let firstFillBar: number | null = null;
let legStart: number | null = null;
let tier0Reach: number | null = null;
let lastExitBar = -1_000_000_000;
let lastExitTrough: bigint | null = null;
let starterTpDone = false;
let starterBought = false;

/** True when the dip vs the rolling high is at least `x` bps down:
 *  close * 10000 <= ref * (10000 - x). Exact bigint comparison, no
 *  rounding at the threshold. */
function dipAtLeast(close: bigint, ref: bigint, x: number): boolean {
  return close * BPS <= ref * (BPS - BigInt(x));
}

function dipLotsAvgEntry(): bigint | null {
  let totQ = 0n;
  let totC = 0n;
  for (const lot of lots) {
    if (lot.kind === 'dip') {
      totQ += lot.qty;
      totC += lot.qty * lot.px;
    }
  }
  return totQ === 0n ? null : totC / totQ;
}

function resetEpisode(): void {
  tiersBought.clear();
  trough = null;
  firstDipPx = null;
  firstDipNotional = 0n;
  firstFillBar = null;
  legStart = null;
  tier0Reach = null;
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    // 1) Fold in this batch's fills first, so lot tracking stays exact.
    for (const fill of batch.fills) {
      if (fill.symbol !== SYMBOL) continue;
      if (fill.side === 'buy') {
        if (fill.status === 'filled') {
          const kind = pendingKinds.get(fill.client_id) ?? 'dip';
          pendingKinds.delete(fill.client_id);
          lots.push({ qty: BigInt(fill.qty), px: BigInt(fill.price), kind });
        } else {
          pendingKinds.delete(fill.client_id);
        }
      } else if (fill.side === 'sell' && fill.status === 'filled') {
        let left = BigInt(fill.qty);
        while (left > 0n && lots.length > 0) {
          const take = lots[0].qty < left ? lots[0].qty : left;
          lots[0].qty -= take;
          left -= take;
          if (lots[0].qty === 0n) lots.shift();
        }
      }
    }

    // 2) Only batches carrying a CBBTC bar advance the strategy. A batch
    // with no bar for the symbol leaves history untouched.
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    const close = BigInt(bar.c);
    // Guard: a zero (or negative) close is a recorder artifact, not a
    // price — one historical slice (1111[4] bar 160) carries exactly this.
    // A 0 close would arm every tier (0 <= ref * (10000 - x) is always
    // true), pin the episode trough at 0, and poison the leg/velocity
    // timing. Ignoring the bar keeps history, barIdx and all derived
    // state clean; fills folded above are real and stay folded.
    if (close <= 0n) return [];
    closes.push(close);
    barIdx += 1;

    const held = state.positions.get(SYMBOL);
    const qty = held === undefined ? 0n : held.qty;
    const cash = state.cash;
    const equity = cash + (qty * close) / PRICE_DIV;

    // 3) Starter at the open (first bar): 3% of equity.
    if (!starterBought && barIdx === 0 && STARTER_PCT > 0) {
      const amt = (equity * BigInt(STARTER_PCT)) / 100n;
      if (amt >= MIN_NOTIONAL) {
        const id = `b${barIdx}`;
        pendingKinds.set(id, 'starter');
        starterBought = true;
        return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: amt, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id }];
      }
    }

    // 4) Starter's own take-profit: sell the starter lot only.
    let starterQty = 0n;
    let starterPx: bigint | null = null;
    for (const lot of lots) {
      if (lot.kind === 'starter') {
        starterQty += lot.qty;
        if (starterPx === null) starterPx = lot.px;
      }
    }
    if (starterQty > 0n && starterPx !== null && !starterTpDone) {
      if (close * BPS >= starterPx * (BPS + BigInt(STARTER_TP_BPS))) {
        starterTpDone = true;
        return [{ side: 'sell', symbol: SYMBOL, qty: starterQty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `s${barIdx}` }];
      }
    }

    // 5) Rolling high, dip, and leg tracking.
    const lo = Math.max(0, closes.length - REF_BARS);
    let ref = closes[lo];
    for (let k = lo + 1; k < closes.length; k++) {
      if (closes[k] > ref) ref = closes[k];
    }
    const rev1 = closes.length >= 2 && close > closes[closes.length - 2];
    if (dipAtLeast(close, ref, 50) && legStart === null) {
      legStart = barIdx;
      trough = close;
    }
    if (legStart !== null && (trough === null || close < trough)) trough = close;
    if (tier0Reach === null && dipAtLeast(close, ref, TIERS[0][0])) tier0Reach = barIdx;

    // 6) Episode exits (only while dip lots are held).
    const dipQty = lots.reduce((s, lot) => (lot.kind === 'dip' ? s + lot.qty : s), 0n);
    if (dipQty > 0n) {
      if (firstFillBar !== null && barIdx - firstFillBar >= MAX_HOLD_BARS) {
        lastExitBar = barIdx;
        lastExitTrough = trough;
        resetEpisode();
        return [{ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `s${barIdx}` }];
      }
      const avgEntry = dipLotsAvgEntry();
      if (avgEntry !== null && close * BPS >= avgEntry * (BPS + BigInt(TP_BPS))) {
        lastExitBar = barIdx;
        lastExitTrough = trough;
        resetEpisode();
        return [{ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `s${barIdx}` }];
      }
    }

    // 7) Re-arm gates after an exit.
    if (barIdx - lastExitBar < REARM_DELAY_BARS) return [];
    if (lastExitTrough !== null) {
      if (close * BPS < lastExitTrough * (BPS + BigInt(RESET_BPS))) return [];
      if (closes.length >= 26) {
        const c25 = closes[closes.length - 26];
        if (close * BPS <= c25 * (BPS - BigInt(REARM_RET_BPS))) return [];
      }
      lastExitTrough = null;
    }

    // 8) Tier buys, one order per reply, shallowest first.
    if (!rev1) return [];
    for (let ti = 0; ti < TIERS.length; ti++) {
      if (tiersBought.has(ti)) continue;
      const [tdip, tsize] = TIERS[ti];
      if (!dipAtLeast(close, ref, tdip)) continue;
      const fast =
        ti === 0 &&
        legStart !== null &&
        tier0Reach !== null &&
        tier0Reach - legStart <= VEL_WINDOW_BARS;
      let amt = fast ? cash : (equity * BigInt(tsize)) / 100n;
      if (amt < MIN_NOTIONAL) continue;
      if (amt > cash) amt = cash;
      if (amt < MIN_NOTIONAL) continue;
      const id = `b${barIdx}`;
      pendingKinds.set(id, 'dip');
      tiersBought.add(ti);
      if (firstDipPx === null) {
        firstDipPx = close;
        firstDipNotional = amt;
        firstFillBar = barIdx;
      }
      return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: amt, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id }];
    }
    return [];
  },
});
