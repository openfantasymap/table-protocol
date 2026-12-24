// Tavern evenings at a Tabula table (integrations/openizakaya.md): OpenIzakaya's GM runner as a
// holding with the engine `openizakaya/1`. The master's client runs the runner; each runner
// command is a `holding.order`; what the runner says goes to its readers as entries:
//
//   TABLE lines            → one `chat.message` to the table
//   FOR <character> lines  → one sealed `handout.send` to that seat (and the master), with the
//                            character's notebook as it stands (their "you")
//   GM lines, the GM view  → never in the log: the master's client gets them again by replay
//
// The runner itself is not imported here (it is OpenIzakaya's, and carries the module's GM
// layer): a caller hands in `createTavern` (hosts/gm/runner.js) with the module's content and
// GM layer. Everything here is deterministic: the same attach and the same orders, in the order
// the log takes effect, give the same tavern, the same outputs and the same fingerprint.
//
//   const H = new TavernHolding({ createTavern, content, gm, attach });   // attach: the holding.attach entry
//   const { result, outputs } = H.apply({ op: 'seat', pc: 's1', area: 'hearth' }, { role: 'master' }, 'e-17');
//   H.fingerprint();  H.report('e-40');
//   const R = replayTavern(entries, { createTavern, content, gm });       // a whole log, checked
//
//   const D = new TavernDriver({ table, createTavern, content, gm });     // a client: AOTM, the MCP host
//   D.ingest(entries);  await D.attach({...});  await D.run({ c: 'advance', to: 'next' });  await D.decide(p, true);
import { canonical, sha256, clone } from './canonical.js';

export const TAVERN_ENGINE = 'openizakaya/1';
export const TAVERN_TYPE = 'tavern';
/** The version of what a tavern handout carries (content.tavern.v). */
export const TAVERN_V = 1;

/** Every runner command, and the arguments each takes (anything else is dropped). */
export const ORDER_ARGS = {
  open: ['evening'], seat: ['pc', 'seat', 'area'], move: ['who', 'seat', 'area'], advance: ['to', 'minutes'],
  listen: ['pc', 'conv'], join: ['pc', 'join'], tell: ['pc', 'to', 'note'], ask: ['pc', 'join'],
  story: ['story', 'with'], choose: ['option'], serve: ['pc', 'item', 'option', 'to', 'free'], settle: ['pc'],
  // `note` of decide stays on the master's device: it is GM text
  decide: ['hook', 'choice'], leave: ['who'], close: [],
};
/** What a player may propose, always for their own character (`pc` is their seat, whatever the order says). */
export const PLAYER_ORDERS = ['seat', 'listen', 'join', 'tell', 'ask', 'serve', 'settle'];
/** The arguments a player's order keeps (a player does not treat others or serve on the house). */
const PLAYER_ARGS = { seat: ['seat', 'area'], listen: ['conv'], join: ['join'], tell: ['to', 'note'], ask: ['join'], serve: ['item', 'option'], settle: [] };

const CHAT_MAX = 2000;
const NOTES_MAX = 32;
const NOTE_LEN = 500;

const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined && o[k] !== null).map((k) => [k, clone(o[k])]));
const semver = (v) => (/^\d+\.\d+\.\d+/.test(String(v)) ? String(v) : `${String(v).replace(/[^0-9]/g, '') || '0'}.0.0`);
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'module';

// ---------------------------------------------------------------- orders and commands

/** A runner command as a holding order: `{c: 'seat', pc, area}` → `{op: 'seat', pc, area}`. */
export function orderOf(cmd) {
  const args = ORDER_ARGS[cmd?.c];
  if (!args) throw new Error(`not a tavern command: ${cmd?.c}`);
  return { op: cmd.c, ...pick(cmd, args) };
}

/**
 * The runner command an order stands for, from its sender (`from` of the entry that proposed or
 * committed it): the master's as it is; a player's only for PLAYER_ORDERS, and always for their
 * own seat. Null when the sender may not give it.
 */
