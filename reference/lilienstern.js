// A table on a Lilienstern server: the sequencer and home of the party log (HTTP under
// /tabula/, lilienstern-server with LIL_TABULA=on) and its live channel (the party's realtime
// room, /rt, game `tabula`, which the server holds and announces every appended entry in).
// SPEC.md §9.2; docs/TABULA.md in sirmmo/lilienstern for the server's side.
//
//   const pid = (await createParty({ url, token, name: 'The Crows', model: 'blades', ruleset: 'bitd' })).id;
//   const { invite } = await invite({ url, token, pid });                 // (master) for one seat
//   await takeSeat({ url, token: anaToken, invite, character: { id: 'c1', format: 'foundry:blades-in-the-dark', rev: 0, name: 'Isra' } });
//   const t = new LiliensternTable({ url, token, pid, model, packages, keys });
//   await t.connect();                         // the party, the log folded, the room joined
//   t.onEntry((e) => ...);                     // every entry folded, live or caught up
//   await t.send('time.advance', { by: [{ unit: 'day', n: 7 }] }, { to: ['*'] });
//   await t.claimSeat();  await t.claimScribe();
//
// Dependency-free: fetch and WebSocket (browsers, Node 22). The same class runs on AOTM's
// endpoints (or the mocks) when given `http` and `room` instead of `url`: then the client
// announces its own entries, as SPEC §9.2 asks of clients when the sequencer does not.
import { TableClient, ROOM } from './client.js';
import { withSheets } from './table.js';

export const GAME = 'tabula';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const netError = (why) => Object.assign(new Error(`the server cannot be reached: ${why}`), { code: 'net' });

/** The realtime endpoint of a server's HTTP base URL: https://x → wss://x/rt. */
export const roomUrl = (url) => `${url.replace(/\/+$/, '').replace(/^http/, 'ws')}/rt`;

/**
 * A Lilienstern server's /tabula/ endpoints in the shape TableClient calls a sequencer:
 * `request(method, path, { body })` → `{ status, body }`, paths as in integrations/aotm.md
 * (`/parties/{pid}/log`...). A log read is paged until it reaches the head. `token`: a bearer
 * token, or a function that gives one (an OIDC client refreshing it).
 */
export class LiliensternHTTP {
  constructor({ url, token = null, fetch = globalThis.fetch.bind(globalThis), page = 500 }) {
    Object.assign(this, { url: url.replace(/\/+$/, ''), token, fetchFn: fetch, page });
  }

  async bearer() { return typeof this.token === 'function' ? this.token() : this.token; }

  async raw(method, path, body = null) {
    const token = await this.bearer();
    let r;
    try {
      r = await this.fetchFn(`${this.url}/tabula${path}`, {
        method,
        headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== null ? { 'content-type': 'application/json' } : {}) },
        ...(body !== null ? { body: JSON.stringify(body) } : {}),
      });
    } catch (e) {
      throw netError(e.message);
    }
    const text = await r.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = { code: 'json', why: text.slice(0, 200) }; }
    return { status: r.status, body: json };
  }

  async request(method, path, { body = null } = {}) {
    const log = /^\/parties\/[^/]+\/log$/.test(path);
    if (method === 'GET' && log) {
      let after = Number(body?.after || 0);
      const entries = [];
      for (;;) {
        const r = await this.raw('GET', `${path}?after=${after}&limit=${this.page}`);
        if (r.status !== 200) return r;
        entries.push(...r.body.entries);
        after += r.body.entries.length;
        if (!r.body.entries.length || after >= r.body.rev) return { status: 200, body: { ...r.body, entries } };
      }
    }
    if (method === 'GET') return this.raw('GET', path);
    return this.raw(method, path, body);
  }
}

/**
 * A realtime room on a Lilienstern server (docs/REALTIME.md), with what Tabula uses: join,
 * `on('event' | 'welcome' | 'lost' | 'back' | 'gap' | 'ended' | 'error')`, send, claim, release,
 * leave. Every event reaches 'event' once, in order, also across reconnects (it says hello
 * again with the last seq it has); sends made while disconnected go after the next welcome.
 */
