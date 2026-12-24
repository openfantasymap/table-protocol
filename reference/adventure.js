// Adventure references and the adventure fold (SPEC §21, integrations/adventure-graph.md).
//
// An entry may cite the nodes of an adventure graph (openfantasymap/adventure-graph, format
// `ofm-adventure/1`) as `adv:<adventure>[@<version>]/<node>`: on its envelope (`refs`), in an
// `adventure.mark`'s body, or inside a sealed handout's content (where only its readers see them).
// Folding a log over those references gives, per node, what the table, each seat and the master
// know:
//
//   seen      the players met it (a scene played, an NPC met, a place visited)
//   revealed  its content reached them (a clue heard, a handout received, a secret learned)
//   resolved  it is done (a scene finished, a secret brought to light, a hook taken)
//
// States only go up. The fold here is the same as adventure-graph's `adventure_graph.tabula.fold`
// (test/adventure.test.mjs checks both against vectors/adventure/). It is its own fold: it is not
// part of the table state, so it changes no table fingerprint (§11).
//
//   const f = foldAdventure(entries, { opened });       // opened: entry id -> a sealed handout's content
//   knownTo(f, 's1');                                    // { node: state } for seat s1's players
//   refLeaks(entries, nodes, { opened });                // GM-only refs a player could read: []
import { TAVERN_ENGINE } from './tavern.js';

export const FOLD_FORMAT = 'ofm-adventure-fold/1';
export const RANK = { seen: 1, revealed: 2, resolved: 3 };
export const STATES = Object.keys(RANK);
export const REF_RE = /^adv:([a-z0-9][a-z0-9._-]*)(?:@([A-Za-z0-9.+-]+))?\/([a-z0-9][a-z0-9._-]*)$/;

/** The id an entry cites: `adv:<adventure>/<node>`, or `adv:<adventure>@<version>/<node>`. */
export const advRef = (adventure, node, version = null) => `adv:${adventure}${version ? `@${version}` : ''}/${node}`;

/** { adventure, version, node } of a reference, or null when it is not one. */
export function parseRef(s) {
  const m = REF_RE.exec(typeof s === 'string' ? s : '');
  return m ? { adventure: m[1], version: m[2] ?? null, node: m[3] } : null;
}

/** The table, the seats and whether only the master reads, from an entry's `to`. */
function audience(to) {
  const list = Array.isArray(to) ? to : [];
  const table = list.includes('*') || list.includes('table');
  const seats = [...new Set(list.filter((t) => t.startsWith('seat:')).map((t) => t.slice(5)))].sort();
  return { table, seats, masterOnly: !table && !seats.length };
}

const sortObj = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
const own = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
const has = (m, k) => (m instanceof Map ? m.has(k) : own(m, k));
const get = (m, k) => (m instanceof Map ? m.get(k) : own(m, k) ? m[k] : undefined);
const ranked = (s) => typeof s === 'string' && own(RANK, s);

/**
 * Folds a party log (in `seq` order; stubs count in `through` and change nothing else) into node
 * states. `adventure`: the adventure to fold (default: the first attached, or the first cited).
 * `opened`: entry id -> the content of a sealed handout, as this reader opened it (a Map or an
 * object). `taverns`: holding id -> module id, for a reader that cannot see a tavern's attach (a
 * player: the attach goes to the master only); the attaches the reader sees are added to it.
 */