export function commandOf(order, from = { role: 'master' }) {
  const op = order?.op;
  if (!ORDER_ARGS[op]) return null;
  if (from?.role === 'master') return { c: op, ...pick(order, ORDER_ARGS[op]) };
  if (from?.role !== 'player' || !from.seat || !PLAYER_ORDERS.includes(op)) return null;
  const cmd = { c: op, pc: from.seat, ...pick(order, PLAYER_ARGS[op]) };
  if (op === 'tell' && cmd.to === from.seat) return null;
  return cmd;
}

/** The body of the holding.attach that brings a tavern to the table (send it to the master only: the seed is in it). */
export function attachBody({ id, name, module, seed, party, lang, system = null, rules = null }) {
  if (!module?.id) throw new Error('a tavern needs its module');
  if (!party?.length) throw new Error('a tavern needs its party: the seats that listen');
  return {
    holding: {
      id, type: TAVERN_TYPE, name: String(name || module.title || module.id).slice(0, 200), engine: TAVERN_ENGINE,
      package: { id: `openizakaya-${slug(module.id)}`, version: semver(module.version || '1') },
      owners: ['party'],
      init: {
        seed: String(seed).slice(0, 64),
        params: { module: module.id, version: String(module.version || '1'), party: party.map((p) => ({ id: p.id, name: String(p.name || p.id).slice(0, 120) })), lang: lang || null, system: system || null, ...(rules ? { rules } : {}) },
      },
    },
  };
}

// ---------------------------------------------------------------- the holding: the runner, folded

/**
 * A tavern holding: the runner made from the attach, and what its orders give. `apply` returns
 * the runner's result (which the master's own screen shows, GM lines and all) and the outputs:
 * entry drafts for the log, none of them GM-only.
 */
export class TavernHolding {
  constructor({ createTavern, content, gm, attach }) {
    const e = attach?.body ? attach : { id: null, body: attach };
    const h = e.body.holding;
    if (h.engine !== TAVERN_ENGINE) throw new Error(`not a tavern: ${h.engine}`);
    const p = h.init.params || {};
    if (content?.M?.id && p.module && content.M.id !== p.module) throw new Error(`a tavern of ${p.module}, not ${content.M.id}`);
    Object.assign(this, { createTavern, content, gm, holding: clone(h), attachId: e.id });
    this.opts = { seed: h.init.seed, party: p.party, lang: p.lang || undefined, system: p.system || undefined, ...(p.rules ? { rules: p.rules } : {}) };
    this.T = createTavern(content, gm, this.opts);
    /** pc → hash of the last "you" sent; pc → whether the board went out to them. */
    this.sent = {};
    this.boarded = {};
    this.orders = 0;
    this.evenings = 0;
  }

  get id() { return this.holding.id; }
  get party() { return this.holding.init.params.party; }

  /** What `pc` sees of themselves: seat, attention, notebook, what they can overhear, questions, bill. */
  you(pc) {
    const T = this.T;
    const room = T.room();
    const me = room.open ? room.party.find((x) => x.id === pc) : null;
    const nb = T.notebook(pc);
    const bill = T.bill(pc);
    const area = me?.seat ? (room.seats.find((s) => s.seat === me.seat)?.area || null) : null;
    return {
      // no clock here: it would change every "you" at every step (and send a note each time)
      pc, name: nb.name, evening: room.open ? room.evening : null,
      seat: me?.seat ?? null, area, attention: nb.attention,
      notes: nb.notes, canJoin: nb.canJoin, joined: nb.joined,
      overhear: room.open ? T.overhear(pc) : [],
      asks: typeof T.asks === 'function' ? T.asks(pc) : [],
      bill: { lines: bill.lines.map((x) => ({ item: x.item, name: x.name, option: x.option, coins: x.coins, price: x.price })), total: bill.total, coins: bill.coins },
    };
  }

  /** Applies one order (from its sender), as the log takes effect: `cause` is the entry it takes effect at. */
  apply(order, from = { role: 'master' }, cause = null) {
    const cmd = commandOf(order, from);
    if (!cmd) return { cmd: null, result: { ok: false, why: 'notAllowed', table: [], private: {}, gm: [], data: {} }, outputs: [] };
    const result = this.T.dispatch(cmd);
    this.orders += 1;
    if (cmd.c === 'close' && result.ok) this.evenings += 1;
    return { cmd, result, outputs: result.ok ? this.outputsOf(result, cause) : [] };
  }