export class LiliensternRoom {
  constructor(url, { game = GAME, token, name = '', color = '', WebSocket: WS = globalThis.WebSocket } = {}) {
    Object.assign(this, { url, game, token, name, color, WS });
    this.you = 0; this.host = 0; this.room = ''; this.meta = null; this.seq = 0;
    this.claims = new Map(); this.peers = new Map();
    this.connected = false; this.closed = false;
    this.queue = []; this.pending = new Map(); this._on = {}; this.backoff = 500;
  }

  on(type, fn) { (this._on[type] ||= []).push(fn); return () => { this._on[type] = this._on[type].filter((f) => f !== fn); }; }
  emit(type, ...a) { for (const f of this._on[type] || []) { try { f(...a); } catch (e) { this.lastError = e; } } }

  /** Joins room `code`; resolves to the welcome. */
  join(code) {
    this.room = code;
    return new Promise((resolve, reject) => { this.waiting = { resolve, reject }; this.open(); });
  }

  open() {
    if (this.closed) return;
    let ws;
    try { ws = new this.WS(this.url); } catch (e) { this.fail(netError(e.message)); return; }
    this.ws = ws;
    ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', v: 1, game: this.game, room: this.room, token: this.token, name: this.name, color: this.color, have: this.seq }));
    ws.onmessage = (m) => this.onMessage(JSON.parse(typeof m.data === 'string' ? m.data : String(m.data)));
    ws.onclose = () => {
      if (this.ws !== ws) return;
      const was = this.connected;
      this.connected = false;
      if (this.waiting && !was) { this.fail(netError('closed')); return; }
      if (this.closed) return;
      if (was) this.emit('lost');
      setTimeout(() => this.open(), this.backoff);
      this.backoff = Math.min(this.backoff * 2, 10_000);
    };
    ws.onerror = () => {};
  }

  fail(err) {
    const w = this.waiting;
    this.waiting = null;
    if (w) w.reject(err); else this.emit('error', err);
  }

  onMessage(m) {
    switch (m.t) {
      case 'welcome': {
        const back = this.seq > 0;
        Object.assign(this, { you: m.you, host: m.host, meta: m.meta, connected: true, backoff: 500 });
        this.claims = new Map(Object.entries(m.claims || {}).map(([k, v]) => [k, v]));
        for (const p of m.peers || []) this.peers.set(p.id, p);
        if (back && m.first > this.seq + 1) this.emit('gap', { first: m.first, have: this.seq });
        for (const e of m.events || []) this.deliver(e);
        const q = this.queue; this.queue = [];
        for (const x of q) this.ws.send(JSON.stringify(x));
        if (this.waiting) { const w = this.waiting; this.waiting = null; w.resolve(m); }
        this.emit(back ? 'back' : 'welcome', m);
        return;
      }
      case 'ev': this.deliver(m); return;
      case 'presence': this.peers.set(m.id, m); this.emit('presence', m); return;
      case 'claimed': {
        const p = this.pending.get(m.res);
        if (p) { this.pending.delete(m.res); p({ ok: m.owner === this.you, owner: m.owner }); }
        return;
      }
      case 'err': {
        const err = Object.assign(new Error(m.msg), { code: m.code, re: m.re, res: m.res });
        if (m.res && this.pending.has(m.res)) { const p = this.pending.get(m.res); this.pending.delete(m.res); p({ ok: false, owner: 0, error: err }); return; }
        // The room ended (a day passed, or the server restarted: a reconnect finds no room).
        const gone = m.code === 'no-room' && m.re === 'hello' && !this.waiting;
        if (m.code === 'ended' || m.code === 'replaced' || m.code === 'kicked' || gone) {
          this.closed = true; this.connected = false;
          try { this.ws.close(); } catch { /* gone */ }
          this.emit('ended', err);
        }
        this.fail(err);
        return;
      }
      default:
    }
  }

  deliver(e) {
    if (e.seq <= this.seq) return;
    this.seq = e.seq;
    if (e.type === 'claim') {
      this.claims.set(e.data.res, e.from);
      const p = e.from === this.you && this.pending.get(e.data.res);
      if (p) { this.pending.delete(e.data.res); p({ ok: true, owner: this.you }); }
    }
    if (e.type === 'release') this.claims.delete(e.data.res);
    if (e.type === 'meta') this.meta = e.data;
    this.emit('event', e);
  }

  put(msg) {
    if (this.connected && this.ws?.readyState === 1) this.ws.send(JSON.stringify(msg)); else this.queue.push(msg);
  }

