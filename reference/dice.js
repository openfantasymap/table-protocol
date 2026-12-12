// Dice. A seeded roll can be recomputed by anyone from its seed, so "the rules resolve" needs no
// trust: the seed comes from the log (SPEC.md, "Dice"), the generator is the one GlassBox games
// use (mulberry32, vendor/glassbox/rng.js).
import { seedFrom, rand } from './vendor/glassbox/rng.js';
import { sha256 } from './canonical.js';

const DICE = /^(\d{1,2})d(\d{1,3})([+-]\d{1,3})?$/;

export function parseDice(s) {
  const m = DICE.exec(String(s));
  if (!m) throw new Error(`bad dice "${s}"`);
  return { n: Number(m[1]), sides: Number(m[2]), mod: Number(m[3] || 0) };
}

/** The seed of a roll: from the hash of the entry that fixes it and the entry it resolves. */
export const rollSeed = (anchorHash, ref) => sha256(`tabula-roll|${anchorHash}|${ref}`);

/** Reads results: highest, lowest, sum, fitd (critical on two sixes; 0d is two dice, lowest), successes. */
export function readRoll(dice, results, read = 'sum', target = null) {
  const { n, mod } = parseDice(dice);
  switch (read) {
    case 'highest': return { value: Math.max(...results) + mod };
    case 'lowest': return { value: Math.min(...results) + mod };
    case 'fitd': {
      if (n === 0) return { value: Math.min(...results), critical: false };
      const sixes = results.filter((x) => x === 6).length;
      return { value: Math.max(...results), critical: sixes >= 2 };
    }
    case 'successes': return { value: results.filter((x) => x <= target).length };
    default: return { value: results.reduce((a, b) => a + b, 0) + mod };
  }
}

/** A seeded roll, as the `roll` object of a message. */
export function seededRoll(seed, dice, read = 'sum', target = null) {
  const { n, sides } = parseDice(dice);
  const st = { rng: seedFrom(seed) };
  const count = read === 'fitd' && n === 0 ? 2 : n;
  const results = Array.from({ length: count }, () => 1 + Math.floor(rand(st) * sides));
  const r = readRoll(dice, results, read, target);
  return { mode: 'seeded', dice, results, seed, read, ...(target !== null ? { target } : {}), value: r.value, ...(r.critical !== undefined ? { critical: r.critical } : {}) };
}

/** Whether a roll's results are what its seed gives (declared rolls are taken as declared). */
export function checkRoll(roll) {
  if (roll.mode !== 'seeded') return true;
  const again = seededRoll(roll.seed, roll.dice, roll.read || 'sum', roll.target ?? null);
  return JSON.stringify(again.results) === JSON.stringify(roll.results);
}
