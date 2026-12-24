// A client at a table: the master's, a player's, TTT's, a holding service's. It keeps the fold
// of the party log, sends entries through AOTM (the sequencer) and tells the live room, and
// falls back to provisional, signed entries when AOTM cannot be reached. SPEC.md, "Transports".
//
//   const c = new TableClient({ aotm, pid, user: 'marco', who: { role: 'master' }, model, packages, keys });
//   await c.refresh();                         // fold the log so far
//   await c.loadSheets();                      // (master) the seated characters' sheets
//   c.attachRoom(rt);                          // a joined realtime room (Lilienstern, or the mock)
//   const e = await c.send('time.advance', { by: [{ unit: 'day', n: 7 }] });
import { makeEntry, entryHash, verifyChain } from './envelope.js';
import { newTable, fold, contextFor, withSheets } from './table.js';
import { lowerEffects } from './patch.js';
import { sealHandout, openHandout, signEntry } from './seal.js';
import { clone } from './canonical.js';

/** Room event types (Lilienstern: a word of at most 24 letters, digits and dashes). */
export const ROOM = { entry: 'tabula', provisional: 'tabula-prov', hello: 'tabula-hello' };
const INLINE = 1800; // bytes of an entry carried inline in a room event (the room's limit is 2 KB)

export class TableClient {
  constructor({ aotm, pid, user = null, token = null, who, model, packages = {}, keys = null, app = null, now = () => new Date().toISOString(), idgen = null, announce = true }) {
    Object.assign(this, { aotm, pid, user, token, who, model, packages, keys, app, now, idgen });
    /** Whether this client tells the room about its entries (false where the sequencer does, as a Lilienstern server does). */
    this.announcing = announce;
    /** True while this client cannot reach AOTM (its network, not AOTM's fault). */
    this.offline = false;
    this.st = newTable(pid, model);
    this.rt = null;
    this.outbox = []; // provisional entries (signed), while AOTM is out of reach
    this.seen = new Set();
    this.listeners = [];
  }

  get env() { return { model: this.model, packages: this.packages }; }
  get context() { return contextFor(this.st, this.env, this.view()); }
  view() {
    const seat = this.who.seat || this.st.seats.find((s) => s.user === this.user)?.seat;
    return { role: this.who.role, ...(seat ? { seat } : {}), ...(this.who.holding ? { holding: this.who.holding } : {}) };
  }

  onEntry(fn) { this.listeners.push(fn); }

  async call(method, path, body) {
    if (this.offline) throw Object.assign(new Error('AOTM is unreachable'), { code: 'net' });
    const r = await this.aotm.request(method, path, { user: this.user, token: this.token, body });
    if (r.status >= 300) throw Object.assign(new Error(`${r.status} ${r.body.code}: ${r.body.why}`), { status: r.status, body: r.body });
    return r.body;
  }

  /** Folds every entry after the last one this client has (one refresh at a time). */
  refresh() {
    const run = (this._lock || Promise.resolve()).then(() => this._refresh());
    // A failed refresh (out of reach, say) does not stop the ones after it.
    this._lock = run.catch(() => {});
    return run;
  }

  async _refresh() {
    const r = await this.call('GET', `/parties/${this.pid}/log`, { after: this.st.rev });
    // The room may have handed us some of them meanwhile.
    const fresh = r.entries.filter((e) => e.seq > this.st.rev);
    const chain = verifyChain(fresh, this.st.head, this.st.rev + 1);
    if (!chain.ok) throw new Error(`the log does not chain at ${chain.at}: ${chain.why}`);
    for (const e of fresh) this.take(e);
    return this.st;
  }

  take(e) {
    if (e.seq <= this.st.rev) return;
    fold(this.st, e, this.env);
    if (!e.redacted) for (const f of this.listeners) f(e, this);
  }

  /** (Master, or AOTM-trusted readers) the seated characters' current sheets. */
  async loadSheets() {
    const sheets = {};
    for (const s of this.st.seats) {
      const c = await this.call('GET', `/characters/${s.character.id}`);
      const { _rev, ...data } = c;
      sheets[s.character.id] = { format: s.character.format, rev: _rev, data };
    }
    withSheets(this.st, sheets);
  }

  from() {
    const seat = this.who.role === 'player' ? this.view().seat : this.who.seat;
    return {
      role: this.who.role,
      ...(this.user && this.who.role !== 'app' ? { user: this.user } : {}),
      ...(seat ? { seat } : {}),
      ...(this.app ? { app: this.app } : {}),
      ...(this.who.holding ? { holding: this.who.holding } : {}),
      ...(this.keys ? { device: this.keys.kid } : {}),
    };
  }

  draft(type, body, { mode = 'commit', to = ['table'], causes = [], refs = [], id = null } = {}) {
    return makeEntry({ party: this.pid, type, body, mode, to, causes, refs, id: id || (this.idgen ? this.idgen(type) : null), from: this.from(), game: this.st.calendar.now, real: this.now() });
  }

  /**
   * Sends an entry: the sequencer sequences it, this client folds it and tells the room.
   * `opts.ifHead`: only if the log is still at this client's head (otherwise a 409 error).
   */
  async send(type, body, opts = {}) {
    const e = this.draft(type, body, opts);
    try {
      const r = await this.call('POST', `/parties/${this.pid}/log`, { entry: e, ...(opts.ifHead ? { ifHead: this.st.head } : {}) });
      await this.refresh();
      this.announce(r.entry);
      return r.entry;
    } catch (x) {
      if (x.code !== 'net') throw x;
      return this.provisional(e);
    }
  }

