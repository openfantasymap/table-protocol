// An in-memory stand-in for Lilienstern's realtime rooms (wss://lilienstern.fantasymaps.org/rt,
// docs/REALTIME.md in Lilienstern), with the same client surface as its realtime.js for what
// Tabula uses: join, on('event'), send (ordered events, data at most 2 KB), claim/release
// (first come wins), setMeta, leave. Events get the room's seq and the server's ts, and a late
// joiner gets the room's events in its welcome. `traffic` keeps every byte the relay carried.

const WORD = /^[A-Za-z0-9-]{1,24}$/;

export class MockRelay {
  constructor() { this.rooms = new Map(); this.traffic = []; this.n = 0; }
  client(name = '') { return new MockRealtime(this, name); }
}

class MockRealtime {
  constructor(relay, name) {
    Object.assign(this, { relay, name, you: 0, host: 0, room: '', meta: null, seq: 0, claims: new Map(), connected: false });
    this._on = {};
  }

  on(type, fn) { (this._on[type] ||= []).push(fn); return () => { this._on[type] = this._on[type].filter((f) => f !== fn); }; }
  _emit(type, ...a) { for (const f of this._on[type] || []) f(...a); }

  async join(code = '', opts = {}) {
    const R = this.relay;
    let room = code && R.rooms.get(code);
    if (code && !room) throw Object.assign(new Error('no-room'), { code: 'no-room' });
    if (!room) {
      code = `T${String(++R.n).padStart(4, '0')}`;
      room = { code, game: opts.game || 'tabula', peers: [], events: [], seq: 0, meta: opts.meta || {}, claims: new Map(), next: 1 };
      R.rooms.set(code, room);
    }
    this._room = room;
    this.room = code;
    this.you = room.next++;
    if (!room.host) room.host = this.you;
    this.host = room.host;
    this.meta = room.meta;
    this.connected = true;
    room.peers.push(this);
    const past = room.events.slice();
    queueMicrotask(() => { for (const e of past) this._deliver(e); });
    this._event(0, 'join', { name: this.name });
    return { room: code, you: this.you, host: room.host, meta: room.meta, events: past, claims: Object.fromEntries(room.claims) };
  }

  _deliver(e) {
    if (e.seq <= this.seq) return;
    this.seq = e.seq;
    if (e.type === 'claim') this.claims.set(e.data.res, e.from);
    if (e.type === 'release') this.claims.delete(e.data.res);
    if (e.type === 'meta') this.meta = e.data;
    this._emit('event', e);
  }

  _event(from, type, data) {
    const room = this._room;
    const text = JSON.stringify(data ?? null);
    this.relay.traffic.push(text);
    const e = { seq: ++room.seq, ts: Date.now(), from: from || this.you, type, data: JSON.parse(text) };
    room.events.push(e);
    for (const p of room.peers) queueMicrotask(() => p._deliver(e));
    return e;
  }

  send(type, data) {
    if (!this.connected) throw Object.assign(new Error('not in a room'), { code: 'no-room' });
    if (!WORD.test(type) || ['join', 'leave', 'claim', 'release', 'host', 'meta'].includes(type)) throw Object.assign(new Error(`bad event type ${type}`), { code: 'bad' });
    if (JSON.stringify(data ?? null).length > 2048) throw Object.assign(new Error(`event ${type} is over 2 KB`), { code: 'size' });
    this._event(this.you, type, data);
  }

  async claim(res, data) {
    const room = this._room;
    if (room.claims.has(res)) return { ok: room.claims.get(res) === this.you, owner: room.claims.get(res) };
    room.claims.set(res, this.you);
    this._event(this.you, 'claim', { res, data: data ?? null });
    return { ok: true, owner: this.you };
  }

  release(res) {
    const room = this._room;
    const owner = room.claims.get(res);
    if (owner === undefined || (owner !== this.you && room.host !== this.you)) return;
    room.claims.delete(res);
    this._event(this.you, 'release', { res, owner });
  }

  async setMeta(meta) {
    if (this._room.host !== this.you) throw Object.assign(new Error('host-only'), { code: 'host-only' });
    this._room.meta = meta;
    this._event(this.you, 'meta', meta);
  }

  leave() {
    const room = this._room;
    if (!room) return;
    room.peers = room.peers.filter((p) => p !== this);
    for (const [res, o] of [...room.claims]) if (o === this.you) { room.claims.delete(res); this._event(0, 'release', { res, owner: o }); }
    this._event(this.you, 'leave', { why: 'left', name: this.name });
    this.connected = false;
  }
}
