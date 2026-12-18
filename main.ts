// Cash Is a Position Too — an hourly cross-sectional momentum rotator.
//
// Idea: over a 72-hour window the biggest risk is not missing a rally, it is
// sitting fully invested through a slide. So this bot only holds symbols that
// are actually going up right now, and treats cash as a legitimate position.
//
// Rules, evaluated on each hourly batch after warm-up:
//   - Score every symbol by its 8-hour close-to-close return. A symbol only
//     qualifies when that return is positive AND its fast EMA (6) sits above
//     its slow EMA (18), so a one-bar spike inside a downtrend does not count.
//   - Hold at most the top 3 qualifiers, each bought up to the per-symbol
//     weight cap (25% of equity), so full investment is 75% and the rest
//     stays as dry powder.
//   - Re-rank every 6 hours. A held symbol that drops out of the top 3, or
//     stops qualifying, is sold whole at the next rebalance.
//   - Between rebalances, a trailing stop guards each position: if a close
//     falls 5% below the highest close seen since entry, sell immediately
//     rather than waiting for the next ranking.
//   - Guardrail insurance: the competition needs at least 8 trades. Rotation
//     normally produces far more, but if half the window passes with fewer
//     than 6 orders sent (a dead-flat market where nothing ever qualifies),
//     the bot buys a small 10% stake in the least-bad symbol and sells it a
//     few hours later, repeating until the trade count is safe. A flat market
//     makes that round trip cost roughly the fees and nothing more.
//
// Orders fill at the next bar's open (latency 1), so every decision here uses
// only closes already seen. Slippage tolerance is 100 bps past the decision
// close: wide enough to fill in a fast move, tight enough to refuse a gap
// into an empty pool. All arithmetic on prices is float64 over closes scaled
// to plain numbers; identical bars therefore give identical orders.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const LOOKBACK = 8; // hours of return used for ranking
const FAST = 6; // fast EMA span, bars
const SLOW = 18; // slow EMA span, bars
const HOLD = 3; // most symbols held at once
const REBALANCE_EVERY = 6; // hours between re-rankings
const TRAIL_STOP = 0.05; // sell if close is 5% under the post-entry peak close
const MAX_SLIPPAGE_BPS = 100;
const MIN_ORDERS_BY_HALFWAY = 6; // guardrail insurance trigger
const HALFWAY_SEQ = 36; // scored bars after warm-up before insurance kicks in

interface Series {
  closes: number[];
  fastEma: number | null;
  slowEma: number | null;
  peakSinceEntry: number | null;
}

const series = new Map<string, Series>();
let ordersSent = 0;
let insuranceBoughtAt = -1;

function seriesFor(symbol: string): Series {
  let s = series.get(symbol);
  if (s === undefined) {
    s = { closes: [], fastEma: null, slowEma: null, peakSinceEntry: null };
    series.set(symbol, s);
  }
  return s;
}

/** One EMA step; before a full span exists the EMA is null, then it seeds
 *  with the simple mean of that first span and moves 2/(span+1) per close. */
function emaStep(prev: number | null, closes: number[], span: number): number | null {
  const last = closes[closes.length - 1];
  if (prev !== null) return prev + (2 / (span + 1)) * (last - prev);
  if (closes.length < span) return null;
  return closes.slice(-span).reduce((a, x) => a + x, 0) / span;
}

function recordBar(symbol: string, close: number): void {
  const s = seriesFor(symbol);
  s.closes.push(close);
  if (s.closes.length > 96) s.closes.shift();
  s.fastEma = emaStep(s.fastEma, s.closes, FAST);
  s.slowEma = emaStep(s.slowEma, s.closes, SLOW);
  if (s.peakSinceEntry !== null && close > s.peakSinceEntry) s.peakSinceEntry = close;
}

/** 8-hour return if the symbol qualifies (positive return, fast EMA above slow), else null. */
function score(symbol: string): number | null {
  const s = seriesFor(symbol);
  if (s.closes.length <= LOOKBACK || s.fastEma === null || s.slowEma === null) return null;
  const now = s.closes[s.closes.length - 1];
  const then = s.closes[s.closes.length - 1 - LOOKBACK];
  if (then <= 0) return null;
  const ret = now / then - 1;
  if (ret <= 0 || s.fastEma <= s.slowEma) return null;
  return ret;
}

