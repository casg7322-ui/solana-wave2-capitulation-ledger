// Capitulation Ledger — a deterministic paper-trading bot for make.fun's
// solana-bars-1h template (bars-replay/v1, 1h bars, 72h forward window).
//
// Idea: on hourly Solana DEX bars, sharp 6h sell-offs in the liquid majors
// and large memecoins tend to overshoot; the following hours mean-revert
// more often than they continue, while a fully-invested equal-weight basket
// (the house buy-and-hold baseline) eats the whole drawdown. So this bot
// keeps most capital in cash, holds a small always-on core in the deepest
// pools, and only deploys serious size into names that have just capitulated
// — then leaves once the rebound is underway instead of round-tripping it.
//
// Rules (all causal: a decision on bar k uses closes up to k only, fills at
// bar k+1's open under the harness's fee/slippage/impact model):
//   * Core: 16% of equity, split evenly over SOL, WETH, JITOSOL, RAY (the
//     deepest / single-hop pools), bought on the first tradable bar. This
//     keeps some beta, guarantees the minimum-trades guardrail is reachable
//     even in a flat window, and rebalances back to target on the grid.
//   * Capitulation sleeve: every 6 bars, rank the universe by trailing 6h
//     return. Any of the 4 worst names down at least 1.75% over 6h joins the
//     sleeve at a 20%-of-equity target. A sleeve name is held (hysteresis)
//     until its trailing 6h return recovers to +0.5% or better — the rebound
//     is ridden, not sold at the first green bar, and a name that keeps
//     falling is not averaged into beyond its fixed target.
//   * Targets are capped at 24% of equity per symbol (under the 25% cap),
//     rebalanced only outside a $60 no-trade band so fees and pool impact
//     (10bp fee + 5bp slippage + constant-product impact per side) are not
//     churned away. Sells are issued before buys and buys are capped by cash
//     on hand, since a sell's proceeds cannot fund a same-reply buy.
//   * No clock, no randomness, no network, no file writes: identical input
//     produces a byte-identical action log, as the harness requires.

import { runBars, type OrderInput } from './vendor/makefun-bars.ts';

const CORE = ['SOL', 'WETH', 'JITOSOL', 'RAY'] as const;
const CORE_WEIGHT = 0.16; // total core weight, split evenly over CORE
// Per-name core weight (4% at the current 16%/4 names). Named explicitly
// because the same figure is used both to seed the core on bar 0 and as
// the standing rebalance target, and the two must never drift apart:
// a core name that also joins the sleeve targets 4% + 20% = 24%, exactly
// MAX_TARGET_WEIGHT, so the cap below binds only as a safety net.
const CORE_PER_NAME_WEIGHT = CORE_WEIGHT / CORE.length;
const SLEEVE_WEIGHT = 0.20; // target weight per capitulation name
const SLEEVE_MAX_NAMES = 4;
const LOOKBACK = 6; // hours for the capitulation signal
const GRID = 6; // rebalance every 6 bars
const ENTRY_DROP = -0.0175; // 6h return at or below this = capitulation
const EXIT_RECOVERY = 0.005; // leave once trailing 6h return reaches this
const MAX_TARGET_WEIGHT = 0.24;
const BAND_MICRO = 60_000_000n; // $60 no-trade band (quote units, 6dp)
const MIN_BUY_MICRO = 5_000_000n; // $5, safely above the $1 minimum notional
const MAX_SLIPPAGE_BPS = 400;

const closes = new Map<string, number[]>(); // symbol -> close by tradable seq
const sleeve = new Set<string>();

function recordCloses(state: { latest: Map<string, { c: string }> }, t: number): void {
  for (const [symbol, bar] of state.latest) {
    let series = closes.get(symbol);
    if (series === undefined) {
      series = [];
      closes.set(symbol, series);
    }
    // Guard against a non-positive or non-finite close: one bad print
    // would poison every trailing return that spans it (a spurious
    // -100% "capitulation", then a spurious recovery exit), so fall
    // back to the last known close for that bar instead. On clean
    // data this never triggers and behaviour is unchanged.
    const parsed = Number(bar.c);
    const lastKnown = series.length > 0 ? series[series.length - 1]! : parsed;
    const close = Number.isFinite(parsed) && parsed > 0 ? parsed : lastKnown;
    // Fill any gap with the last known close so indices stay aligned to seq.
    while (series.length < t) series.push(series.length > 0 ? series[series.length - 1]! : close);
    series[t] = close;
  }
}

