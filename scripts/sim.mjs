// The platform's server decides what every round pays, so there is no RTP to verify here. What this
// checks is the client's half of the deal: for any stake and any multiple the server can return, the
// planner builds a fall whose score events add up to exactly the win.   npm run sim [rounds]
import { outcomeFor } from '../src/outcome.js';
import { planRound } from '../src/planner.js';
import { mulberry32 } from '../src/rng.js';

const rounds = +process.argv[2] || 20000;
const STAKES = [1, 10, 20, 100, 200, 500, 1000, 2500, 5000, 10000];
// Single Shot ladders (see the engine docs); the last entry is an approximate shape of "classic".
const LADDERS = [[0, 0.5, 1, 2, 5, 20], [0, 0.5, 1, 1.5, 2, 3], [0, 1, 2, 5, 20, 100], [0.2, 0.5, 1, 2, 5], [0, 0.25, 0.5, 0.8, 1, 1.2, 1.5, 2, 5, 10, 25, 49.98]];
const CLASSIC = [[0, 0.6], [0.5, 0.22], [1, 0.08], [2, 0.07], [5, 0.025], [20, 0.005]];
const rand = mulberry32(12345);
let fail = 0, secs = 0, nClassic = 0, dur = 0, maxDur = 0, hits = 0, deepest = 0;
const t0 = Date.now();
for (let i = 0; i < rounds; i++) {
  const stake = STAKES[Math.floor(rand() * STAKES.length)];
  let payout;
  const classic = i % 2 === 0;
  if (classic) { let r = rand(); payout = 20; for (const [m, p] of CLASSIC) { r -= p; if (r <= 0) { payout = m; break; } } }
  else { const l = LADDERS[Math.floor(rand() * LADDERS.length)]; payout = l[Math.floor(rand() * l.length)]; }
  const multiple = payout * (0.9 + rand() * 0.2);
  const win = Math.round(stake * multiple);
  const o = outcomeFor({ roundId: 'sim-' + i, stake, win });
  try {
    if (o.units !== win) throw new Error('outcome changed the win');
    const plan = planRound(o);
    const sum = plan.events.reduce((s, e) => s + e.value, 0);
    const clears = plan.events.filter((e) => e.type === 'clear').length;
    if (sum !== win || clears !== o.sections - 1 || plan.events.some((e) => e.value < 0 || !Number.isInteger(e.value))) throw new Error(`mismatch sum=${sum} win=${win} clears=${clears}`);
    if (win > 0 && plan.events.some((e) => ['hit', 'pass', 'clear'].includes(e.type) && e.value < 1)) throw new Error('scoring event worth 0');
    if (win === 0 && plan.events.some((e) => e.type === 'hit' || e.type === 'pass')) throw new Error('hit on a round that pays nothing');
    for (let k = 1; k < plan.events.length; k++) if (plan.events[k].t < plan.events[k - 1].t) throw new Error('events out of order');
    dur += plan.duration; maxDur = Math.max(maxDur, plan.duration); deepest = Math.max(deepest, o.sections);
    hits += plan.events.filter((e) => e.type === 'hit' || e.type === 'pass').length;
    if (classic) { secs += o.sections; nClassic++; }
  } catch (e) { fail++; if (fail < 6) console.log('FAIL', JSON.stringify({ stake, win, ...o }), e.message); }
}
console.log(`rounds: ${rounds}  (${((Date.now() - t0) / rounds).toFixed(2)} ms/plan)`);
console.log(`avg sections on a classic-shaped ladder: ${(secs / nClassic).toFixed(2)}   deepest: ${deepest}`);
console.log(`avg fall: ${(dur / rounds).toFixed(2)}s  longest: ${maxDur.toFixed(1)}s  avg scoring hits: ${(hits / rounds).toFixed(2)}`);
console.log(`planner failures: ${fail}`);
process.exit(fail ? 1 : 0);