  send(type, data) { this.put({ t: 'ev', type, data }); }

  claim(res, data = null) {
    return new Promise((resolve) => { this.pending.set(res, resolve); this.put({ t: 'claim', res, data }); });
  }

  release(res) { this.put({ t: 'release', res }); }

  leave() {
    this.closed = true;
    if (this.connected) try { this.ws.send(JSON.stringify({ t: 'leave' })); } catch { /* gone */ }
    try { this.ws?.close(); } catch { /* gone */ }
    this.connected = false;
  }
}

const http = (o) => (o.http || new LiliensternHTTP({ url: o.url, token: o.token, fetch: o.fetch }));
const ok = (r) => {
  if (r.status >= 300) throw Object.assign(new Error(`${r.status} ${r.body?.code}: ${r.body?.why}`), { status: r.status, body: r.body });
  return r.body;
};

/** A new party on the server, the caller its master. Returns the party (`id`, roster, `rev`). */
export async function createParty(o) {
  const { name, model, ruleset, world, id } = o;
  return ok(await http(o).raw('POST', '/parties', { name, model, ruleset, ...(world ? { world } : {}), ...(id ? { id } : {}) })).party;
}

/** (Master) An invitation to a seat: `{ seat, invite, expires }`; the code is shown once. */
export async function invite(o) {
  return ok(await http(o).raw('POST', `/parties/${o.pid}/invites`, { ...(o.seat ? { seat: o.seat } : {}), ...(o.ttl ? { ttl: o.ttl } : {}) }));
}

/** Takes the seat an invitation (`<party>~<secret>`) names, with a character {id, format, rev, name}. */
export async function takeSeat(o) {
  const pid = o.pid || String(o.invite).split('~')[0];
  return ok(await http(o).raw('POST', `/parties/${pid}/seats`, { invite: o.invite, character: o.character }));
}

/** The party as the caller sees it (roster, rev, head, the caller's role and seats). */
export async function partyOf(o) { return ok(await http(o).raw('GET', `/parties/${o.pid}`)); }

/**
 * (Master) An app token for one app of this party, such as the scribe (integrations/ttt.md §1):
 * `{ app: 'scribe', scope?: ['transcript:write', 'context:read'], ttl?: seconds, label? }` →
 * `{ id, app, scope, expires, token }`. The token (`lilapp.<party>.<id>.<secret>`) is shown once.
 */
export async function appToken(o) {
  const { app = 'scribe', scope, ttl, label } = o;
  return ok(await http(o).raw('POST', `/parties/${o.pid}/apps`, { app, ...(scope ? { scope } : {}), ...(ttl ? { ttl } : {}), ...(label ? { label } : {}) }));
}

/** (Master) Revokes an app token by its id: it stops working at once. */
export async function revokeApp(o) { return ok(await http(o).raw('DELETE', `/parties/${o.pid}/apps/${o.id}`)); }

/**
 * A table on a Lilienstern server, for the master, a player, or a holding's app. Options:
 * `url` and `token` (or `http`, any sequencer with TableClient's `request`), `pid`, `model` and
 * `packages` (the system model, for the fold), `keys` (device keys: handouts, offline entries),
 * `sheets` ({cid: {format, rev, data}}: the sheets this device holds, folded with their patches),
 * `peerToken` (this device in the room: 8 to 64 letters and digits, kept across reloads),
 * `room` (a joined room instead of the server's), `name`.
 */
export class LiliensternTable {
  constructor(o) {
    this.o = o;
    this.http = http(o);
    this.pid = o.pid;
    this.client = null;
    this.rt = null;
    this.listeners = [];
    this.onLog = o.onLog || (() => {});
  }

  get st() { return this.client.st; }
  get context() { return this.client.context; }
  get role() { return this.client?.who.role; }
  get seat() { return this.client?.view().seat; }
  get offline() { return !!this.client?.offline; }

  onEntry(fn) { this.listeners.push(fn); if (this.client) this.client.onEntry(fn); }