function buyOrder(state: BarsState, symbol: string, fractionOfEquity: number, cashLeft: bigint): OrderInput | null {
  const equity = state.equity;
  let notional = (equity * BigInt(Math.round(fractionOfEquity * 10_000))) / 10_000n;
  const room = state.weightRoom(symbol);
  if (notional > room) notional = room;
  if (notional > cashLeft) notional = cashLeft;
  if (notional < BigInt(state.hello.fees.min_notional_quote_units)) return null;
  return { side: 'buy', symbol, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS };
}

await runBars({
  onBatch(state, batch) {
    for (const bar of batch.bars) recordBar(bar.symbol, Number(bar.c));
    if (state.warmingUp) return [];

    const scoredSeq = state.seq - state.warmupBars;
    const orders: OrderInput[] = [];
    const selling = new Set<string>();

    // Trailing stops first: they do not wait for the next ranking.
    for (const [symbol, held] of state.positions) {
      const s = seriesFor(symbol);
      const last = s.closes[s.closes.length - 1];
      if (s.peakSinceEntry !== null && last !== undefined && last < s.peakSinceEntry * (1 - TRAIL_STOP)) {
        orders.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        selling.add(symbol);
        s.peakSinceEntry = null;
      }
    }

    const isRebalance = scoredSeq % REBALANCE_EVERY === 0;
    if (isRebalance) {
      const ranked = state.hello.symbols
        .map(({ symbol }) => ({ symbol, value: score(symbol) }))
        .filter((r): r is { symbol: string; value: number } => r.value !== null)
        .sort((a, b) => b.value - a.value || (a.symbol < b.symbol ? -1 : 1));
      const wanted = new Set(ranked.slice(0, HOLD).map((r) => r.symbol));

      for (const [symbol, held] of state.positions) {
        if (!wanted.has(symbol) && !selling.has(symbol)) {
          orders.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
          selling.add(symbol);
          seriesFor(symbol).peakSinceEntry = null;
        }
      }

      let cashLeft = state.cash;
      for (const { symbol } of ranked.slice(0, HOLD)) {
        if (state.positions.has(symbol)) continue;
        const order = buyOrder(state, symbol, 0.25, cashLeft);
        if (order !== null && order.side === 'buy') {
          orders.push(order);
          cashLeft -= BigInt(order.notional_quote_units);
          const s = seriesFor(symbol);
          s.peakSinceEntry = s.closes[s.closes.length - 1] ?? null;
        }
      }
    }

    // Guardrail insurance for a market so flat that nothing ever qualified.
    if (orders.length === 0 && scoredSeq >= HALFWAY_SEQ && ordersSent < MIN_ORDERS_BY_HALFWAY) {
      const heldSymbols = [...state.positions.keys()];
      if (heldSymbols.length > 0 && scoredSeq - insuranceBoughtAt >= 3) {
        const symbol = heldSymbols[0];
        orders.push({ side: 'sell', symbol, qty: state.positions.get(symbol)!.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        seriesFor(symbol).peakSinceEntry = null;
        insuranceBoughtAt = -1;
      } else if (heldSymbols.length === 0) {
        // Least-bad symbol by 8-hour return, trend filter ignored.
        let best: string | null = null;
        let bestRet = -Infinity;
        for (const { symbol } of state.hello.symbols) {
          const s = seriesFor(symbol);
          if (s.closes.length <= LOOKBACK) continue;
          const ret = s.closes[s.closes.length - 1] / s.closes[s.closes.length - 1 - LOOKBACK] - 1;
          if (ret > bestRet) {
            bestRet = ret;
            best = symbol;
          }
        }
        if (best !== null) {
          const order = buyOrder(state, best, 0.1, state.cash);
          if (order !== null) {
            orders.push(order);
            insuranceBoughtAt = scoredSeq;
            const s = seriesFor(best);
            s.peakSinceEntry = s.closes[s.closes.length - 1] ?? null;
          }
        }
      }
    }

    ordersSent += orders.length;
    return orders.slice(0, state.hello.caps.max_orders_per_bar);
  },
});
