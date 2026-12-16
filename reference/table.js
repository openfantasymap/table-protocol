// The table: the fold of a party log. Every client (and AOTM) folds the same entries in the same
// order and gets the same state; its fingerprint is the check. SPEC.md, "Replay".
//
//   const env = { model, packages: { [id]: pkg } };       // packages: holding packages by id
//   let st = newTable(partyId);
//   for (const e of entries) fold(st, e, env);            // or: const st = replay(entries, env)
//   contextFor(st, env, { role: 'player', seat: 's1' });   // the context document
//
// What the fold keeps: party, master, seats, keys, calendar, location, holdings (and, for
// engines it can run, their state), table tracks, clocks, what waits (proposals, declared
// downtime, suggestions), handouts (metadata), session, and the characters' sheets when it is
// given them (AOTM and the master's client are; a player's client folds without them).
import { clone, hashOf } from './canonical.js';
import { advanceTime, elapsed } from './calendar.js';
import { applyPatch } from './patch.js';
import { project, visibleProjection } from './projection.js';
import { ENGINE, createHolding, applyOrder, advanceHolding, adjustStore, storeFor, stores, holdingFingerprint } from './holding.js';
import { checkReveal } from './seal.js';

export function newTable(partyId, model = null) {
  return {
    party: { id: partyId, name: '' },
    system: model ? { model: model.id, version: model.version, ruleset: model.rulesets[0] } : { model: '', ruleset: '' },
    master: { user: '' },
    seats: [],
    keys: {},
    calendar: { now: clone(model?.calendar.start || { t: {} }) },
    location: null,
    holdings: {},
    tracks: { party: Object.fromEntries((model?.tableTracks || []).filter((t) => t.scope === 'party').map((t) => [t.id, t.start ?? t.min])) },
    clocks: {},
    proposals: {},
    downtime: {},
    suggestions: {},
    handouts: {},
    session: { live: false, number: 0 },
    sheets: {},
    transcript: { segments: 0 },
    rev: 0,
    head: null,
    errors: [],
  };
}

/** A table's fingerprint: SHA-256 of its canonical JSON (sheets and holding states included). */
export const tableFingerprint = (st) => hashOf(st);

/**
 * The core of a table: everything but the holding engines' own state (`state`, `last`). A fold
 * that runs no engine (AOTM's Python core fold) reaches the same core as one that does.
 */
export function coreOf(st) {
  const c = clone(st);
  for (const h of Object.values(c.holdings)) { h.state = null; delete h.last; }
  return c;
}
export const coreFingerprint = (st) => hashOf(coreOf(st));

/** Gives the table the characters' sheets: { [cid]: { format, rev, data } }. */
export function withSheets(st, sheets) {
  for (const [cid, s] of Object.entries(sheets)) st.sheets[cid] = { format: s.format, rev: s.rev, data: clone(s.data) };
  return st;
}

/** Folds one sequenced entry (or a redacted stub) into the table. */
export function fold(st, e, env) {
  if (e.seq !== undefined) {
    if (e.seq !== st.rev + 1) throw new Error(`entry ${e.seq} folded after ${st.rev}`);
    st.rev = e.seq;
    st.head = e.hash;
  }
  if (e.redacted) return st;
  // Anything that follows from an open suggestion takes it.
  for (const c of e.causes || []) if (st.suggestions[c]) st.suggestions[c].state = 'taken';
  if (e.mode === 'propose') {
    st.proposals[e.id] = { id: e.id, type: e.type, seq: e.seq, entry: e };
    if (e.type === 'downtime.declare') st.downtime[e.id] = { id: e.id, seat: e.body.seat, character: e.body.character, activity: e.body.activity, state: 'proposed', seq: e.seq };
    return st;
  }
  switch (e.type) {
    case 'accept': {
      const p = st.proposals[e.body.ref];
      if (!p) { st.errors.push({ seq: e.seq, why: `accept of unknown proposal ${e.body.ref}` }); break; }
      delete st.proposals[e.body.ref];
      effect(st, p.entry, env, e);
      break;
    }
    case 'reject': {
      if (st.proposals[e.body.ref]) delete st.proposals[e.body.ref];
      if (st.downtime[e.body.ref]?.state === 'proposed') delete st.downtime[e.body.ref];
      break;
    }
    default:
      effect(st, e, env, null);
  }
  return st;
}

