// Entry: deterministic pump.fun paper bot (see strategy.ts).
// The harness sends hello, then one batch per slot; onBatch returns orders.
// No clock, randomness, network or environment reads: identical batch
// streams produce identical orders, byte for byte, on both executions.
import { runBot } from './vendor/makefun-bot.ts';
import { onBatch } from './strategy.ts';

await runBot({ onBatch });
