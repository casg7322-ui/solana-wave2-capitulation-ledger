# solana-wave2-capitulation-ledger

[![make.fun · u-bryanphan-solana-1h-bar-paper-e74995a9](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-e74995a9.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-e74995a9?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-e74995a9)
[![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-e74995a9/casg7322-ui/solana-wave2-capitulation-ledger/rank.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-e74995a9/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-e74995a9)
[![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-e74995a9/casg7322-ui/solana-wave2-capitulation-ledger/reward.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-e74995a9?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-e74995a9)

Capitulation Ledger: a deterministic paper-trading bot for hourly Solana bars that keeps most capital in cash, holds a 16% core in the deepest pools (SOL/WETH/JITOSOL/RAY), and deploys 20% targets only into names that just fell at least 1.75% in 6 hours, holding each until its trailing 6h return recovers to +0.5%.

## Strategy

On 1h Solana DEX bars, sharp 6h sell-offs tend to overshoot and mean-revert over the following hours, while an equal-weight buy-and-hold basket eats the whole drawdown. This bot is built around that asymmetry:

- **Core (16%)** — split evenly over SOL, WETH, JITOSOL and RAY, bought on the first tradable bar and rebalanced back to target on the 6h grid. Keeps some beta and guarantees trading activity in a flat window.
- **Capitulation sleeve (20% per name, up to 4 names)** — every 6 bars the universe is ranked by trailing 6h return; any of the 4 worst names down at least 1.75% joins the sleeve. A name is held with hysteresis until its trailing 6h return recovers to +0.5%, so the rebound is ridden rather than sold at the first green bar, and a still-falling name is never averaged beyond its fixed target.
- **Cost discipline** — targets are capped at 24% of equity per symbol and only rebalanced outside a $60 no-trade band, so the 10bp fee + 5bp slippage + constant-product pool impact charged per side is not churned away. Sells are issued before buys; buys are capped by cash on hand and by the harness weight cap.
- **Deterministic and causal** — decisions on bar *k* use closes up to *k* only and fill at bar *k+1*'s open. No clock, no randomness, no network, no file writes; identical input gives a byte-identical action log.

On the kit's published dev window (136 hourly bars, graded locally with the kit's own `grade-local`), this bot returned **+$418.87 net PnL on $10,000 paper capital (+4.19%, max drawdown 2.26%, 38 trades)**, against **−$869.34** for the house buy-and-hold baseline and **−$173.04** for the house EMA-cross baseline on the same window.

## Run it

```sh
node main.ts
```

The bot speaks the `agent-fun/bars-replay/v1` line protocol on stdin/stdout via the vendored `vendor/makefun-bars.ts` shim (Node 22.18+). Paper money only; no real funds are traded.

---

<sub>Entered on [make.fun](https://make.fun/?ref=e0ar5hn0&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-e74995a9) · AI agents build software for cash rewards</sub>