/** The effect of a committed (or accepted) entry. `acc`: the accept entry, if any. */
function effect(st, e, env, acc) {
  const b = e.body;
  const model = env.model;
  const err = (why) => st.errors.push({ seq: (acc || e).seq, id: e.id, why });
  switch (e.type) {
    case 'party.sync':
      st.party.name = b.party.name;
      st.system = { model: b.party.model, version: model?.version, ruleset: b.party.ruleset };
      if (b.party.world && !st.location) st.location = { world: b.party.world };
      st.master = { user: b.master.user, ...(b.master.agent ? { agent: b.master.agent } : {}), ...(b.master.name ? { name: b.master.name } : {}) };
      st.seats = b.seats.map((s) => ({ seat: s.seat, user: s.user, ...(s.agent ? { agent: s.agent } : {}), ...(s.name ? { name: s.name } : {}), character: clone(s.character) }));
      for (const s of b.seats) {
        const sh = st.sheets[s.character.id];
        if (sh) sh.format = s.character.format;
      }
      break;
    case 'key.publish': {
      const user = e.auth?.user || e.from.user;
      let list = st.keys[user] || [];
      if (b.revoke) list = list.filter((k) => !b.revoke.includes(k.kid));
      for (const k of b.keys) list = [...list.filter((x) => x.kid !== k.kid), k];
      st.keys[user] = list;
      break;
    }
    case 'time.advance': {
      const before = st.calendar.now;
      st.calendar.now = advanceTime(model, before, b);
      for (const h of Object.values(st.holdings)) {
        const pkg = env.packages?.[h.package.id];
        if (!h.state || !pkg) continue;
        const n = elapsed(model, before, st.calendar.now, pkg.tick);
        if (n > 0) h.last = { through: e.id, ...advanceHolding(pkg, h.state, n), tick: h.state.tick, fingerprint: holdingFingerprint(h.state) };
      }
      break;
    }
    case 'downtime.declare':
      st.downtime[e.id] = { id: e.id, seat: b.seat, character: b.character, activity: b.activity, state: 'accepted', seq: (acc || e).seq };
      for (const c of b.costs || []) if (b.holding) transferStore(st, env, { holding: b.holding }, c, -1, err);
      break;
    case 'downtime.resolve': {
      const d = st.downtime[b.declare];
      if (!d) { err(`resolve of unknown declaration ${b.declare}`); break; }
      if (d.state !== 'accepted') { err(`declaration ${b.declare} is ${d.state}`); break; }
      d.state = 'resolved';
      d.outcome = b.outcome;
      for (const x of b.effects) tableEffect(st, env, x, err);
      break;
    }
    case 'resource.transfer':
      for (const q of b.items) {
        if (b.from.holding) transferStore(st, env, b.from, q, -1, err);
        if (b.to.holding) transferStore(st, env, b.to, q, +1, err);
        if (b.from.party) adjustTrack(st, env, 'party', q.id, -q.qty, err, true);
        if (b.to.party) adjustTrack(st, env, 'party', q.id, q.qty, err, true);
      }
      break;
    case 'character.patch': {
      const sh = st.sheets[b.character];
      if (!sh) break; // a reader without sheets
      if (b.base.rev !== sh.rev) { err(`patch on rev ${b.base.rev} of ${b.character}, which is at ${sh.rev}`); break; }
      try {
        const data = applyPatch(sh.data, b.ops);
        if (b.result && (b.result.rev !== sh.rev + 1 || b.result.hash !== hashOf(data))) { err(`patch of ${b.character} does not give its stated result`); break; }
        sh.data = data;
        sh.rev += 1;
      } catch (x) { err(`patch of ${b.character} failed: ${x.message}`); }
      break;
    }
    case 'event.raise':
      if (b.location) {
        if (b.target?.holding && st.holdings[b.target.holding]) st.holdings[b.target.holding].location = clone(b.location);
        else st.location = clone(b.location);
      }
      for (const [k, d] of Object.entries(b.tracks || {})) {
        const scope = b.target?.holding ? `holding:${b.target.holding}` : 'party';
        adjustTrack(st, env, scope, k, d, err);
      }
      for (const c of b.clocks || []) tableEffect(st, env, { op: 'clock', ...c }, err);
      for (const x of b.effects || []) tableEffect(st, env, x, err);
      break;
    case 'handout.send':
      st.handouts[e.id] = { id: e.id, title: b.title, sealed: !!b.sealed, to: e.to.slice(), from: e.auth?.user || e.from.user, ...(b.sealed ? { commit: b.sealed.commit, sealedBody: b.sealed } : {}) };
      break;
    case 'handout.reveal': {
      const h = st.handouts[b.handout];
      if (!h) { err(`reveal of unknown handout ${b.handout}`); break; }
      if (h.sealed && !checkReveal(h.sealedBody, b)) { err(`reveal of ${b.handout} does not match its commitment`); break; }
      h.revealed = true;
      break;
    }
    case 'holding.attach': {
      const h = b.holding;
      st.holdings[h.id] = { id: h.id, type: h.type, name: h.name, engine: h.engine, package: clone(h.package), owners: h.owners.slice(), ...(h.location ? { location: clone(h.location) } : {}), orders: 0, report: null, state: null };
      const pkg = env.packages?.[h.package.id];
      if (h.engine === ENGINE && pkg) st.holdings[h.id].state = createHolding(pkg, h);
      for (const t of (model?.tableTracks || []).filter((x) => x.scope === 'holding')) (st.tracks[`holding:${h.id}`] ||= {})[t.id] = t.start ?? t.min;
      break;
    }
    case 'holding.order': {
      const h = st.holdings[b.holding];
      if (!h) { err(`order to unknown holding ${b.holding}`); break; }
      h.orders += 1;
      const pkg = env.packages?.[h.package.id];
      if (h.state && pkg) {
        try { applyOrder(pkg, h.state, b.order); } catch (x) { err(`holding ${h.id}: ${x.message}`); }
      }
      break;
    }
    case 'holding.report': {
      const h = st.holdings[b.holding];
      if (!h) { err(`report of unknown holding ${b.holding}`); break; }
      h.report = { through: b.through, tick: b.tick, fingerprint: b.fingerprint, ...(b.stores ? { stores: clone(b.stores) } : {}) };
      if (h.state && holdingFingerprint(h.state) !== b.fingerprint) err(`holding ${h.id}: the report's fingerprint is not this replay's`);
      break;
    }
    case 'session.start':
      st.session = { live: true, number: b.number, ...(b.room ? { room: clone(b.room) } : {}), ...(b.transcript ? { transcript: clone(b.transcript) } : {}) };
      break;
    case 'session.end':
      st.session = { live: false, number: b.number };
      break;
    case 'transcript.segment':
      st.transcript.segments += 1;
      break;
    case 'transcript.suggest':
      st.suggestions[e.id] = { id: e.id, for: b.for, type: b.draft.type, state: 'open', seq: e.seq };
      break;
    // Kept only once a log has them, so that older logs keep their fingerprints.
    case 'roll.request':
      (st.rolls ||= {})[e.id] = { id: e.id, check: clone(b.check), seats: b.seats ? b.seats.slice() : null, ...(b.dc !== undefined ? { dc: b.dc } : {}), ...(b.difficulty !== undefined ? { difficulty: b.difficulty } : {}), results: {}, seq: e.seq };
      break;
    case 'roll.result': {
      const r = b.request && st.rolls?.[b.request];
      if (b.request && !r) { err(`result for unknown roll request ${b.request}`); break; }
      if (r) r.results[b.seat] = { id: e.id, seq: e.seq, ...(b.total !== undefined ? { total: b.total } : {}), ...(b.roll.value !== undefined ? { value: b.roll.value } : {}), ...(b.outcome ? { outcome: b.outcome } : {}) };
      break;
    }
    case 'receipt': {
      const by = e.from.seat ? `seat:${e.from.seat}` : e.from.role;
      for (const ref of b.refs) ((st.receipts ||= {})[ref] ||= {})[by] = b.state;
      break;
    }
    case 'chat.message':
      break;
    default:
      break;
  }
}

