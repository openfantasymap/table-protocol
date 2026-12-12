// The `tabula-glassbox/1` holding engine: a small, generic holding (a lair, a ship, a stronghold)
// whose economy is a GlassBox rules package. It is what the reference library runs for the
// holdings the system models ship; OpenBastion (`openbastion/1`) is a richer engine of the same
// kind, run by OpenBastion itself (integrations/openbastion.md).
//
// A holding is its first state and its orders, like an OpenBastion bastion: the engine is pure
// and has no randomness, so every client that replays the same orders and time gets the same
// fingerprint (SPEC.md, "Holdings").
//
// Package (models/<model>/holdings/<id>.json):
//   { id, version, engine: 'tabula-glassbox/1', licence, tick: '<calendar unit>',
//     resources: [{ id, label, item?: '<catalogue id>' }],   // the holding's stores (GlassBox globals)
//     start: { resource: amount },
//     parts: [{ id, label, build: { resource: cost }, base?: '<unit kind>',
//               orders: [{ id, label, unit: '<unit kind>' }] }],
//     rules: '<file>.gbx' (rulesText once loaded) }
// Places: the yard (0), then one place per part in the order they were built, all next to the
// yard. Units: each part's order unit (or its base unit while idle). Account 0 is the stores.
import { Rules, compile, newState, addUnit, step } from './vendor/glassbox/glassbox.js';
import { fingerprint } from './vendor/glassbox/fingerprint.js';
import { clone } from './canonical.js';

export const ENGINE = 'tabula-glassbox/1';

export class OrderError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const fail = (code, m) => { throw new OrderError(code, m); };

const compiledCache = new WeakMap();
/** The package's GlassBox rules, compiled once. */
export function rulesOf(pkg) {
  let r = compiledCache.get(pkg);
  if (r) return r;
  r = new Rules();
  for (const res of pkg.resources) r.declareResource(res.id, 'global');
  for (const p of pkg.parts) {
    if (p.base) r.declareUnit(p.base, p.label);
    for (const o of p.orders || []) r.declareUnit(o.unit, o.label);
  }
  if (pkg.rulesText === undefined) throw new Error(`package ${pkg.id}: rules not loaded`);
  compile(r, pkg.rules || `${pkg.id}.gbx`, pkg.rulesText);
  compiledCache.set(pkg, r);
  return r;
}

/** A new holding from its holding.attach body. */
export function createHolding(pkg, attach) {
  const rules = rulesOf(pkg);
  const gb = newState(rules, 1, 1);
  const st = { engine: ENGINE, package: { id: pkg.id, version: pkg.version }, id: attach.id, seed: attach.init.seed, tick: 0, nextId: 1, parts: [], gb, orders: 0 };
  for (const [res, v] of Object.entries({ ...(pkg.start || {}), ...(attach.init.stores || {}) })) setStore(rules, st, res, v);
  return st;
}

const resIndex = (rules, id) => {
  const i = rules.resource(id);
  if (i === null) fail('resource', `no resource ${id} in this holding`);
  return i;
};

export function stores(pkg, st) {
  const rules = rulesOf(pkg);
  return Object.fromEntries(pkg.resources.map((r) => [r.id, round(st.gb.accounts[0][resIndex(rules, r.id)] || 0)]));
}
const round = (x) => Math.round(x * 1e6) / 1e6;

function setStore(rules, st, id, v) { st.gb.accounts[0][resIndex(rules, id)] = v; }

/** Adds (or takes, when negative) an amount of a store; refuses to go below zero. */
export function adjustStore(pkg, st, id, delta) {
  const rules = rulesOf(pkg);
  const i = resIndex(rules, id);
  const now = st.gb.accounts[0][i] || 0;
  if (now + delta < -1e-9) fail('stock', `not enough ${id}: ${round(now)} held, ${-delta} wanted`);
  st.gb.accounts[0][i] = Math.max(0, now + delta);
}

/** The store that keeps an item (by catalogue id), or the resource itself. */
export function storeFor(pkg, q) {
  if (q.kind === 'resource') return q.id;
  const r = pkg.resources.find((x) => x.item === q.id || (q.kind === 'currency' && x.currency === q.id));
  if (!r) fail('stock', `this holding keeps no ${q.name || q.id}`);
  return r.id;
}

function placeUnit(pkg, st, part) {
  const rules = rulesOf(pkg);
  const def = pkg.parts.find((p) => p.id === part.part);
  const kind = part.order ? def.orders.find((o) => o.id === part.order).unit : def.base;
  if (part.unit !== null && part.unit !== undefined) st.gb.units[part.unit].alive = false;
  part.unit = null;
  if (!kind) return;
  part.unit = addUnit(rules, st.gb, rules.unit(kind), part.place, 0);
}

/**
 * Applies an order (a holding.order body's `order`): { op: 'build', part }, { op: 'order', slot,
 * order }, { op: 'idle', slot }. Returns lines for the log; throws OrderError (nothing changed).
 */
export function applyOrder(pkg, st, order) {
  const back = clone(st);
  try {
    const lines = run(pkg, st, order);
    st.orders += 1;
    return lines;
  } catch (e) {
    for (const k of Object.keys(st)) delete st[k];
    Object.assign(st, back);
    throw e;
  }
}

function run(pkg, st, order) {
  switch (order.op) {
    case 'build': {
      const def = pkg.parts.find((p) => p.id === order.part) || fail('part', `no part ${order.part}`);
      for (const [res, cost] of Object.entries(def.build || {})) adjustStore(pkg, st, res, -cost);
      const slot = `p${st.nextId++}`;
      const part = { slot, part: def.id, place: st.parts.length + 1, order: null, unit: null };
      st.parts.push(part);
      placeUnit(pkg, st, part);
      return [{ t: 'built', slot, part: def.id }];
    }
    case 'order':
    case 'idle': {
      const part = st.parts.find((p) => p.slot === order.slot) || fail('slot', `no slot ${order.slot}`);
      const def = pkg.parts.find((p) => p.id === part.part);
      if (order.op === 'order' && !def.orders.some((o) => o.id === order.order)) fail('order', `a ${def.id} cannot ${order.order}`);
      part.order = order.op === 'order' ? order.order : null;
      placeUnit(pkg, st, part);
      return [{ t: 'ordered', slot: part.slot, order: part.order }];
    }
    default:
      return fail('op', `unknown order ${order.op}`);
  }
}

function graphOf(st) {
  const n = st.parts.length + 1;
  const g = Array.from({ length: n }, () => []);
  for (let i = 1; i < n; i++) { g[0].push(i); g[i].push(0); }
  return g;
}

/** Steps the holding `ticks` times; returns { delta } (the change in every store). */
export function advanceHolding(pkg, st, ticks) {
  const rules = rulesOf(pkg);
  const before = stores(pkg, st);
  const g = graphOf(st);
  for (let i = 0; i < ticks; i++) { step(rules, g, st.gb); st.tick += 1; }
  const after = stores(pkg, st);
  const delta = {};
  for (const k of Object.keys(after)) { const d = round(after[k] - before[k]); if (d) delta[k] = d; }
  return { delta };
}

/** The holding's fingerprint (16 hex digits, as OpenBastion's). */
export const holdingFingerprint = (st) => fingerprint(st);