  /** What an order would do, on a copy (nothing here changes): for a trial before sending it. */
  trial(order, from = { role: 'master' }) {
    const cmd = commandOf(order, from);
    if (!cmd) return { ok: false, why: 'notAllowed', table: [], private: {}, gm: [], data: {} };
    const copy = this.createTavern(this.content, this.gm, this.opts);
    for (const c of this.T.log.commands) copy.dispatch(c);
    return copy.dispatch(cmd);
  }

  /** The entries a result becomes (drafts: type, to or seats, body or content, causes). */
  outputsOf(r, cause) {
    const causes = [this.attachId, cause].filter(Boolean);
    const out = [];
    for (const text of chunks(r.table)) out.push({ type: 'chat.message', to: ['table'], body: { text }, causes });
    for (const p of this.party) {
      const lines = r.private?.[p.id] || [];
      const you = this.you(p.id);
      const h = sha256(canonical(you));
      if (!lines.length && this.sent[p.id] === h) continue;
      this.sent[p.id] = h;
      const tavern = { v: TAVERN_V, holding: this.id, cause, pc: p.id, lines, you };
      if (!this.boarded[p.id] && typeof this.T.board === 'function') { tavern.board = this.T.board(); this.boarded[p.id] = true; }
      out.push({ type: 'handout.send', seats: [p.id], title: this.holding.name, content: { text: lines.join('\n') || noteText(you), tavern }, causes });
    }
    return out;
  }

  /** SHA-256 (16 hex digits) of the tavern's state: the story layer, the bills, the hooks, the evenings, the evening open. */
  fingerprint() {
    const T = this.T, E = T.E;
    const open = E ? { n: E.n, t: E.t, pcs: E.pcs, guests: E.guests, met: E.met, moments: E.moments, scene: E.scene ? E.scene.id : null } : null;
    return sha256(canonical({ game: T.L.game, tabs: T.tabs, hooks: T.hooks, evenings: T.evenings, open })).slice(0, 16);
  }

  /** A holding.report body after an order (`through`): the evenings closed, the fingerprint, each seat's open bill, the table's closing lines. */
  report(through, notes = []) {
    const stores = {};
    for (const p of this.party) stores[`tab.${p.id}`] = this.T.bill(p.id).total;
    return { holding: this.id, through, tick: this.evenings, fingerprint: this.fingerprint(), stores, ...(notes.length ? { notes: notes.slice(0, NOTES_MAX).map((n) => String(n).slice(0, NOTE_LEN)) } : {}) };
  }
}

/** Table lines as chat messages of at most 2,000 characters. */
function chunks(lines) {
  const out = [];
  let cur = '';
  for (const l0 of lines || []) {
    const l = String(l0).slice(0, CHAT_MAX);
    if (cur && cur.length + 1 + l.length > CHAT_MAX) { out.push(cur); cur = ''; }
    cur = cur ? `${cur}\n${l}` : l;
  }
  if (cur) out.push(cur);
  return out;
}

const noteText = (you) => `${you.name}: ${you.notes.length} note${you.notes.length === 1 ? '' : 's'}${you.attention !== null && you.attention !== undefined ? `, attention ${you.attention}` : ''}.`;

// ---------------------------------------------------------------- reading a log

/** The tavern holdings attached in a log: [{entry, body}] (the master's view: attaches go to the master only). */
export function tavernAttaches(entries) {
  return (entries || []).filter((e) => !e.redacted && e.type === 'holding.attach' && e.body?.holding?.engine === TAVERN_ENGINE);
}

/**
 * The orders of one holding, in the order they take effect: a committed order where it stands,
 * a proposed one at its accept (a reject drops it). [{ order, from, at, proposal? }]: `at` is the
 * id of the entry where it takes effect (the order, or the accept).
 */