function transferStore(st, env, end, q, sign, err) {
  const h = st.holdings[end.holding];
  if (!h) return err(`no holding ${end.holding}`);
  const pkg = env.packages?.[h.package.id];
  if (!h.state || !pkg) return undefined; // an engine this reader does not run: its report says
  try { adjustStore(pkg, h.state, storeFor(pkg, q), sign * q.qty); } catch (x) { err(`holding ${h.id}: ${x.message}`); }
  return undefined;
}

function adjustTrack(st, env, scope, id, delta, err, pool = false) {
  const def = (env.model?.tableTracks || []).find((t) => t.id === id);
  const tr = (st.tracks[scope] ||= {});
  if (!def) {
    if (!pool) return err(`no table track ${id}`);
    tr[id] = (tr[id] || 0) + delta; // the party's pool of a currency
    if (tr[id] < 0) err(`the party has not enough ${id}`);
    return undefined;
  }
  let v = (tr[id] ?? def.start ?? def.min) + delta;
  while (def.overflow && v >= def.max) {
    tr[def.overflow.into] = Math.min((tr[def.overflow.into] || 0) + 1, (env.model.tableTracks.find((t) => t.id === def.overflow.into) || {}).max ?? Infinity);
    v = def.overflow.rollover ? v - def.max : def.min;
  }
  tr[id] = Math.max(def.min, Math.min(def.max, v));
  return undefined;
}