export function foldAdventure(entries, { adventure = null, opened = null, taverns = null } = {}) {
  const st = { format: FOLD_FORMAT, adventure, through: null, table: {}, seats: {}, gm: {}, current: [], foreign: [] };
  const tav = new Map(Object.entries(taverns || {}));
  const proposals = new Map();
  const current = new Map();

  const mark = (scope, node, state, seq) => {
    const old = own(scope, node) ? scope[node] : null;
    if (!old || RANK[state] > RANK[old.state]) scope[node] = { state, seq };
  };

  const applyRefs = (refs, state, to, seq, seatsOverride = null) => {
    let { table, seats, masterOnly } = audience(to);
    if (seatsOverride && seatsOverride.length) { table = false; seats = [...new Set(seatsOverride)].sort(); masterOnly = false; }
    for (const r of refs || []) {
      const p = parseRef(r);
      if (!p) continue;
      if (st.adventure === null) st.adventure = p.adventure;
      if (p.adventure !== st.adventure) {
        if (!st.foreign.includes(r)) st.foreign.push(r);
        continue;
      }
      if (masterOnly) mark(st.gm, p.node, state, seq);
      if (table) mark(st.table, p.node, state, seq);
      for (const s of seats) mark(own(st.seats, s) ? st.seats[s] : (st.seats[s] = {}), p.node, state, seq);
    }
  };

  const effect = (e, seq) => {
    const b = e.body || {};
    const t = e.type;
    const to = e.to || [];
    if (t === 'adventure.attach') {
      const a = b.adventure?.id;
      if (a && st.adventure === null) st.adventure = a;
    }
    if (t === 'holding.attach') {
      const h = b.holding || {};
      if (h.engine === TAVERN_ENGINE) tav.set(h.id, h.init?.params?.module ?? null);
    }
    if (t === 'adventure.mark') {
      const state = 'state' in b ? b.state : 'seen';
      if (ranked(state)) applyRefs(b.refs, state, to, seq, b.seats);
      if ('current' in b) for (const r of b.refs || []) { const p = parseRef(r); if (p) current.set(p.node, !!b.current); }
    } else if (Array.isArray(e.refs) && e.refs.length) {
      applyRefs(e.refs, t === 'handout.send' ? 'revealed' : 'seen', to, seq);
    }
    if (t === 'handout.send' && has(opened, e.id)) {
      const content = get(opened, e.id) || {};
      const isObj = content && typeof content === 'object' && !Array.isArray(content);
      const tv = isObj && content.tavern && typeof content.tavern === 'object' && Object.keys(content.tavern).length ? content.tavern : null;
      const hid = tv?.holding || (e.causes || [])[0] || null;
      const module = tav.get(hid) ?? null;
      // Refs inside a sealed handout: only its recipients (and the master) learn which nodes.
      if (isObj && Array.isArray(content.refs) && content.refs.length) applyRefs(content.refs, 'revealed', to, seq);
      // A tavern's note (integrations/openizakaya.md §2.4): its notebook's note ids are clue ids.
      if (tv && module) {
        const pc = tv.pc || tv.you?.pc;
        const notes = (tv.you?.notes || []).map((n) => n?.id).filter(Boolean);
        if (pc) applyRefs(notes.map((n) => advRef(module, n)), 'revealed', [`seat:${pc}`], seq);
      }
    }
  };

  for (const e of entries || []) {
    const seq = e.seq ?? null;
    if (seq !== null) st.through = seq;
    if (e.redacted) continue;
    if (e.mode === 'propose') { proposals.set(e.id, e); continue; }
    if (e.type === 'accept') {
      const p = proposals.get(e.body?.ref);
      if (p) { proposals.delete(e.body.ref); effect(p, seq); }
      continue;
    }
    if (e.type === 'reject') { proposals.delete(e.body?.ref); continue; }
    effect(e, seq);
  }
  st.current = [...current].filter(([, on]) => on).map(([n]) => n).sort();
  st.table = sortObj(st.table);
  st.gm = sortObj(st.gm);
  st.seats = sortObj(Object.fromEntries(Object.entries(st.seats).map(([s, v]) => [s, sortObj(v)])));
  return st;
}

/** node -> state, for the table and (if given) one seat: what the players at that seat know. */
export function knownTo(fold, seat = null) {
  if (!fold) return {};
  const out = Object.fromEntries(Object.entries(fold.table || {}).map(([n, v]) => [n, v.state]));
  for (const [n, v] of Object.entries((seat && own(fold.seats, seat) && fold.seats[seat]) || {})) {
    if (!own(out, n) || RANK[v.state] > RANK[out[n]]) out[n] = v.state;
  }
  return out;
}

/** The adventures attached in a log, in order: [{ seq, id, adventure }] (adventure: the body's). */
export function adventureAttaches(entries) {
  const out = [];
  for (const e of entries || []) if (!e.redacted && e.type === 'adventure.attach' && e.mode === 'commit') out.push({ seq: e.seq ?? null, id: e.id, adventure: e.body.adventure });
  return out;
}