export function effectsOf(entries, holdingId) {
  const open = new Map();
  const out = [];
  for (const e of entries || []) {
    if (e.redacted) continue;
    if (e.type === 'holding.order' && e.body?.holding === holdingId) {
      if (e.mode === 'propose') open.set(e.id, e);
      else out.push({ order: e.body.order, from: e.from, at: e.id });
    } else if (e.type === 'accept' && open.has(e.body?.ref)) {
      const p = open.get(e.body.ref);
      open.delete(e.body.ref);
      out.push({ order: p.body.order, from: p.from, at: e.id, proposal: p.id });
    } else if (e.type === 'reject' && open.has(e.body?.ref)) open.delete(e.body.ref);
  }
  return out;
}

/** The proposals of one holding still waiting for the master. */
export function pendingOf(entries, holdingId) {
  const open = new Map();
  for (const e of entries || []) {
    if (e.redacted) continue;
    if (e.type === 'holding.order' && e.mode === 'propose' && e.body?.holding === holdingId) open.set(e.id, e);
    else if ((e.type === 'accept' || e.type === 'reject') && open.has(e.body?.ref)) open.delete(e.body.ref);
  }
  return [...open.values()];
}

/** Whether an entry is one of a tavern's outputs (its first cause is the tavern's attach). */
export const isTavernOutput = (e, attachId) => !!attachId && Array.isArray(e?.causes) && e.causes[0] === attachId;

/**
 * Replays a tavern from the log (the master's view, or any view that holds every order): the
 * holding, each effect with its result and outputs, and each report checked against the replay.
 * `errors` lists a report whose fingerprint is not the replay's.
 */
export function replayTavern(entries, { createTavern, content, gm, holding = null }) {
  const att = tavernAttaches(entries).find((e) => !holding || e.body.holding.id === holding);
  if (!att) throw new Error('no tavern attached in this log');
  const H = new TavernHolding({ createTavern, content, gm, attach: att });
  const effects = [];
  const reports = [];
  const errors = [];
  const pending = new Map(effectsOf(entries, H.id).map((x) => [x.at, x]));
  for (const e of entries) {
    if (e.redacted) continue;
    const x = pending.get(e.id);
    if (x) effects.push({ ...x, ...H.apply(x.order, x.from, x.at) });
    if (e.type === 'holding.report' && e.body?.holding === H.id) {
      const fp = H.fingerprint();
      const ok = fp === e.body.fingerprint;
      reports.push({ entry: e.id, through: e.body.through, stated: e.body.fingerprint, replayed: fp, ok });
      if (!ok) errors.push(`report ${e.id}: the fingerprint ${e.body.fingerprint} is not the replay's ${fp}`);
    }
  }
  return { holding: H, effects, reports, errors, fingerprint: H.fingerprint() };
}

/**
 * Checks the outputs in the log against a replay's (`opened`: entry id → the content of a sealed
 * handout, as the master opens it). Each effect's table lines and each seat's handout must be in
 * the log, with the same words. Missing outputs (a seat with no key yet) are listed apart.
 */
export function checkOutputs(entries, replay, opened = new Map()) {
  const att = replay.holding.attachId;
  const logged = entries.filter((e) => !e.redacted && isTavernOutput(e, att));
  const by = new Map();
  for (const e of logged) { const k = e.causes[1] || ''; (by.get(k) || by.set(k, []).get(k)).push(e); }
  const errors = [];
  const missing = [];
  for (const fx of replay.effects) {
    const got = by.get(fx.at) || [];
    for (const o of fx.outputs) {
      if (o.type === 'chat.message') {
        if (!got.some((e) => e.type === 'chat.message' && e.body.text === o.body.text && (e.to || []).includes('table'))) errors.push(`${fx.at}: the table lines are not in the log`);
      } else {
        const seat = `seat:${o.seats[0]}`;
        const e = got.find((x) => x.type === 'handout.send' && (x.to || []).includes(seat));
        if (!e) { missing.push({ at: fx.at, seat: o.seats[0], output: o }); continue; }
        if (!e.body.sealed) errors.push(`${e.id}: a tavern note to ${seat} is not sealed`);
        const c = opened.get(e.id);
        if (c !== undefined && canonical(c) !== canonical(o.content)) errors.push(`${e.id}: the note to ${seat} is not the replay's`);
      }
    }
  }
  return { ok: !errors.length, errors, missing };
}