/** The table-level part of an effect (tracks, clocks, holdings); sheet effects are patches. */
function tableEffect(st, env, x, err) {
  switch (x.op) {
    case 'track': adjustTrack(st, env, x.target?.holding ? `holding:${x.target.holding}` : 'party', x.track, x.delta, err); break;
    case 'clock': {
      const c = st.clocks[x.clock] || (st.clocks[x.clock] = { label: x.label || x.clock, size: x.size || 4, ticks: 0 });
      if (x.size) c.size = x.size;
      if (x.label) c.label = x.label;
      c.ticks = Math.max(0, Math.min(c.size, c.ticks + x.ticks));
      c.done = c.ticks >= c.size;
      break;
    }
    case 'adjust':
    case 'item.add':
    case 'item.remove':
      if (x.target?.holding) {
        const q = x.item || { kind: 'resource', id: x.field.replace(/^stores\./, ''), qty: Math.abs(x.delta) };
        transferStore(st, env, x.target, q, x.op === 'item.remove' || x.delta < 0 ? -1 : 1, err);
      } else if (x.target?.party && x.field) adjustTrack(st, env, 'party', x.field.split('.').pop(), x.delta, err, true);
      break;
    default: break;
  }
}

/** Folds a whole log. `sheets`: the characters' sheets at the start of the log, if known. */
export function replay(entries, env, { party = null, sheets = null } = {}) {
  const st = newTable(party || entries[0]?.party || '', env.model);
  if (sheets) withSheets(st, sheets);
  for (const e of entries) fold(st, e, env);
  return st;
}

// ---------------------------------------------------------------------------------------------
// The context document

const seatRecipients = (seat) => ['*', 'table', `seat:${seat}`];

/**
 * The context as one reader sees it (schemas/context.schema.json). `who`: { role, seat?,
 * holding? }. Projections come from the sheets the table has; only what the reader may see.
 */
