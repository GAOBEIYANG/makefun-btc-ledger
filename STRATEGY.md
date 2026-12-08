# Strategy — slow breakout, wide trailing stop

## The idea

Only own an asset while it is making fresh 12-hour highs. The rest of the
time sit in BTC. The score is final BTC × (1 − worst drawdown), so the bot
is built to lose as little as possible in bad markets and to take a real
position only once a trend is already established.

## Rules (per asset: ETH, SOL, RAY, each independent)

- **Entry — 48-candle breakout.** When a 15-minute candle closes above the
  highest close of the previous 48 candles (12 hours), buy **50% of total
  holdings**. No entry in the first 48 candles: there is no lookback yet.
- **Exit — trailing stop or breakdown.** Sell **100%** when the close falls
  more than **5%** below the highest close since entry, or when the close
  falls below the lowest close of the previous 48 candles.
- **Otherwise hold.** No re-entry until a fresh 48-candle high prints.

## Why 50%

A buy is rejected when its spend exceeds the free BTC balance, and buys fill
in line order (ETH, SOL, RAY). At 50% the first two assets fill and the
third waits for a later signal — the intended concentration. At 60%+ only
the first asset would ever fill; at 33% all three fill but smaller. 50%
scored best on the practice window across both size and stop sweeps.

## Why so few trades

The one-candle momentum baseline trades 440 times on the practice window
and scores 0.62 BTC: every round trip pays 0.3% each way and every whipsaw
adds drawdown, which multiplies the final result down. This bot trades 8
times on the same window.

## Measured on the practice window (2026-12-01 → 2026-12-04, 288 steps)

| Bot | Score (BTC) | Final BTC | Worst drawdown | Trades |
| --- | --- | --- | --- | --- |
| Hold (never trade) | 1.000 | 1.000 | 0.00% | 0 |
| Momentum baseline | 0.621 | 0.788 | 21.20% | 440 |
| **This bot** | **1.026** | **1.061** | **3.33%** | **8** |
| Buy-and-hold 33% each | 1.054 | 1.081 | 2.45% | 3 |

Buy-and-hold scores higher on this window only because the window happened
to trend up the whole second half. On the same window played in reverse (a
down-trend stress test) buy-and-hold falls to 0.82 BTC while this bot keeps
0.96 BTC — the breakout filter plus the 5% stop is what protects the
downside, and that protection is worth more than the upside given up,
because the final window's direction is unknown.

## Determinism

All price comparisons are exact integer (BigInt) comparisons on the
protocol's decimal strings. No floats, no randomness, no clock, no network.
The two graded runs decide identically.

## What it does not do

No leverage, no shorting, no cross-asset signals, no fitting to individual
candles. The three parameters (48 candles, 50%, 5%) were picked from a
coarse sweep where neighbouring values score within a few percent of each
other, not from a sharp optimum.