/** The strings of `secrets` that appear anywhere in the entries a reader other than the master gets in the clear. */
export function leaks(entries, secrets) {
  const clear = entries.filter((e) => !e.redacted && !(e.to || []).every((t) => t === 'master'));
  const text = clear.map((e) => JSON.stringify(e.type === 'handout.send' && e.body.sealed ? { ...e, body: { title: e.body.title } } : e)).join('\n');
  return secrets.filter((s) => s && text.includes(s));
}

// ---------------------------------------------------------------- a player's notebook, from their handouts

/**
 * A player's tavern, from the tavern handouts they opened (in log order): the latest "you", the
 * board last sent, and every line they heard, newest last. `opened`: [{entry, content}].
 */
export function notebookFrom(opened, holdingId = null) {
  let you = null, board = null, holding = holdingId;
  const lines = [];
  for (const { entry, content } of opened || []) {
    const t = content?.tavern;
    if (!t || t.v !== TAVERN_V || (holding && t.holding !== holding)) continue;
    holding = t.holding;
    if (t.you) you = t.you;
    if (t.board) board = t.board;
    for (const l of t.lines || []) lines.push({ text: l, at: entry?.id || null, evening: t.you?.evening ?? null });
  }
  return { holding, you, board, lines };
}

/** The order a player proposes (body of a holding.order with mode propose, to the master and their seat). */
export function proposalBody(holdingId, op, args = {}) {
  if (!PLAYER_ORDERS.includes(op)) throw new Error(`a player does not propose ${op}`);
  return { holding: holdingId, order: { op, ...pick(args, PLAYER_ARGS[op]) } };
}

// ---------------------------------------------------------------- a client: the master's driver

/**
 * A LiliensternTable (or a TableClient) as the driver wants it: `entries`, every entry it folded,
 * in order. Make it before `connect()`, or pass `entries` (the log so far) when the table is
 * already connected.
 */
export function tavernTable(t, entries = []) {
  const list = entries.slice();
  const seen = new Set(list.map((e) => e.id));
  t.onEntry((e) => { if (!seen.has(e.id)) { seen.add(e.id); list.push(e); } });
  const client = () => (typeof t.sendSealed === 'function' ? t : t.client);
  return {
    get st() { return t.st; },
    entries: list,
    send: (type, body, opts) => t.send(type, body, opts),
    sendSealed: (title, content, seats, opts) => client().sendSealed(title, content, seats, opts),
  };
}

/**
 * The master's side of a tavern on a live table. `table` is a client with `entries` (the log as
 * this master folded it, in order), `st` (the folded table) and `send(type, body, opts)`,
 * `sendSealed(title, content, seats, {causes})` (LiliensternTable, TableClient, AOTM's LiveTable).
 * The driver folds every entry it is given (`ingest`), runs commands (a trial first: a command
 * the runner refuses is never sent), decides players' proposals, and sends the outputs of what
 * it ran. Orders other devices of the master sent (an AI narrator over MCP) are folded the same
 * way; their outputs are theirs to send.
 */
export class TavernDriver {
  constructor({ table, createTavern, content, gm, holding = null, onResult = null, onError = null }) {
    Object.assign(this, { table, createTavern, content, gm, want: holding, onResult, onError });
    this.H = null;
    this.attachEntry = null;
    this.seen = new Set();
    this.effects = []; // [{at, order, from, cmd, result, outputs, proposal?}]
    this.byAt = new Map();
    this.proposals = new Map();
    this.waiting = []; // outputs not delivered yet: [{output, at}]
    this.lastSeq = 0;
  }

  get holding() { return this.H?.holding || null; }
  get T() { return this.H?.T || null; }
  get pending() { return [...this.proposals.values()]; }