  /** Reads the party, folds its log, and joins its room (unless `room: false`). */
  async connect({ room = true } = {}) {
    const party = ok(await this.http.request('GET', `/parties/${this.pid}`));
    this.party = party;
    const you = party.you || { role: 'player', user: this.o.user, seats: [] };
    const who = { role: you.role, ...(you.seats?.[0] ? { seat: you.seats[0] } : {}) };
    this.client = new TableClient({
      aotm: this.http, pid: this.pid, user: you.user, who, model: this.o.model, packages: this.o.packages || {},
      keys: this.o.keys || null, idgen: this.o.idgen || null, announce: !!this.o.room && !this.o.url,
      ...(this.o.now ? { now: this.o.now } : {}),
    });
    for (const f of this.listeners) this.client.onEntry(f);
    if (this.o.sheets) withSheets(this.client.st, this.o.sheets);
    await this.client.refresh();
    if (room) await this.joinRoom();
    return this;
  }

  /** The party's room: the server's (it opens one when the last has ended), or the one given. */
  async joinRoom() {
    let rt = this.o.room;
    if (!rt) {
      const { room, ticket } = ok(await this.http.request('GET', `/parties/${this.pid}/room`));
      const peerToken = this.o.peerToken || Array.from(globalThis.crypto.getRandomValues(new Uint8Array(12)), (b) => (b % 36).toString(36)).join('');
      // A page whose origin the server does not list joins with the room's ticket (a server
      // with LIL_TABULA_ANY_ORIGIN=on gives one; a listed page needs none). SPEC §9.2.
      const url = ticket ? `${roomUrl(this.http.url)}?ticket=${encodeURIComponent(ticket)}` : roomUrl(this.http.url);
      rt = new LiliensternRoom(url, { token: peerToken, name: this.o.name || this.client.user || '', WebSocket: this.o.WebSocket });
      await rt.join(room);
      rt.on('back', () => this.sync().catch((e) => this.onLog(e)));
      rt.on('gap', () => this.client.refresh().catch((e) => this.onLog(e)));
      rt.on('ended', () => { if (!this.closed) this.joinRoom().catch((e) => this.onLog(e)); });
    }
    this.rt = rt;
    this.client.attachRoom(rt);
    // A late joiner of a room still checks the room's past entries against the chain.
    return rt;
  }

  /** Sends an entry (commit by default; see TableClient.send for `to`, `causes`, `ifHead`). */
  send(type, body, opts = {}) { return this.client.send(type, body, opts); }
  propose(type, body, opts = {}) { return this.client.send(type, body, { ...opts, mode: 'propose' }); }
  accept(ref, opts = {}) { return this.client.send('accept', { ref }, { to: ['table'], causes: [ref], ...opts }); }
  reject(ref, code = 'denied', why = '', opts = {}) { return this.client.send('reject', { ref, code, ...(why ? { why } : {}) }, { to: ['table'], causes: [ref], ...opts }); }
  withdraw(ref) { return this.reject(ref, 'withdrawn'); }

  /** Waits until the fold reaches `rev`: live from the room, else by catching up after `ms`. */
  async until(rev, ms = 3000) {
    const end = Date.now() + ms;
    while (this.client.st.rev < rev && Date.now() < end) await sleep(20);
    if (this.client.st.rev < rev) await this.client.refresh();
    if (this.client.st.rev < rev) throw new Error(`still at ${this.client.st.rev}, not ${rev}`);
    return this.client.st;
  }

  /** The device that speaks for a seat at the table (one per seat, first come). */
  claimSeat(seat = this.seat) { return this.rt.claim(`seat:${seat}`, { user: this.client.user }); }
  /** The one device that uploads provisional entries (the master's). */
  claimScribe() { return this.rt.claim('scribe', { user: this.client.user }); }

  /** Plays on without the server (entries become signed provisional ones), or comes back. */
  goOffline() { this.client.offline = true; }
  async goOnline() { this.client.offline = false; return this.sync(); }

  /**
   * Catches up: (the scribe) uploads the outbox, conflicts becoming rejects in the log
   * (SPEC §9.4), then folds what the log has beyond this client's head.
   */
  async sync() {
    let r = { results: [] };
    if (this.client.outbox.length && this.role === 'master' && !this.client.offline) r = await this.client.flush();
    await this.client.refresh();
    return r;
  }

  /** Opens a sealed handout for this device (null if it is not for it). */
  open(entry) { return this.client.open(entry); }

  close() {
    this.closed = true;
    try { this.rt?.leave(); } catch { /* gone */ }
  }
}

export { ROOM };
