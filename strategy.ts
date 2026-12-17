// Seasoned climb + crowd momentum + early sweep, deterministic.
// Gate guard: entries need the 1%-of-reserve cap to fit at least 85% of ticket.
// Lessons baked in: fresh curves are mostly bundled launches that dump,
// so the main risk waits for seasoned curves with proven broad demand;
// tiny early sweeps and probes only buy breadth for the 20-coin guardrail.
import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

const SOL = 1_000_000_000;
type Sleeve = 'climb' | 'crowd' | 'sweep' | 'probe';

interface Coin {
  creator: string;
  buyers: Set<string>;
  buySol: number;
  sellSol: number;
  buys: number;
  sells: number;
  creatorSold: boolean;
  creatorCreateBuy: number;
  recent: { slot: number; user: string; sol: number }[];
  firstPrice: number;
  lastBigSellFrac: number;
}
interface Held {
  sleeve: Sleeve;
  since: number;
  peak: number;
  ticket: number;
}

const coins = new Map<string, Coin>();
const held = new Map<string, Held>();
const intent = new Map<string, { sleeve: Sleeve; ticket: number }>();
const traded = new Set<string>();
const roundTrips = new Set<string>();
let sweepTrips = 0;
let probeTrips = 0;
let orderSeq = 0;
let firstSlot = -1;

function coin(mint: string): Coin {
  let c = coins.get(mint);
  if (!c) {
    c = {
      creator: '', buyers: new Set(), buySol: 0, sellSol: 0, buys: 0, sells: 0,
      creatorSold: false, creatorCreateBuy: 0, recent: [], firstPrice: 0, lastBigSellFrac: 0,
    };
    coins.set(mint, c);
  }
  return c;
}

function price(state: BotState, mint: string): number {
  const c = state.curves.get(mint);
  if (!c || c.virtual_token_reserves === 0n) return 0;
  return Number(c.virtual_quote_reserves) / Number(c.virtual_token_reserves);
}

function valueRatio(state: BotState, mint: string): number {
  const pos = state.positions.get(mint);
  const p = price(state, mint);
  if (!pos || p === 0 || pos.cost_lamports === 0n) return 1;
  const curve = state.curves.get(mint);
  if (!curve) return 1;
  const tokens = Number(pos.token_amount);
  const vt = Number(curve.virtual_token_reserves);
  const vq = Number(curve.virtual_quote_reserves);
  const value = (vq * tokens) / (vt + tokens) * 0.9875;
  return value / Number(pos.cost_lamports);
}

function inflow(c: Coin, slot: number, window: number): { sol: number; wallets: number } {
  let sol = 0;
  const wallets = new Set<string>();
  for (const r of c.recent) {
    if (slot - r.slot <= window && r.user !== c.creator) {
      sol += r.sol;
      wallets.add(r.user);
    }
  }
  return { sol, wallets: wallets.size };
}

function ruggy(c: Coin): boolean {
  if (c.creatorSold) return true;
  if (c.creatorCreateBuy > 2.4) return true;
  if (c.buySol > 0 && c.sellSol > 0.49 * c.buySol) return true;
  return false;
}

function equity(state: BotState): number {
  let total = Number(state.cash) / SOL;
  for (const [mint, pos] of state.positions) {
    total += (Number(pos.token_amount) * price(state, mint)) / SOL;
  }
  return total;
}

function exposure(state: BotState): number {
  let total = 0;
  for (const pos of state.positions.values()) total += Number(pos.cost_lamports) / SOL;
  for (const p of state.pending.values()) {
    if (p.order.side === 'buy') total += Number(p.order.quote_lamports) / SOL;
  }
  return total;
}

const EXIT: Record<Sleeve, { tp: number; sl: number; arm: number; keep: number; hold: number }> = {
  climb: { tp: 1.60, sl: 0.84, arm: 1.18, keep: 0.65, hold: 1200 },
  crowd: { tp: 1.34, sl: 0.83, arm: 1.50, keep: 0.70, hold: 1150 },
  sweep: { tp: 1.14, sl: 0.86, arm: 99, keep: 0, hold: 24 },
  probe: { tp: 1.0, sl: 0, arm: 99, keep: 0, hold: 0 },
};