  /** Folds entries (all of them, in log order; those already folded are skipped). */
  ingest(entries) {
    for (const e of [].concat(entries || [])) {
      if (!e || e.redacted || this.seen.has(e.id) || (e.seq && e.seq <= this.lastSeq)) continue;
      this.seen.add(e.id);
      if (e.seq) this.lastSeq = e.seq;
      const b = e.body || {};
      if (!this.H && e.type === 'holding.attach' && b.holding?.engine === TAVERN_ENGINE && (!this.want || b.holding.id === this.want)
        && (!this.content?.M?.id || b.holding.init?.params?.module === this.content.M.id)) {
        this.H = new TavernHolding({ createTavern: this.createTavern, content: this.content, gm: this.gm, attach: e });
        this.attachEntry = e;
        continue;
      }
      if (!this.H) continue;
      if (e.type === 'holding.order' && b.holding === this.H.id) {
        if (e.mode === 'propose') this.proposals.set(e.id, e);
        else this.take({ order: b.order, from: e.from, at: e.id });
      } else if (e.type === 'accept' && this.proposals.has(b.ref)) {
        const p = this.proposals.get(b.ref);
        this.proposals.delete(b.ref);
        this.take({ order: p.body.order, from: p.from, at: e.id, proposal: p.id });
      } else if (e.type === 'reject' && this.proposals.has(b.ref)) this.proposals.delete(b.ref);
    }
    return this;
  }

  take(x) {
    const r = this.H.apply(x.order, x.from, x.at);
    const fx = { ...x, ...r };
    this.effects.push(fx);
    this.byAt.set(x.at, fx);
    this.onResult?.(fx);
  }

  entries() { return typeof this.table.entries === 'function' ? this.table.entries() : this.table.entries || []; }

  sync() { return this.ingest(this.entries()); }

  /** (Master) Brings a tavern to the table: the attach (to the master), and a public note with the module's credits. */
  async attach({ id, name, module, seed, party, lang, system, credits = '' }) {
    this.sync();
    if (this.H) throw new Error('a tavern is already attached here');
    const hid = id || `tavern-${String(seed).replace(/[^A-Za-z0-9]/g, '').slice(0, 24) || 'x'}-${Math.random().toString(36).slice(2, 8)}`;
    const e = await this.table.send('holding.attach', attachBody({ id: hid, name, module, seed, party, lang, system }), { to: ['master'] });
    this.sync();
    this.ingest(e);
    const text = credits || `${name || module.title || module.id}: a tavern evening. What your character overhears reaches only you, on your sheet.`;
    await this.table.send('handout.send', { title: String(name || module.title || module.id).slice(0, 200), public: { text: text.slice(0, 20000) } }, { to: ['table'], causes: [e.id] });
    return e;
  }

  /** What a command would do now (nothing is sent). */
  trial(cmd) { return this.H.trial(orderOf(cmd), { role: 'master' }); }

  /**
   * (Master) Runs one command: trial, the order (to the master), the outputs; around an evening,
   * the session (started at open when none is live, ended at close if the tavern started it) and,
   * after a close, the report. Returns the effect (its result has the GM lines), or the trial's
   * refusal (nothing sent).
   */
  async run(cmd) {
    this.sync();
    if (!this.H) throw new Error('no tavern attached');
    const order = orderOf(cmd);
    const t = this.H.trial(order, { role: 'master' });
    if (!t.ok) return { sent: false, result: t };
    if (cmd.c === 'open') await this.startSession();
    const e = await this.table.send('holding.order', { holding: this.H.id, order }, { to: ['master'] });
    return this.after(e.id);
  }

  /** (Master) Accepts (after a trial) or refuses a player's proposal. A proposal the runner refuses is refused, with the reason's code. */
  async decide(p, ok, why = '') {
    this.sync();
    const seat = p.from?.seat;
    const to = ['master', ...(seat ? [`seat:${seat}`] : [])];
    if (ok) {
      const t = this.H.trial(p.body.order, p.from);
      if (!t.ok) { ok = false; why = why || t.why || 'refused'; }
    }
    if (!ok) {
      await this.table.send('reject', { ref: p.id, code: 'denied', ...(why ? { why: String(why).slice(0, 400) } : {}) }, { to, causes: [p.id] });
      this.sync();
      return { sent: false, refused: true, why };
    }
    const e = await this.table.send('accept', { ref: p.id }, { to, causes: [p.id] });
    return this.after(e.id);
  }