/** The refs an entry carries in the clear: its envelope's and, for a mark, its body's. */
export function plainRefs(e) {
  const out = [...(Array.isArray(e?.refs) ? e.refs : [])];
  if (e?.type === 'adventure.mark') out.push(...(e.body?.refs || []));
  return out;
}

/** Whether a node of the adventure may be shown to a seat whose character is `character`. */
function visibleTo(node, character) {
  const v = node?.visibility || 'gm';
  if (v === 'players') return true;
  if (v === 'pcs') return !!character && (node.visible_to || []).includes(character);
  return false;
}

/**
 * The references a player could read to nodes they must not see (SPEC §21.3): a GM-only node
 * (visibility `gm`, the default) cited where any player reads it, or a node shown to some
 * characters only (`pcs`) cited where another seat reads it. `nodes`: the adventure's nodes, as
 * a list ({id, visibility, visible_to}) or an id -> node map. `adventure`: theirs (default: the
 * first attached, or the first cited, as the fold takes it). Refs to other adventures and to
 * nodes the adventure does not have are not checked. `opened`: sealed contents, checked too
 * (sealing hides a ref from the sequencer and the other seats, never from the handout's own
 * readers). `seats`: seat -> character id (default: from the log's party.sync). Returns
 * [{ seq, id, ref, node, where: 'envelope'|'body'|'sealed', seats }].
 */
export function refLeaks(entries, nodes, { opened = null, adventure = null, seats = null } = {}) {
  const byId = Array.isArray(nodes) ? Object.fromEntries(nodes.map((n) => [n.id, n])) : nodes || {};
  const chars = { ...(seats || {}) };
  let adv = adventure;
  const leaks = [];
  const allSeats = () => Object.keys(chars);
  for (const e of entries || []) {
    if (e.redacted) continue;
    if (!seats && e.type === 'party.sync') for (const s of e.body?.seats || []) chars[s.seat] = s.character?.id ?? null;
    if (!adv && e.type === 'adventure.attach') adv = e.body?.adventure?.id || null;
    const to = e.to || [];
    // Who reads it besides the master: everyone at the table ('*': whoever sits there, observers
    // too for `*`), or the seats it names, and always its sender's seat.
    const everyone = to.includes('*') || to.includes('table');
    const readers = new Set(everyone ? allSeats() : to.filter((t) => t.startsWith('seat:')).map((t) => t.slice(5)));
    if (e.from?.seat) readers.add(e.from.seat);
    if (!readers.size && !everyone) continue;
    const check = (refs, where) => {
      for (const r of refs) {
        const p = parseRef(r);
        if (!p) continue;
        if (!adv) adv = p.adventure;
        if (p.adventure !== adv) continue;
        const node = own(byId, p.node) ? byId[p.node] : null;
        if (!node) continue;
        const bad = new Set([...readers].filter((s) => !visibleTo(node, chars[s])));
        // An entry to the whole table also reaches seats taken later, and with `*` observers.
        if (everyone && (node.visibility || 'gm') !== 'players') bad.add('*');
        if (bad.size) leaks.push({ seq: e.seq ?? null, id: e.id, ref: r, node: p.node, where, seats: [...bad].sort() });
      }
    };
    check(Array.isArray(e.refs) ? e.refs : [], 'envelope');
    if (e.type === 'adventure.mark') check(e.body?.refs || [], 'body');
    if (e.type === 'handout.send' && has(opened, e.id)) {
      const c = get(opened, e.id);
      if (c && Array.isArray(c.refs)) check(c.refs, 'sealed');
    }
  }
  return leaks;
}

/**
 * The checks of an adventure.mark that need the log, not the schema (SPEC §21.2): every seat in
 * `seats` reads the mark (so each seat's own fold agrees with the master's). Returns null or why.
 */
export function markProblem(e) {
  if (e?.type !== 'adventure.mark' || !e.body?.seats) return null;
  const { table, seats } = audience(e.to);
  if (table) return null;
  const missing = e.body.seats.filter((s) => !seats.includes(s));
  return missing.length ? `seats ${missing.join(', ')} are not among the mark's readers` : null;
}