function trailingReturn(symbol: string, t: number): number | null {
  const series = closes.get(symbol);
  if (series === undefined || t - LOOKBACK < 0) return null;
  const then = series[t - LOOKBACK];
  const now = series[t];
  if (then === undefined || now === undefined || then <= 0) return null;
  return now / then - 1;
}

await runBars({
  onBatch(state) {
    if (state.warmingUp) return [];
    const t = state.seq - state.warmupBars;
    recordCloses(state, t);
    const equity = state.equity;
    if (equity <= 0n) return [];

    // First tradable bar: establish the core.
    if (t === 0) {
      const perName = BigInt(Math.floor(CORE_PER_NAME_WEIGHT * Number(equity)));
      const orders: OrderInput[] = [];
      let budget = state.cash;
      for (const symbol of CORE) {
        if (!state.latest.has(symbol)) continue;
        const spend = perName < budget ? perName : budget;
        if (spend < MIN_BUY_MICRO) continue;
        budget -= spend;
        orders.push({ side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS });
      }
      return orders;
    }

    if (t < LOOKBACK || t % GRID !== 0) return [];

    // Rank the universe by trailing 6h return; ties break by symbol name so
    // the decision is fully deterministic.
    const ranked: { symbol: string; ret: number }[] = [];
    for (const symbol of state.symbols.keys()) {
      const ret = trailingReturn(symbol, t);
      if (ret !== null) ranked.push({ symbol, ret });
    }
    ranked.sort((a, b) => (a.ret - b.ret) || (a.symbol < b.symbol ? -1 : 1));

    for (const { symbol, ret } of ranked.slice(0, SLEEVE_MAX_NAMES)) {
      if (ret <= ENTRY_DROP) sleeve.add(symbol);
    }
    for (const symbol of [...sleeve]) {
      const ret = trailingReturn(symbol, t);
      if (ret === null || ret >= EXIT_RECOVERY) sleeve.delete(symbol);
    }

    // Target notionals per symbol.
    const targets = new Map<string, bigint>();
    const addTarget = (symbol: string, weight: number): void => {
      const add = BigInt(Math.floor(weight * Number(equity)));
      targets.set(symbol, (targets.get(symbol) ?? 0n) + add);
    };
    for (const symbol of CORE) if (state.symbols.has(symbol)) addTarget(symbol, CORE_PER_NAME_WEIGHT);
    for (const symbol of sleeve) addTarget(symbol, SLEEVE_WEIGHT);
    const cap = BigInt(Math.floor(MAX_TARGET_WEIGHT * Number(equity)));
    for (const [symbol, target] of targets) if (target > cap) targets.set(symbol, cap);

    const symbols = [...state.symbols.keys()].sort();
    const heldValue = (symbol: string): bigint => {
      const pos = state.positions.get(symbol);
      return pos === undefined ? 0n : state.value(symbol, pos.qty);
    };

    const orders: OrderInput[] = [];
    // Sells first: trim or exit anything above target by more than the band.
    for (const symbol of symbols) {
      const pos = state.positions.get(symbol);
      if (pos === undefined || pos.qty <= 0n) continue;
      const held = heldValue(symbol);
      const target = targets.get(symbol) ?? 0n;
      if (held <= target + BAND_MICRO || held <= 0n) continue;
      const excess = held - target;
      // Sell the excess fraction of the position (all of it when target is 0).
      const qty = target === 0n ? pos.qty : (pos.qty * excess) / held;
      if (qty <= 0n) continue;
      orders.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
    }
    // Then buys, capped by cash on hand and by the per-symbol weight room.
    let budget = state.cash;
    for (const symbol of symbols) {
      const target = targets.get(symbol) ?? 0n;
      const held = heldValue(symbol);
      if (target <= held + BAND_MICRO) continue;
      let spend = target - held;
      const room = state.weightRoom(symbol);
      if (spend > room) spend = room;
      if (spend > budget) spend = budget;
      if (spend < MIN_BUY_MICRO) continue;
      budget -= spend;
      orders.push({ side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS });
    }
    return orders.slice(0, state.hello.caps.max_orders_per_bar);
  },
});