  async after(at) {
    this.sync();
    const fx = this.byAt.get(at);
    if (!fx) throw new Error(`the order ${at} did not fold`);
    await this.deliver(fx.outputs, at);
    if (fx.cmd?.c === 'close' && fx.result.ok) {
      await this.table.send('holding.report', this.H.report(at, fx.result.table), { to: ['table'] });
      await this.endSession(fx.result.table);
    }
    this.sync();
    return { sent: true, ...fx };
  }

  /** Sends outputs; a note for a seat whose player has no key yet waits (`waiting`) for `flush`. */
  async deliver(outputs, at) {
    for (const o of outputs) {
      try {
        if (o.type === 'chat.message') await this.table.send('chat.message', o.body, { to: o.to, causes: o.causes });
        else await this.table.sendSealed(o.title, o.content, o.seats, { causes: o.causes });
      } catch (x) {
        if (o.type === 'handout.send' && /published no key|no seat/.test(String(x?.message || x))) this.waiting.push({ output: o, at });
        else { this.onError?.(x); throw x; }
      }
    }
  }

  /** Seats whose notes wait for a key. */
  get waitingSeats() { return [...new Set(this.waiting.map((w) => w.output.seats[0]))]; }

  /** Sends the notes that waited, for the seats that have a key now (in order). */
  async flush() {
    const st = this.table.st;
    const keyed = (seat) => { const s = st.seats.find((x) => x.seat === seat); return !!(s && (st.keys[s.user] || []).length); };
    const still = [];
    for (const w of this.waiting) {
      if (!keyed(w.output.seats[0])) { still.push(w); continue; }
      await this.table.sendSealed(w.output.title, w.output.content, w.output.seats, { causes: w.output.causes });
    }
    this.waiting = still;
    this.sync();
  }

  /**
   * After a reload: the notes the log should have and does not (computed by replay, compared by
   * cause and seat), queued as waiting so that `flush` sends them.
   */
  findMissing() {
    const att = this.attachEntry?.id;
    const have = new Set();
    for (const e of this.entries()) if (!e.redacted && e.type === 'handout.send' && isTavernOutput(e, att)) for (const t of e.to || []) have.add(`${e.causes[1]}|${t}`);
    const queued = new Set(this.waiting.map((w) => `${w.at}|seat:${w.output.seats[0]}`));
    for (const fx of this.effects) for (const o of fx.outputs) {
      if (o.type !== 'handout.send') continue;
      const k = `${fx.at}|seat:${o.seats[0]}`;
      if (!have.has(k) && !queued.has(k)) this.waiting.push({ output: o, at: fx.at });
    }
    return this.waiting.length;
  }

  /** The session the tavern started, if it is the live one. */
  tavernSession() {
    const s = this.table.st?.session;
    if (!s?.live) return null;
    const start = [...this.entries()].reverse().find((e) => e.type === 'session.start' && !e.redacted);
    return start && isTavernOutput(start, this.attachEntry?.id) ? start : null;
  }

  async startSession() {
    const s = this.table.st?.session;
    if (s?.live) return;
    await this.table.send('session.start', { number: (s?.number || 0) + 1 }, { to: ['*'], causes: [this.attachEntry.id] });
    this.sync();
  }

  async endSession(lines) {
    const start = this.tavernSession();
    if (!start) return;
    const summary = (lines || []).join(' ').slice(0, 4000);
    await this.table.send('session.end', { number: start.body.number, ...(summary ? { summary } : {}) }, { to: ['*'], causes: [this.attachEntry.id] });
  }

  /** (Master) After the evening, or whenever: the report of where the tavern stands. */
  async report() {
    const last = this.effects.at(-1);
    if (!last) return null;
    return this.table.send('holding.report', this.H.report(last.at), { to: ['table'] });
  }
}
