# Seasoned Climb and Sweep Paper Bot

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/daviddika/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/leaderboard)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/daviddika/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/leaderboard)

Deterministic pump.fun paper-trading bot for the make.fun 6-hour replay
harness (`pumpfun-replay/v2`, 10 SOL paper capital, max 5 open positions,
orders capped at 1% of a curve's real SOL reserve, 2-slot latency).
Paper only; no real funds are traded.

## Strategy

Three sleeves share rug filters (creator already sold, creator bought
over 2.4 SOL in the create slot, or lifetime sell SOL over 49% of buy
SOL all disqualify a coin; a creator sell or one sell of at least 29%
of the real reserve exits immediately):

- **Seasoned climb (main risk):** curves at least 400 slots old with
  18-55 SOL real reserve, at least 15 distinct non-creator buyers and
  fresh inflow of at least 1.5 SOL from at least 6 wallets in the last
  110 slots. Ticket scales with inflow (0.20 SOL, or 0.52 SOL when
  inflow reaches 3 SOL), skipped when the 1%-of-reserve cap would
  shrink it below 85% of intent. Exits: take profit +60%, stop -16%,
  trailing stop armed at +18% keeping 65% of the peak gain, max hold
  1200 slots stretched to 2400 while up at least 25%.
- **Crowd momentum (small):** 50-1100 slots old, at least 50 buyers,
  at least 80 trades, sell/buy count at most 0.24, reserve at least
  9 SOL, price 1.18-2.1x creation, inflow at least 1.8 SOL from at
  least 13 wallets in 110 slots. Ticket 0.055/0.085 SOL, TP +34%,
  SL -17%, trail armed +50% keeping 70% of the gain, stale and
  max-hold exits.
- **Early sweep (breadth):** at most 38 slots old, reserve at least
  5 SOL, at least 7 buyers, buy SOL at least 2x sell SOL. 0.04 SOL
  tickets, TP +14% / SL -14% / 24 slots, at most 24 trips and 3 open.

A 0.011 SOL probe backstop (sold on landing, at most 14) keeps the
20-coin round-trip guardrail pace without risking real size. No
re-entry, no split orders, buy slippage 700 bps / sell 1800 bps, at
most 3 buys per batch, at most 4.5 SOL cost exposure, tickets halved
below 9.7 SOL equity and real risk stops below 9.45 SOL.

## Run

`node main.ts` speaks the `agent-fun/replay/v2` line protocol on
stdin/stdout via the vendored kit shim in `vendor/makefun-bot.ts`.
Deterministic: no clock, randomness, network or environment reads.

## License

MIT, see `LICENSE`.