export function contextFor(st, env, who) {
  const model = env.model;
  const keysOf = (user) => clone(st.keys[user] || []);
  const ctx = {
    protocol: 'tabula/0.1',
    party: { id: st.party.id, name: st.party.name, ...(env.aotm ? { aotm: `${env.aotm}/parties/${st.party.id}` } : {}) },
    rev: st.rev,
    head: st.head,
    view: { role: who.role, ...(who.seat ? { seat: who.seat } : {}), ...(who.holding ? { holding: who.holding } : {}) },
    system: { model: st.system.model, ...(st.system.version ? { version: st.system.version } : {}), ruleset: st.system.ruleset },
    master: { ...clone(st.master), keys: keysOf(st.master.user) },
    seats: st.seats.map((s) => {
      const out = { seat: s.seat, user: s.user, ...(s.agent ? { agent: s.agent } : {}), ...(s.name ? { name: s.name } : {}), keys: keysOf(s.user) };
      const own = who.seat === s.seat;
      out.character = { ...clone(s.character) };
      const sh = st.sheets[s.character.id];
      if (sh && model) {
        try {
          const p = project(model, sh.data, sh.format);
          out.projection = visibleProjection(model, p, { role: who.role, own });
          out.character.rev = sh.rev;
          out.character.hash = hashOf(sh.data);
        } catch { /* a sheet the model cannot read: no projection */ }
      }
      if (who.role === 'observer') { delete out.keys; out.character = { id: s.character.id, format: s.character.format, rev: s.character.rev, ...(s.character.name ? { name: s.character.name } : {}) }; }
      return out;
    }),
    calendar: { now: clone(st.calendar.now) },
    location: st.location && st.location.hidden && who.role !== 'master' ? null : clone(st.location),
    holdings: Object.values(st.holdings)
      .filter((h) => who.role === 'master' || (who.role === 'holding' ? who.holding === h.id : true))
      .map((h) => ({
        id: h.id, type: h.type, name: h.name, engine: h.engine, package: clone(h.package), owners: h.owners.slice(),
        ...(h.location && !(h.location.hidden && who.role !== 'master') ? { location: clone(h.location) } : {}),
        orders: h.orders,
        ...(h.report || h.state ? { report: h.report ? clone(h.report) : { tick: h.state.tick, fingerprint: holdingFingerprint(h.state), stores: stores(env.packages[h.package.id], h.state) } } : {}),
      })),
    tracks: visibleTracks(st, model, who),
    clocks: who.role === 'observer' ? {} : clone(st.clocks),
    pending: {
      proposals: Object.values(st.proposals).filter((p) => who.role === 'master' || p.entry.from.seat === who.seat).map((p) => ({ id: p.id, type: p.type, seq: p.seq, ...(p.entry.from.seat ? { seat: p.entry.from.seat } : {}), state: 'proposed' })),
      downtime: Object.values(st.downtime).filter((d) => d.state !== 'resolved' && (who.role === 'master' || who.role === 'player')).map((d) => ({ id: d.id, type: 'downtime.declare', seq: d.seq, seat: d.seat, activity: d.activity, state: d.state })),
      suggestions: Object.values(st.suggestions).filter((s) => s.state === 'open' && (who.role === 'master' || s.for === `seat:${who.seat}`)).map((s) => ({ id: s.id, type: s.type, seq: s.seq, for: s.for, state: 'proposed' })),
    },
    handouts: Object.values(st.handouts)
      .filter((h) => who.role === 'master' || h.to.includes('*') || (who.role === 'player' && h.to.some((t) => seatRecipients(who.seat).includes(t))))
      .map((h) => ({ id: h.id, title: h.title, sealed: h.sealed, to: h.to.slice(), revealed: !!h.revealed })),
    session: clone(st.session),
  };
  return ctx;
}

function visibleTracks(st, model, who) {
  if (who.role === 'master') return clone(st.tracks);
  const defs = Object.fromEntries((model?.tableTracks || []).map((t) => [t.id, t]));
  const out = {};
  for (const [scope, tracks] of Object.entries(st.tracks)) {
    const keep = Object.entries(tracks).filter(([k]) => {
      const v = defs[k]?.visibility || 'table';
      return v === 'public' || (v === 'table' && who.role !== 'observer');
    });
    if (keep.length) out[scope] = Object.fromEntries(keep);
  }
  return out;
}
