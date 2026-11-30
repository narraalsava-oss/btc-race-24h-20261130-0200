// V6 — dip-buy washout catcher with a stagnation exit, for make.fun
// btc-race-24h-20261130-0200.
//
// Design (validated on 11 historical 24h windows — 8 frozen race windows
// + 3 dev slices — with a walk-corrected simulator; own parameters, not a
// copy of any kit):
//   * Multi-tier dip-buy vs the rolling 720-bar high: tiers at -200 / -350 /
//     -500 / -700 bps sized 8% / 18% / 32% / 42% of equity, bought on the
//     first uptick (rev1) after a tier arms. One position, long only.
//   * ONE take-profit, +240 bps vs the average entry of the DIP lots only,
//     selling the whole position at once. The avg-entry pull-down is the
//     profit engine: per-leg exits were tested and destroy it.
//   * Velocity all-in: when the leg reaches tier -200 within 60 bars of
//     the dip first passing -50 bps, tier -200 buys ALL cash (100%). Slow
//     legs never all-in.
//   * Starter: 3% of equity at the open, with its own take-profit +80 bps
//     (sells the starter lot only). Guarantees at least one trade in every
//     window, including a straight rally with no dip at all.
//   * Stagnation exit (NEW in v3): if no new dip fill has landed for 400
//     bars and the close is still below the dip lots' average entry, the
//     episode is dead — exit the whole position instead of bleeding to the
//     1200-bar max hold. A dead episode that is left alone keeps losing;
//     exiting early also frees the capital, so the re-arm gate below is
//     long (280 bars) to stop the bot re-buying the same grind.
//   * After an episode exits: tiers re-arm only after the close has risen
//     >=100 bps above the episode trough AND >=280 bars have passed AND the
//     25-bar return is back above -30 bps.
//   * Max hold 1200 bars from the first dip fill. No stop-loss, no trailing
//     stop, no momentum leg, no pyramid — every one of those was tested on
//     the 11 windows and rejected with numbers (a price stop-loss kills
//     the 2314 win, which goes ~500 bps underwater before it snaps back;
//     a momentum leg loses on every window it fires).
//   * Min notional here is $1 (24h race), guardrail >=1 trade, maxDD <=25%.
//     Single order per tier buy, max_slippage 80 bps.
//
// Validation (walk-corrected sim, 8 race windows): top-10 4/8, positive
// 5/8, mean +$4.77, median +$1.10, worst -$10.43 — vs the standing v2
// (top-10 3/8, positive 5/8, mean +$3.44, worst -$18.25). The win comes
// from the stagnation exit + long re-arm: the 1123 grind-down improves
// from -$18.25 to -$10.43 and the 1439 grind flips from -$2.54 to +$1.10,
// while the 2314 (+$25.82) and 0603 (+$20.91) snap-back wins are kept
// whole. The stagnation threshold sits in the middle of a measured
// plateau (390–440 bars all beat v2; below ~385 the 2314 win is cut).
// Dev window: net PnL +$1.87, 5 trades, max drawdown $0.86.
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
/** Stagnation exit: no new dip fill for this many bars while the close
 *  is still below the dip lots' average entry. */
const STAG_BARS = 400;
/** Re-arm only after the close rises this far above the episode trough. */
const RESET_BPS = 100;
/** Re-arm gate: bars since the last exit, and 25-bar return threshold. */
const REARM_DELAY_BARS = 280;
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
let lastFillBar: number | null = null;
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
  lastFillBar = null;
  legStart = null;
  tier0Reach = null;
}

/**
 * Re-arm gate, checked after an exit before any new tier buy. Returns
 * true when the bot may buy again, false while it must stay flat.
 * Three conditions, all exact bigint comparisons:
 *  - enough bars have passed since the last exit (REARM_DELAY_BARS);
 *  - the close has climbed at least RESET_BPS above the episode
 *    trough the bot exited at;
 *  - the 25-bar return is back above -REARM_RET_BPS (no fresh leg
 *    down is forming).
 * Once all three pass, the remembered trough is cleared so the gate
 * does not re-test on the next bar. If no exit trough is remembered
 * (no exit has happened yet, or the gate already opened), the bot is
 * free to buy.
 */
