// Fade-the-drop BTC bot for make.fun btc-race-24h-20261130-0200.
//
// Idea (measured on the kit's dev window, 1,440 one-minute cbBTC/USDC bars):
// the pool is thin, so prices move in sharp jumps and then partially revert.
// After a sharp 5-bar drop the next 15-60 minutes bounce on average
// (+15 to +30 bps), while chasing jumps upward loses: a 5-bar rise is
// followed by a fade, not continuation. So this bot only buys sharp dips
// and rides the recovery with a take-profit and a trailing stop.
//
// Entry: flat and the latest close is more than 0.3% below the close
// 5 bars ago -> buy $500 of CBBTC (half the $1,000 paper capital, so one
// bad fill can never sink the account and the round-trip impact stays
// small: ~8 bps on a ~$600k-deep pool instead of ~16 bps at full size).
// Exit, whichever comes first:
//   take profit +1.2% from the entry close,
//   stop loss -0.5% from the entry close,
//   trailing stop -0.6% from the highest close since entry,
//   time stop after 120 bars held.
// Everything still held at the end is flattened by the harness.
//
// All decisions use exact integer (bigint) comparisons on closes, no
// floats, no wall clock, no environment, no randomness: the same hello
// and the same batch stream always produce the same orders, bar by bar.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
/** A 5-bar drop of more than 0.3%: close * 1000 < close5Ago * 997. */
const DROP_NUM = 997n;
const DROP_DEN = 1000n;
/** $500 per entry, in micro-USDC (quote units). */
const BUY_USDC = 500_000_000n;
/** Max slippage vs the latest close: 200 bps. One-minute gaps never
 *  come close to this on the dev window (largest 1-minute move ~1%),
 *  so fills are effectively never rejected for slippage, while a freak
 *  open more than 2% away from the close we decided on cannot fill. */
const MAX_SLIPPAGE_BPS = 200;
/** Take profit +1.2%: close * 1000 >= entry * 1012. */
const TP_NUM = 1012n;
/** Stop loss -0.5%: close * 1000 <= entry * 995. */
const SL_NUM = 995n;
/** Trailing stop -0.6% from the peak close: close * 1000 <= peak * 994. */
const TRAIL_NUM = 994n;
/** Time stop: sell after 120 bars held. */
const MAX_HOLD_BARS = 120;

/** Latest close per batch, keyed by the bar's close time (ms). Keying by
 *  time instead of by batch index keeps the 5-minute lookback exact even
 *  if a minute ever has no bar: the comparison is always against the
 *  close from exactly 5 minutes earlier, or no trade when it is absent. */
const closesByTime = new Map<number, bigint>();
const FIVE_MIN_MS = 5 * 60 * 1000;
/** Entry close of the open position, null while flat. */
let entry: bigint | null = null;
/** Highest close seen since entry. */
let peak: bigint | null = null;
/** Bars held since entry. */
let heldBars = 0;

/** True when the close fell more than 0.3% over the last 5 minutes. */
function sharpDrop(t: number, now: bigint): boolean {
  const then = closesByTime.get(t - FIVE_MIN_MS);
  if (then === undefined) return false;
  return now * DROP_DEN < then * DROP_NUM;
}

await runBars({
  onBatch(state: BarsState): OrderInput[] {
    const close = state.close(SYMBOL);
    if (close !== null) closesByTime.set(state.t, close);
    const held = state.positions.get(SYMBOL);

    if (held !== undefined && close !== null && entry !== null && peak !== null) {
      heldBars += 1;
      if (close > peak) peak = close;
      const takeProfit = close * 1000n >= entry * TP_NUM;
      const stopLoss = close * 1000n <= entry * SL_NUM;
      const trailing = close * 1000n <= peak * TRAIL_NUM;
      const timedOut = heldBars >= MAX_HOLD_BARS;
      if (takeProfit || stopLoss || trailing || timedOut) {
        entry = null;
        peak = null;
        heldBars = 0;
        return [{ side: 'sell', symbol: SYMBOL, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
      return [];
    }

    if (state.warmingUp || close === null) return [];
    if (sharpDrop(state.t, close)) {
      const amount = state.cash < BUY_USDC ? state.cash : BUY_USDC;
      if (amount < BigInt(state.hello.fees.min_notional_quote_units)) return [];
      entry = close;
      peak = close;
      heldBars = 0;
      return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_BPS }];
    }
    return [];
  },
});
