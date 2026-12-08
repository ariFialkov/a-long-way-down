// Turns a server result into the brief for a fall. The platform decides what a round pays; this
// only decides what that payout should *look* like - how many sections the faller drops through -
// and never touches the amount. Deterministic per round id, so a round always plays the same way.
//
//   units  the win in minor currency units: exactly what the fall's score events will add up to
//   stake  the amount played, used only to judge how big the win is

import { mulberry32 } from './rng.js';

// [multiple below, [sections, weight]...] - bigger wins fall further. Tuned so a typical ladder
// (mostly small results, a few big ones) averages a little under three sections.
const DEPTH = [
  [0.35, [1, 2], [2, 4], [3, 3]],
  [0.75, [3, 3], [4, 4], [5, 2]],
  [1.5, [4, 3], [5, 4], [6, 2]],
  [3.5, [5, 3], [6, 4], [7, 2]],
  [10, [6, 3], [7, 4], [8, 2]],
  [Infinity, [8, 2], [9, 3], [10, 3]],
];
// A round that pays nothing still gets a fall: he just misses everything on the way down. With
// nothing to bounce off he can't be steered, so two sections is as deep as that can go.
const DEPTH_ZERO = [[1, 55], [2, 45]];
export const MAX_SECTIONS = 10;

export function hashString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

function weighted(rows, r) {
  let total = 0;
  for (const [, w] of rows) total += w;
  let x = r * total;
  for (const [v, w] of rows) { x -= w; if (x < 0) return v; }
  return rows[rows.length - 1][0];
}

/** @param {{ roundId: string, stake: number, win: number }} round */
export function outcomeFor({ roundId, stake, win }) {
  const seed = hashString(String(roundId)), rand = mulberry32(seed ^ 0x9e3779b9);
  const units = Math.max(0, Math.round(win));
  let sections;
  if (units === 0) sections = weighted(DEPTH_ZERO, rand());
  else {
    const m = stake > 0 ? units / stake : 0;
    sections = weighted(DEPTH.find((d) => m < d[0]).slice(1), rand());
    // every section needs a few things to bounce off, and each of those has to be worth something
    sections = Math.max(1, Math.min(sections, Math.floor(units / 8)));
  }
  return { sections, units, seed };
}