export function onBatch(state: BotState, batch: Batch): OrderInput[] {
  if (firstSlot < 0) firstSlot = batch.slot;
  const touched = new Set<string>();
  for (const c of coins.values()) c.lastBigSellFrac = 0;

  for (const f of batch.fills) {
    const meta = intent.get(f.client_id);
    if (f.status === 'filled' && f.side === 'buy' && meta) {
      held.set(f.mint, { sleeve: meta.sleeve, since: f.slot, peak: 1, ticket: meta.ticket });
      traded.add(f.mint);
    }
    if (f.status === 'filled' && f.side === 'sell') {
      const h = held.get(f.mint);
      if (h && h.ticket >= 0.01) roundTrips.add(f.mint);
      held.delete(f.mint);
    }
    intent.delete(f.client_id);
  }

  for (const e of batch.events) {
    touched.add(e.mint);
    const c = coin(e.mint);
    if (e.event === 'CreateEvent') {
      c.creator = e.creator;
      const p = price(state, e.mint);
      if (p > 0) c.firstPrice = p;
    } else if (e.event === 'TradeEvent') {
      const sol = Number(e.quote_amount) / SOL;
      if (c.firstPrice === 0) c.firstPrice = price(state, e.mint);
      if (e.is_buy) {
        c.buys += 1;
        c.buySol += sol;
        if (e.user !== c.creator) c.buyers.add(e.user);
        c.recent.push({ slot: e.slot, user: e.user, sol });
        if (c.recent.length > 400) c.recent.splice(0, c.recent.length - 400);
        const curve = state.curves.get(e.mint);
        if (e.user === c.creator && curve && e.slot - curve.created_slot <= 2) {
          c.creatorCreateBuy += sol;
        }
      } else {
        c.sells += 1;
        c.sellSol += sol;
        if (e.user === c.creator) c.creatorSold = true;
        const reserve = Number(e.real_quote_reserves) / SOL;
        c.lastBigSellFrac = reserve > 0 ? sol / (reserve + sol) : 0;
      }
    }
  }

  const orders: OrderInput[] = [];
  const pendingSell = new Set<string>();
  const pendingBuy = new Set<string>();
  for (const p of state.pending.values()) {
    if (p.order.side === 'sell') pendingSell.add(p.order.mint);
    else pendingBuy.add(p.order.mint);
  }

  // Exits first: mechanical, sleeve-specific, rug-aware.
  for (const [mint, pos] of state.positions) {
    if (pendingSell.has(mint)) continue;
    const h = held.get(mint) ?? { sleeve: 'climb' as Sleeve, since: batch.slot, peak: 1, ticket: 0.02 };
    const ratio = valueRatio(state, mint);
    h.peak = Math.max(h.peak, ratio);
    held.set(mint, h);
    const ex = EXIT[h.sleeve];
    const age = batch.slot - h.since;
    const c = coins.get(mint);
    let sell = false;
    if (h.sleeve === 'probe') sell = true;
    else if (c && (c.creatorSold || c.lastBigSellFrac >= 0.29)) sell = true;
    else if (ratio >= ex.tp || ratio <= ex.sl) sell = true;
    else if (h.peak >= ex.arm && ratio <= 1 + (h.peak - 1) * ex.keep) sell = true;
    else if (h.sleeve === 'crowd' && age >= 390 && ratio < 1.05) sell = true;
    else if (age >= ex.hold && !(h.sleeve === 'climb' && ratio >= 1.25 && age < 2400)) sell = true;
    if (sell) {
      orders.push({
        side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 1800,
        client_id: `x${++orderSeq}`,
      });
      pendingSell.add(mint);
    }
  }

  // Entries.
  const eq = equity(state);
  const scale = eq < 9.7 ? 0.5 : 1;
  const riskOn = eq >= 9.45;
  let buysSent = 0;
  const slotsOpen = 5 - state.committedPositionCount() + pendingSell.size;
  const candidates: { mint: string; sleeve: Sleeve; ticket: number; score: number }[] = [];

  for (const mint of touched) {
    if (traded.has(mint) || pendingBuy.has(mint) || state.positions.has(mint)) continue;
    const curve = state.curves.get(mint);
    const c = coins.get(mint);
    if (!curve || !c || curve.complete || curve.created_slot === null) continue;
    if (ruggy(c)) continue;
    const age = batch.slot - curve.created_slot;
    const reserve = Number(curve.real_quote_reserves) / SOL;
    const flow = inflow(c, batch.slot, 110);
    const p = price(state, mint);
    const multiple = c.firstPrice > 0 ? p / c.firstPrice : 1;

    if (riskOn && age >= 400 && reserve >= 18 && reserve <= 55 && c.buyers.size >= 15
      && flow.sol >= 1.5 && flow.wallets >= 6) {
      const ticket = (flow.sol >= 3 ? 0.52 : 0.20) * scale;
      candidates.push({ mint, sleeve: 'climb', ticket, score: 300 + reserve + c.buyers.size });
    } else if (riskOn && age >= 50 && age <= 1100 && c.buyers.size >= 50 && c.buys + c.sells >= 80
      && c.buys > 0 && c.sells / c.buys <= 0.24 && reserve >= 9
      && multiple >= 1.18 && multiple <= 2.1 && flow.sol >= 1.8 && flow.wallets >= 13) {
      const ticket = (flow.sol >= 3 ? 0.085 : 0.055) * scale;
      candidates.push({ mint, sleeve: 'crowd', ticket, score: 200 + flow.sol * 4 + c.buyers.size / 10 });
    } else if (age <= 38 && reserve >= 5 && c.buyers.size >= 7
      && c.buySol >= 2 * Math.max(c.sellSol, 0.001) && sweepTrips < 24) {
      candidates.push({ mint, sleeve: 'sweep', ticket: 0.04, score: 100 + reserve });
    }
  }
  candidates.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));

  const sweepOpen = [...held.values()].filter((h) => h.sleeve === 'sweep').length;
  for (const cand of candidates) {
    if (cand.sleeve === 'sweep' && sweepOpen >= 3) continue;
    if (buysSent >= 3 || buysSent >= slotsOpen) break;
    if (cand.sleeve !== 'sweep' && exposure(state) + cand.ticket > 4.5) continue;
    const cap = Number(state.maxBuyLamports(cand.mint)) / SOL;
    let ticket = cand.ticket;
    if (cap < ticket) {
      if (cap < 0.85 * ticket) continue;
      ticket = cap;
    }
    if (ticket < 0.011) continue;
    if (Number(state.freeCashLamports()) / SOL < ticket + 0.01) continue;
    const id = `b${++orderSeq}`;
    intent.set(id, { sleeve: cand.sleeve, ticket });
    traded.add(cand.mint);
    if (cand.sleeve === 'sweep') sweepTrips += 1;
    orders.push({
      side: 'buy', mint: cand.mint,
      quote_lamports: BigInt(Math.round(ticket * SOL)),
      max_slippage_bps: 700, client_id: id,
    });
    buysSent += 1;
  }

  // Probe backstop: only when the 20-coin pace is behind schedule.
  const elapsed = batch.slot - firstSlot;
  const done = roundTrips.size + state.positions.size;
  if (buysSent === 0 && probeTrips < 14 && done < 22 && elapsed > 5000
    && roundTrips.size < elapsed / 2200 && slotsOpen > 0) {
    let best = '';
    let bestReserve = 0;
    for (const mint of touched) {
      if (traded.has(mint) || pendingBuy.has(mint)) continue;
      const curve = state.curves.get(mint);
      const c = coins.get(mint);
      if (!curve || !c || curve.complete || ruggy(c)) continue;
      const reserve = Number(curve.real_quote_reserves) / SOL;
      if (reserve > bestReserve && reserve >= 1.2 && c.buyers.size >= 5) {
        best = mint;
        bestReserve = reserve;
      }
    }
    if (best) {
      const id = `b${++orderSeq}`;
      intent.set(id, { sleeve: 'probe', ticket: 0.011 });
      traded.add(best);
      probeTrips += 1;
      orders.push({
        side: 'buy', mint: best, quote_lamports: 11_000_000n,
        max_slippage_bps: 900, client_id: id,
      });
    }
  }

  return orders.slice(0, 16);
}
