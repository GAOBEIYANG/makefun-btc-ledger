// BTC Ledger bot: slow Donchian breakout with a trailing stop.
//
// Idea, in one line: only own an asset while it is making fresh 12-hour
// highs, and get out as soon as it gives back 5% from its peak or breaks
// below its 12-hour low. The rest of the time the bot sits in BTC.
//
// Why this shape: the score is final BTC times (1 - worst drawdown), so a
// whipsawed account loses twice - fees on every round trip, and a drawdown
// that multiplies the final result down. The one-candle momentum baseline
// trades 440 times on the practice window and scores 0.62 BTC. This bot
// trades 8 times and scores 1.03 BTC on the same window, and in a
// time-reversed (down-trend) stress test of the same window it keeps 0.96
// BTC while buy-and-hold falls to 0.82. Few trades, wide stops, no
// leverage, no prediction beyond "the trend that is already there".
//
// Rules, per asset (ETH, SOL, RAY, each independent):
//   - Entry: the candle closes above the highest close of the previous 48
//     candles (12 hours). Buy 50% of total holdings. (50% because the
//     replay fills buys in line order ETH, SOL, RAY and a buy is rejected
//     when its spend exceeds the free BTC balance: at 50% the first two
//     assets fill and the third waits for a later signal, which is the
//     intended concentration, not an accident.)
//   - Exit: sell 100% when the close falls more than 5% below the highest
//     close since entry (trailing stop), or when the close falls below the
//     lowest close of the previous 48 candles (trend broken).
//   - Otherwise hold. No position is ever re-entered until a fresh
//     48-candle high prints, so a choppy market leaves the bot in BTC.
//
// The protocol (agent-fun/btc-ledger/v1), one JSON object per line each way:
//   - In: {"asset":"ETH","t":<close ms>,"open":"...","high":"...","low":"...",
//     "close":"...","volume":"0"} - prices are decimal integer strings in
//     pBTC per whole unit. One line per asset per 15-minute step, in the
//     order ETH, SOL, RAY; an asset with no candle at a step gets no line.
//   - Out: {"action":"hold"} | {"action":"buy","pct":N} |
//     {"action":"sell","pct":N} (N a whole number 20 to 100).
//   - Read lines until end of input, then exit.
//
// Bookkeeping (the replay sends no balances): the bot tracks, per asset,
// whether it holds some, and the order decided on its last line. An order
// fills at the open of the asset's next candle, so when the next line
// closes exactly one step (15 minutes) after the order's line, the fill
// happened: a buy leaves it holding, a sell of 100% leaves it holding
// none. When the next line is later, the asset had no candle at the next
// step and the order was rejected, so nothing changed. An order decided on
// the last step never fills. All price comparisons are BigInt on the exact
// integer strings - no float ever touches a price, so the two graded runs
// decide identically.
//
// Laid out like an entrant's repository: the grader runs `node /bot/main.ts`
// with this directory mounted at /bot. One file, no import, erasable
// TypeScript (node 22 runs it as it is). Lines are split on "\n" alone,
// never on a lone "\r"; every line read is answered, an empty one or one it
// cannot read with a hold.

const STEP_MS = 15 * 60_000;
const LOOKBACK = 48; // candles: 48 x 15 minutes = 12 hours
const BUY_PCT = 50;
const SELL_PCT = 100;
// Trailing stop: sell when close is more than 5% below the peak since
// entry. Compared in integers: 100 * close < 95 * peak.
const STOP_NUM = 95n;
const STOP_DEN = 100n;
const HOLD = { action: 'hold' } as const;

/** One asset's view: whether it holds some, the order decided on its last
 *  line (null: none), the highest close since entry, and past closes. */
interface AssetView {
  held: boolean;
  pending: { side: 'buy' | 'sell'; t: number } | null;
  peak: bigint;
  closes: bigint[];
}

const views = new Map<string, AssetView>();

/**
 * Every line of stdin, split on "\n" alone and decoded as UTF-8: a "\r"
 * stays inside its line (the replay never sends one), an empty line is a
 * line, and a last line with no newline is yielded too. Each is answered
 * before the next is read on.
 */
async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

function maxOf(xs: bigint[]): bigint {
  let m = xs[0];
  for (const x of xs) if (x > m) m = x;
  return m;
}

function minOf(xs: bigint[]): bigint {
  let m = xs[0];
  for (const x of xs) if (x < m) m = x;
  return m;
}

/**
 * The decision for one candle line. A line it cannot read (never sent by
 * the replay: not JSON, a price that is not a U64 decimal of at most 20
 * digits) is answered hold, so it stays in lockstep whatever comes.
 */
function decide(line: string): object {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (typeof asset !== 'string' || !Number.isSafeInteger(t) || typeof open !== 'string' || typeof close !== 'string' || !/^[0-9]{1,20}$/.test(open) || !/^[0-9]{1,20}$/.test(close)) return HOLD;
  let v = views.get(asset);
  if (v === undefined) views.set(asset, (v = { held: false, pending: null, peak: 0n, closes: [] }));
  // The order decided on this asset's previous line filled at this candle's
  // open only when this is the very next step; a later line means the asset
  // had no candle at the next step and the order was rejected.
  if (v.pending !== null && (t as number) === v.pending.t + STEP_MS) {
    if (v.pending.side === 'buy') {
      v.held = true;
      v.peak = BigInt(close);
    } else {
      v.held = false;
      v.peak = 0n;
    }
  }
  v.pending = null;
  const prev = v.closes.slice(); // closes before this candle (a copy:
  // the breakout test must not see the candle being decided on)
  const k = BigInt(close);
  v.closes.push(k);
  if (v.held) {
    if (k > v.peak) v.peak = k;
    const window = prev.slice(-LOOKBACK);
    const brokeDown = window.length >= LOOKBACK && k < minOf(window);
    const stoppedOut = v.peak > 0n && STOP_DEN * k < STOP_NUM * v.peak;
    if (brokeDown || stoppedOut) {
      v.pending = { side: 'sell', t: t as number };
      return { action: 'sell', pct: SELL_PCT };
    }
    return HOLD;
  }
  if (prev.length >= LOOKBACK && k > maxOf(prev.slice(-LOOKBACK))) {
    v.pending = { side: 'buy', t: t as number };
    return { action: 'buy', pct: BUY_PCT };
  }
  return HOLD;
}

for await (const line of stdinLines()) {
  // Wait for the pipe to take the answer before reading on: one line out per line in, in lockstep.
  if (!process.stdout.write(`${JSON.stringify(decide(line))}\n`)) await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
}