  /**
   * Tells the live room about a sequenced entry: inline when it is small and addressed to the
   * whole table, otherwise a pointer (readers fetch it, and the sequencer gives each its view).
   */
  announce(s) {
    if (!this.rt || !this.announcing) return;
    const text = JSON.stringify(s);
    const open = (s.to || []).some((t) => t === '*' || t === 'table');
    this.rt.send(ROOM.entry, { seq: s.seq, id: s.id, hash: s.hash, ...(open && text.length <= INLINE ? { entry: s } : {}) });
  }

  attachRoom(rt) {
    this.rt = rt;
    rt.on('event', (ev) => { this.inbox = (this.inbox || Promise.resolve()).then(() => this.onRoom(ev)).catch((err) => { this.lastError = err; }); });
  }

  async onRoom(ev) {
    const d = ev.data || {};
    if (ev.type === ROOM.entry) {
      if (d.seq <= this.st.rev) return;
      // Fast path: the next entry, inline, chaining onto our head. Otherwise ask AOTM.
      await (this._lock || Promise.resolve());
      if (d.seq <= this.st.rev) return;
      if (d.entry && d.seq === this.st.rev + 1 && d.entry.prev === this.st.head && entryHash(d.entry) === d.entry.hash && d.entry.hash === d.hash) this.take(d.entry);
      else {
        try { await this.refresh(); } catch (x) { if (x.code !== 'net') throw x; }
      }
    } else if (ev.type === ROOM.provisional && this.who.role === 'master' && ev.from !== this.rt.you) {
      // A player's signed proposal while AOTM is out of reach: the master keeps it to upload.
      if (!this.outbox.some((x) => x.id === d.entry?.id)) this.outbox.push(d.entry);
    }
  }

  /** An entry made while AOTM is out of reach: signed, kept, and shown to the room. */
  async provisional(e) {
    if (!this.keys) throw new Error('offline, and no device keys to sign with');
    if (this.who.role !== 'master' && e.mode !== 'propose' && e.type !== 'key.publish') throw new Error('offline, a player can only propose');
    const signed = await signEntry(this.keys, e);
    if (this.who.role === 'master') this.outbox.push(signed);
    if (this.rt) this.rt.send(ROOM.provisional, { entry: signed });
    return { ...signed, provisional: true };
  }

  /** (Master) uploads the provisional entries once AOTM is back; returns AOTM's results. */
  async flush() {
    if (!this.outbox.length) return { results: [] };
    const entries = this.outbox.slice();
    const r = await this.call('POST', `/parties/${this.pid}/log/batch`, { entries });
    this.outbox = this.outbox.filter((x) => !entries.includes(x));
    await this.refresh();
    return r;
  }

  // ---------------------------------------------------------------- helpers for the master

  /** Writes effects on characters to their sheets: one character.patch per character. */
  async patchFor(effects, cause) {
    const sheets = Object.fromEntries(Object.entries(this.st.sheets).map(([k, v]) => [k, v]));
    const bodies = lowerEffects(this.model, sheets, effects, cause.id);
    const out = [];
    for (const b of bodies) out.push(await this.send('character.patch', b, { causes: [cause.id], to: ['master', ...this.seatsOf(b.character).map((s) => `seat:${s}`)] }));
    return out;
  }

  seatsOf(cid) { return this.st.seats.filter((s) => s.character?.id === cid).map((s) => s.seat); }

  // ---------------------------------------------------------------- handouts

  /** Publishes this device's public keys. */
  publishKeys() { return this.send('key.publish', { keys: [this.keys.public] }, { to: ['*'] }); }

  /** Sends a handout sealed for seats (the master is always a recipient). */
  async sendSealed(title, content, seats, { id = null, causes = [] } = {}) {
    const recipients = [{ to: 'master', keys: this.st.keys[this.st.master.user] || [] }];
    for (const s of seats) {
      const seat = this.st.seats.find((x) => x.seat === s);
      if (!seat) throw new Error(`no seat ${s}`);
      const keys = this.st.keys[seat.user] || [];
      if (!keys.length) throw new Error(`seat ${s} has published no key`);
      recipients.push({ to: `seat:${s}`, keys });
    }
    const draft = this.draft('handout.send', {}, { to: ['master', ...seats.map((s) => `seat:${s}`)], id, causes });
    const { sealed, salt } = await sealHandout(this.keys, draft.id, content, recipients.filter((r) => r.keys.length));
    draft.body = { title, sealed };
    let r;
    try {
      r = await this.call('POST', `/parties/${this.pid}/log`, { entry: draft });
    } catch (x) {
      if (x.code !== 'net') throw x;
      return { entry: await this.provisional(draft), salt };
    }
    await this.refresh();
    this.announce(r.entry);
    return { entry: r.entry, salt };
  }

  /** Opens a sealed handout entry with this device's keys (null if not for it). */
  async open(entry) {
    const sender = (this.st.keys[entry.auth.user] || []).find((k) => k.kid === entry.body.sealed.from);
    if (!sender) return null;
    return openHandout(this.keys, entry.id, entry.body.sealed, sender);
  }

  /** The log entries this client folded (for helpers): fetched again from AOTM. */
  async entries() { return (await this.call('GET', `/parties/${this.pid}/log`, { after: 0 })).entries; }

  snapshot() { return clone(this.st); }
}
