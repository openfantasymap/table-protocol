// Downtime activities: from a declaration to a resolution, by the system model's catalogue
// (SPEC.md, "Activities"). A resolution is `roll` (dice read into outcome bands), `fixed` (no
// dice: costs and time) or `master` (the master decides, from the group's own book).
//
// Effect templates in a model may say `$character`, `$party`, `$holding` for targets, and
// `=<expression>` for numbers: + - * / ( ), floor(), ceil(), min(), max(), and the variables
// $roll (the read value), $param.<name> (the declaration's parameters).
import { seededRoll, rollSeed, parseDice, readRoll } from './dice.js';

// ---------------------------------------------------------------------------------------------
// A tiny arithmetic evaluator (no eval)

const FUNCS = { floor: Math.floor, ceil: Math.ceil, min: Math.min, max: Math.max, abs: Math.abs };

export function evaluate(expr, vars) {
  const toks = String(expr).match(/\$[a-z][a-z0-9_.]*|[a-z]+|\d+(\.\d+)?|[-+*/(),]/gi) || [];
  const joined = toks.join('');
  if (joined !== String(expr).replace(/\s+/g, '')) throw new Error(`bad expression "${expr}"`);
  let i = 0;
  const peek = () => toks[i];
  const next = () => toks[i++];
  const value = (name) => {
    const x = name === '$roll' ? vars.roll : name.startsWith('$param.') ? Number(vars.param?.[name.slice(7)]) : undefined;
    if (typeof x !== 'number' || Number.isNaN(x)) throw new Error(`no number for ${name}`);
    return x;
  };
  function atom() {
    const t = next();
    if (t === '-') return -atom();
    if (t === '(') { const v = sum(); if (next() !== ')') throw new Error('missing )'); return v; }
    if (/^\d/.test(t)) return Number(t);
    if (t?.startsWith('$')) return value(t);
    if (FUNCS[t]) {
      if (next() !== '(') throw new Error(`${t} needs (`);
      const args = [sum()];
      while (peek() === ',') { next(); args.push(sum()); }
      if (next() !== ')') throw new Error('missing )');
      return FUNCS[t](...args);
    }
    throw new Error(`unexpected "${t}" in "${expr}"`);
  }
  function prod() {
    let v = atom();
    while (peek() === '*' || peek() === '/') v = next() === '*' ? v * atom() : v / atom();
    return v;
  }
  function sum() {
    let v = prod();
    while (peek() === '+' || peek() === '-') v = next() === '+' ? v + prod() : v - prod();
    return v;
  }
  const v = sum();
  if (i !== toks.length) throw new Error(`trailing "${toks.slice(i).join('')}" in "${expr}"`);
  return v;
}

function instantiate(t, ctx) {
  if (typeof t === 'string') {
    if (t === '$character') return { character: ctx.character };
    if (t === '$party') return { party: true };
    if (t === '$holding') return { holding: ctx.holding };
    if (t.startsWith('=')) return evaluate(t.slice(1), ctx);
    return t.replace(/\{=([^}]+)\}/g, (_, x) => String(evaluate(x, ctx))).replace(/\$\{param\.([a-z0-9_-]+)\}/gi, (_, k) => String(ctx.param[k] ?? ''));
  }
  if (Array.isArray(t)) return t.map((x) => instantiate(x, ctx));
  if (t && typeof t === 'object') return Object.fromEntries(Object.entries(t).map(([k, v]) => [k, instantiate(v, ctx)]));
  return t;
}

/** The activity of a declaration in the model's catalogue (or the group's own, `extra`). */
export function activityOf(model, id, extra = []) {
  const a = [...model.activities, ...extra].find((x) => x.id === id);
  if (!a) throw new Error(`no activity ${id} in model ${model.id}`);
  return a;
}

/** The parameters of a declaration, with the activity's defaults. */
export function paramsOf(activity, declare) {
  const p = {};
  for (const [k, d] of Object.entries(activity.params || {})) if (d.default !== undefined) p[k] = d.default;
  return { ...p, ...(declare.params || {}) };
}

/**
 * A resolution body for a declaration. `anchor`: the hash of the entry that fixes the dice (the
 * accept of a proposed declaration, or the declaration itself when the master committed it).
 * `declared`: physical dice results, instead of seeded ones. `outcome`/`effects`: for `master`.
 */
export function resolveDeclaration(model, declareEntry, { anchor = null, declared = null, outcome = null, effects = null, extra = [] } = {}) {
  const d = declareEntry.body;
  const a = activityOf(model, d.activity, extra);
  const param = paramsOf(a, d);
  const ctx = { character: d.character, holding: d.holding, param, roll: 0 };
  const r = a.resolve;
  let roll = null;
  let out = outcome;
  if (r.kind === 'roll') {
    const dice = instantiate(r.dice, ctx);
    parseDice(dice);
    if (declared) {
      roll = { mode: 'declared', dice, results: declared, read: r.read || 'sum' };
      Object.assign(roll, readRoll(dice, declared, r.read || 'sum', r.target ? Number(instantiate(r.target, ctx)) : null));
    } else {
      if (!anchor) throw new Error('a seeded roll needs the anchor entry hash');
      roll = seededRoll(rollSeed(anchor, declareEntry.id), dice, r.read || 'sum', r.target ? Number(instantiate(r.target, ctx)) : null);
    }
    ctx.roll = roll.value;
    const band = r.bands.find((b) => (b.critical ? roll.critical === true : (b.min === undefined || roll.value >= b.min) && (b.max === undefined || roll.value <= b.max)));
    out = band ? band.outcome : 'none';
  } else if (r.kind === 'fixed') {
    out = 'done';
  } else if (!out) {
    throw new Error(`activity ${a.id} is resolved by the master: give an outcome`);
  }
  const fx = effects || [...(r.effects?.['*'] || []), ...(r.effects?.[out] || [])].map((t) => instantiate(t, ctx));
  return { declare: declareEntry.id, ...(roll ? { roll } : {}), outcome: out, effects: fx };
}

// ---------------------------------------------------------------------------------------------
// Suggestions from a transcript

/**
 * Drafts downtime declarations from transcript segments: a segment by a seated speaker whose text
 * has an activity's cue words. A deliberately simple matcher; a smarter one (an LLM in the GM
 * backend) emits the same transcript.suggest bodies. Returns transcript.suggest bodies.
 */
export function suggestDowntime(model, segments, ctx) {
  const out = [];
  for (const s of segments) {
    const seat = s.speaker.seat;
    if (!seat) continue;
    const text = s.text.toLowerCase();
    let best = null;
    for (const a of model.activities) {
      const hits = (a.cues || []).filter((c) => text.includes(c.toLowerCase())).length;
      if (hits && (!best || hits > best.hits)) best = { a, hits };
    }
    if (!best) continue;
    const character = s.speaker.character || ctx.seats.find((x) => x.seat === seat)?.character?.id;
    if (!character) continue;
    out.push({
      session: s.session,
      segments: [s.segment],
      for: `seat:${seat}`,
      draft: { type: 'downtime.declare', mode: 'propose', body: { seat, character, activity: best.a.id, label: best.a.label, text: s.text.slice(0, 400) } },
      confidence: Math.min(0.95, 0.5 + 0.15 * best.hits),
      why: `"${(best.a.cues || []).filter((c) => text.includes(c.toLowerCase())).join('", "')}" in what ${s.speaker.label} said`,
    });
  }
  return out;
}