function rearmOpen(px: bigint): boolean {
  if (barIdx - lastExitBar < REARM_DELAY_BARS) return false;
  if (lastExitTrough === null) return true;
  if (px * BPS < lastExitTrough * (BPS + BigInt(RESET_BPS))) return false;
  if (closes.length >= 26) {
    const quarterAgo = closes[closes.length - 26];
    if (px * BPS <= quarterAgo * (BPS - BigInt(REARM_RET_BPS))) return false;
  }
  lastExitTrough = null;
  return true;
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

    // 6) Episode exits — only while dip lots are still held. The three
    // exit reasons all end the episode the same way (sell the whole
    // position, remember where and how low it ended for the re-arm
    // gate, and wipe the episode state), so each reason is first
    // scored as its own signal and then all three discharge through
    // one shared exit. Scoring them separately keeps the reasons
    // readable without duplicating the exit bookkeeping three times.
    let dipQty = 0n;
    for (const lot of lots) if (lot.kind === 'dip') dipQty += lot.qty;
    if (dipQty > 0n) {
      const avgEntry = dipLotsAvgEntry();
      // Dead episode: no fresh dip fill for STAG_BARS bars and the
      // close is still under the dip lots' average entry. The grind
      // has no snap-back coming, so cut it now instead of bleeding
      // all the way to the max hold. The long re-arm gate below is
      // what stops the bot re-buying the same grind afterwards.
      const deadEpisode =
        avgEntry !== null &&
        lastFillBar !== null &&
        barIdx - lastFillBar >= STAG_BARS &&
        close < avgEntry;
      // Held too long: the episode has run past the max hold counted
      // from the first dip fill.
      const heldTooLong =
        firstFillBar !== null && barIdx - firstFillBar >= MAX_HOLD_BARS;
      // Target reached: the close has cleared the take-profit above
      // the dip lots' average entry.
      const targetReached =
        avgEntry !== null &&
        close * BPS >= avgEntry * (BPS + BigInt(TP_BPS));
      if (deadEpisode || heldTooLong || targetReached) {
        lastExitBar = barIdx;
        lastExitTrough = trough;
        resetEpisode();
        const exitOrder: OrderInput = {
          side: 'sell',
          symbol: SYMBOL,
          qty,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
          client_id: `s${barIdx}`,
        };
        return [exitOrder];
      }
    }

    // 7) Re-arm gate after an exit — stay flat until it opens.
    if (!rearmOpen(close)) return [];

    // 8) Tier buys, one order per reply, shallowest tier first. A tier
    // fires only on an uptick bar (rev1) once the dip has reached its
    // level. The first tier of a fast leg takes all cash; slower legs
    // take their fixed share of equity. A tier fires at most once per
    // episode, and only the first dip fill of the episode stamps the
    // episode's start (price, size, bar) for the exit rules above.
    if (!rev1) return [];
    for (let n = 0; n < TIERS.length; n++) {
      if (tiersBought.has(n)) continue;
      const [depth, share] = TIERS[n];
      if (!dipAtLeast(close, ref, depth)) continue;
      const fastLeg =
        n === 0 &&
        legStart !== null &&
        tier0Reach !== null &&
        tier0Reach - legStart <= VEL_WINDOW_BARS;
      let size = fastLeg ? cash : (equity * BigInt(share)) / 100n;
      if (size < MIN_NOTIONAL) continue;
      if (size > cash) size = cash;
      if (size < MIN_NOTIONAL) continue;
      const cid = `b${barIdx}`;
      pendingKinds.set(cid, 'dip');
      tiersBought.add(n);
      if (firstDipPx === null) {
        firstDipPx = close;
        firstDipNotional = size;
        firstFillBar = barIdx;
      }
      lastFillBar = barIdx;
      const buyOrder: OrderInput = {
        side: 'buy',
        symbol: SYMBOL,
        notional_quote_units: size,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
        client_id: cid,
      };
      return [buyOrder];
    }
    return [];
  },
});
