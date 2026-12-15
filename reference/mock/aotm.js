// An in-memory stand-in for AOTM's party-log endpoints (integrations/aotm.md), for tests and for
// trying the protocol without a server. It keeps agents, characters (with a revision), parties
// and seats, and per party the log and its fold. Requests look like REST calls:
//
//   const aotm = new MockAOTM({ validator, models: { blades: loadModel('blades') } });
//   const cid = aotm.addCharacter('anna', sheet);
//   const pid = aotm.createParty({ owner: 'marco', name: 'The Crows', ruleset: 'bitd', model: 'blades' });
//   aotm.join(pid, 'anna', cid);                                          // appends party.sync
//   await aotm.request('POST', `/parties/${pid}/log`, { user: 'marco', body: { entry } });
//
// Authentication is mocked: `user` is the OIDC preferred_username a verified token would give;
// `token` is a context token this mock issued. Everything it receives and sends is kept in
// `traffic` (as JSON text), so tests can check it never saw a sealed handout's plaintext.
import { clone, hashOf, b64 } from '../canonical.js';
import { makeEntry, sequence, redact, verifyChain } from '../envelope.js';
import { newTable, fold, contextFor, withSheets } from '../table.js';
import { roleOf, mayAppend, mayRead } from '../authority.js';
import { checkPatch, diff } from '../patch.js';
import { verifyEntry } from '../seal.js';
import { detectFormat } from '../projection.js';
const SCHEMA = (name) => `https://openfantasymap.github.io/table-protocol/schemas/${name}.schema.json`;

const ok = (body, status = 200) => ({ status, body });
const no = (status, code, why, extra = {}) => ({ status, body: { code, why, ...extra } });

export class MockAOTM {
  constructor({ validator, models, url = 'https://aotm.example/api', now = () => new Date().toISOString() }) {
    Object.assign(this, { validator, models, url, now });
    this.characters = new Map(); // cid -> { id, owner, game, data, rev }
    this.parties = new Map(); // pid -> { id, owner, master, name, ruleset, model, seats: [], log: [], table }
    this.tokens = new Map(); // token -> grant
    this.traffic = [];
    this.offline = false;
    this.next = 1;
  }

  // ------------------------------------------------------------------ setup (Django's own views)

  addCharacter(owner, data) {
    const id = `c${this.next++}`;
    this.characters.set(id, { id, owner, game: data.game || '', data: { ...clone(data), aotm: id }, rev: 0 });
    return id;
  }

  createParty({ owner, name, ruleset, model, world = null }) {
    const id = `p${this.next++}`;
    const env = this.envOf(model);
    this.parties.set(id, { id, owner, master: owner, name, ruleset, model, world, seats: [], log: [], table: newTable(id, env.model), env });
    this.sync(id);
    return id;
  }

  envOf(modelId) {
    const m = this.models[modelId];
    if (!m) throw new Error(`no model ${modelId}`);
    return { model: m.model, packages: m.packages, aotm: this.url };
  }

  /** A player sits at the table with a character (PartyJoin, accepted). */
  join(pid, user, cid) {
    const p = this.parties.get(pid);
    const c = this.characters.get(cid);
    const seat = `s${p.seats.length + 1}`;
    p.seats.push({ seat, user, character: cid });
    // The table's copy of the sheet: AOTM folds character.patch into it and writes it back.
    const fmt = detectFormat(p.env.model, c.data);
    withSheets(p.table, { [cid]: { format: fmt ? fmt.id : '', rev: c.rev, data: c.data } });
    this.sync(pid);
    return seat;
  }

  /** AOTM states the party (party.sync), as it would after any change to Party or PartyJoin. */
  sync(pid) {
    const p = this.parties.get(pid);
    const body = {
      party: { name: p.name, ruleset: p.ruleset, model: p.model, ...(p.world ? { world: p.world } : {}) },
      master: { user: p.master },
      seats: p.seats.map((s) => {
        const c = this.characters.get(s.character);
        const fmt = detectFormat(p.env.model, c.data);
        return { seat: s.seat, user: s.user, character: { id: c.id, format: fmt ? fmt.id : 'unknown:unknown', rev: c.rev, name: String(c.data.name || '').slice(0, 300) } };
      }),
    };
    const e = makeEntry({ party: pid, type: 'party.sync', body, from: { role: 'aotm' }, to: ['*'], real: this.now() });
    return this.append(p, e, { aotm: true });
  }

  // ------------------------------------------------------------------ REST

  async request(method, path, { user = null, token = null, body = null } = {}) {
    if (this.offline) throw Object.assign(new Error('AOTM is unreachable'), { code: 'net' });
    this.traffic.push(JSON.stringify({ method, path, body }));
    body = clone(body);
    const bm = /^\/parties\/([^/]+)\/log\/batch$/.exec(path);
    if (bm && method === 'POST' && body) body.verified = await this.verifyAll(bm[1], body.entries || []); // never the caller's word
    const res = this.route(method, path, { user, token, body });
    this.traffic.push(JSON.stringify(res));
    return clone(res);
  }

  callerOf(user, token, pid) {
    if (token) {
      const g = this.tokens.get(token);
      if (!g || g.expires < Date.now() || (pid && g.party !== pid)) return null;
      return { grant: g, user: g.user };
    }
    return user ? { user } : null;
  }

  route(method, path, { user, token, body }) {
    let m;
    if ((m = /^\/table\/context$/.exec(path)) && method === 'GET') {
      const g = this.tokens.get(token);
      if (!g || g.expires < Date.now()) return no(401, 'token', 'unknown or expired token');
      const p = this.parties.get(g.party);
      return ok(contextFor(p.table, p.env, { role: g.role, ...(g.seat ? { seat: g.seat } : {}) }));
    }
    if ((m = /^\/characters\/([^/]+)$/.exec(path)) && method === 'PUT') return this.editCharacter(user, m[1], body?.data ?? body, { source: body?.source || 'charsheet' });
    if ((m = /^\/characters\/([^/]+)$/.exec(path)) && method === 'GET') {
      const c = this.characters.get(m[1]);
      if (!c) return no(404, 'missing', 'no such character');
      // can_read_character: the owner, or anyone at a table where it is seated.
      const seatedWith = [...this.parties.values()].some((p) => p.seats.some((s) => s.character === c.id) && (p.master === user || p.seats.some((s) => s.user === user)));
      if (c.owner !== user && !seatedWith) return no(403, 'forbidden', 'can_read_character');
      return ok({ ...clone(c.data), _rev: c.rev });
    }
    if ((m = /^\/parties\/([^/]+)$/.exec(path)) && method === 'GET') {
      // The party as the caller sees it (what LiliensternTable reads first; AOTM's party view).
      const p = this.parties.get(m[1]);
      if (!p) return no(404, 'missing', 'no such party');
      const caller = this.callerOf(user, token, p.id);
      const who = caller ? roleOf(p.table, caller) : { role: 'none' };
      if (who.role === 'none') return no(403, 'forbidden', 'not at this table');
      return ok({ id: p.id, name: p.name, model: p.model, ruleset: p.ruleset, master: p.master, seats: clone(p.table.seats), rev: p.table.rev, head: p.table.head, sequencer: 'aotm', you: { user: who.user, role: who.role, seats: who.seats || [] } });
    }
    m = /^\/parties\/([^/]+)\/(context|log|log\/batch|tokens)$/.exec(path);
    if (!m) return no(404, 'missing', `no route ${method} ${path}`);
    const p = this.parties.get(m[1]);
    if (!p) return no(404, 'missing', 'no such party');
    const caller = this.callerOf(user, token, p.id);
    if (!caller) return no(401, 'auth', 'not authenticated');
    const who = roleOf(p.table, caller);
    if (who.role === 'none') return no(403, 'forbidden', 'not at this table');
    const view = { ...who, seat: who.seat || who.seats?.[0] };

    if (m[2] === 'context' && method === 'GET') return ok(contextFor(p.table, p.env, view));
    if (m[2] === 'log' && method === 'GET') {
      const after = Number(body?.after || 0);
      return ok({ head: p.table.head, rev: p.table.rev, entries: p.log.slice(after).map((e) => (mayRead(p.table, e, who) ? e : redact(e))) });
    }
    if (m[2] === 'log' && method === 'POST') return this.post(p, body, caller);
    if (m[2] === 'log/batch' && method === 'POST') return this.batch(p, body, caller);
    if (m[2] === 'tokens' && method === 'POST') {
      if (who.role !== 'master') return no(403, 'forbidden', 'is_party_master');
      const t = b64(globalThis.crypto.getRandomValues(new Uint8Array(18))).replace(/[+/=]/g, 'x');
      const grant = { party: p.id, role: body.role || 'app', scope: body.scope || ['context:read'], user: p.master, ...(body.seat ? { seat: body.seat } : {}), ...(body.holding ? { holding: body.holding } : {}), expires: Date.now() + (body.ttl || 12 * 3600) * 1000 };
      this.tokens.set(t, grant);
      return ok({ token: t, context: `${this.url}/table/context?token=${t}`, log: `${this.url}/parties/${p.id}/log`, expires: new Date(grant.expires).toISOString() }, 201);
    }
    return no(405, 'method', `${method} ${path}`);
  }

  /**
   * PUT /characters/{cid}: an edit made outside the log (the sheet app, a VTT, an import). AOTM
   * checks can_edit_character, bumps the revision, and records the diff as a character.patch
   * with origin external in every party where the character is seated, authored by the editor
   * (SPEC §12.5).
   */
  editCharacter(user, cid, data, { source = 'charsheet' } = {}) {
    const c = this.characters.get(cid);
    if (!c) return no(404, 'missing', 'no such character');
    const seatedFor = [...this.parties.values()].filter((p) => p.seats.some((s) => s.character === cid && s.user === user));
    if (c.owner !== user && !seatedFor.length) return no(403, 'forbidden', 'can_edit_character');
    const next = { ...clone(data), aotm: cid, game: data.game || c.game };
    const ops = diff(c.data, next);
    if (!ops.length) return ok({ rev: c.rev, unchanged: true });
    const recorded = [];
    const baseRev = c.rev;
    for (const p of [...this.parties.values()].filter((x) => x.seats.some((s) => s.character === cid))) {
      const sh = p.table.sheets[cid];
      const body = { character: cid, format: sh?.format || 'unknown:unknown', base: { rev: baseRev }, ops, origin: 'external', source, result: { rev: baseRev + 1, hash: hashOf(next) }, reason: `edited in ${source}` };
      const who = roleOf(p.table, { user });
      const from = who.role === 'none' ? { role: 'aotm', user } : { role: who.role, user, ...(who.seats?.length ? { seat: p.seats.find((s) => s.character === cid && s.user === user)?.seat || who.seats[0] } : {}) };
      const e = makeEntry({ party: p.id, type: 'character.patch', body, from, to: ['master', ...p.seats.filter((s) => s.character === cid).map((s) => `seat:${s.seat}`)], real: this.now() });
      const r = this.append(p, e, who.role === 'none' ? { aotm: true } : { user }, {}, { internal: true });
      if (r.status !== 201) return r;
      recorded.push(r.body.entry.seq);
    }
    if (!recorded.length) { c.data = next; c.rev += 1; }
    return ok({ rev: c.rev, recorded });
  }

  /** POST /parties/{pid}/log { entry, ifHead? } */
  post(p, body, caller) {
    const e = body?.entry;
    if (!e) return no(400, 'invalid', 'no entry');
    const dup = p.log.find((x) => x.id === e.id);
    if (dup) return ok({ entry: dup, duplicate: true });
    if (body.ifHead !== undefined && body.ifHead !== p.table.head) return no(409, 'head', 'the log moved on', { head: p.table.head, rev: p.table.rev });
    return this.append(p, e, caller);
  }

  /** Validates, authorises, checks and sequences one entry. */
  append(p, e, caller, extraAuth = {}, { internal = false } = {}) {
    if (e.seq !== undefined || e.hash !== undefined) return no(400, 'invalid', 'the sender does not write seq or hash');
    const errors = this.validator.validate(SCHEMA('envelope'), e);
    if (errors.length) return no(422, 'schema', errors.slice(0, 3).map((x) => `${x.path} ${x.message}`).join('; '), { errors });
    const who = roleOf(p.table, caller);
    const may = mayAppend(p.table, e, who, { internal });
    if (!may.ok) return no(403, may.code, may.why);
    // Sheet patches: AOTM holds the sheets, so it runs the format's adapter.
    const patchBody = e.type === 'character.patch' ? e.body : e.type === 'accept' && p.table.proposals[e.body.ref]?.type === 'character.patch' ? p.table.proposals[e.body.ref].entry.body : null;
    if (patchBody && !may.external && (e.mode === 'commit' || e.type === 'accept')) {
      const c = this.characters.get(patchBody.character);
      if (!c) return no(404, 'missing', 'no such character');
      if (patchBody.base.rev !== c.rev) return no(409, 'conflict', `the sheet is at rev ${c.rev}, not ${patchBody.base.rev}`, { rev: c.rev });
      const r = checkPatch(p.env.model, c.data, patchBody, { self: !!may.self && e.type !== 'accept' });
      if (!r.ok) return no(422, r.errors[0].code, r.errors.map((x) => x.message).join('; '), { errors: r.errors });
    }
    const seq = p.log.length + 1;
    const auth = { by: 'aotm', user: who.user, role: who.role, ...(e.from.seat ? { seat: e.from.seat } : {}), at: this.now(), ...extraAuth };
    const s = sequence(e, { seq, prev: p.table.head, auth });
    // The fold must take it without errors: a transfer from an empty store, an unknown
    // declaration... are refused here rather than logged.
    const trial = clone(p.table);
    const before = trial.errors.length;
    fold(trial, s, p.env);
    if (trial.errors.length > before) return no(422, 'invalid', trial.errors.slice(before).map((x) => x.why).join('; '));
    p.table = trial;
    p.log.push(s);
    for (const [cid, sh] of Object.entries(p.table.sheets)) {
      const c = this.characters.get(cid);
      if (c && sh.rev !== c.rev) { c.data = clone(sh.data); c.rev = sh.rev; }
    }
    return ok({ entry: s }, 201);
  }

  /**
   * POST /parties/{pid}/log/batch { entries: [...] }: what the master's client made while AOTM
   * was out of reach. Each entry is signed by its sender's device (a key it published in the
   * log); each is checked again as if just sent. One that no longer holds (a sheet changed in
   * the meantime, a store ran out) is not appended: AOTM appends a reject with code conflict.
   */
  batch(p, body, caller) {
    const who = roleOf(p.table, caller);
    if (who.role !== 'master') return no(403, 'forbidden', 'only the master uploads offline entries');
    const results = [];
    for (const raw of body.entries || []) {
      const { sig, ...e } = raw;
      const keys = p.table.keys[e.from.user] || [];
      const key = keys.find((k) => k.kid === sig?.kid);
      if (!key || !verifySync(raw, key, body.verified)) { results.push({ id: e.id, status: 'refused', why: 'bad or unknown signature' }); continue; }
      const dup = p.log.find((x) => x.id === e.id);
      if (dup) { results.push({ id: e.id, status: 'duplicate', seq: dup.seq }); continue; }
      const r = this.append(p, raw.sig ? withoutSeq(raw) : e, { user: e.from.user }, { provisional: true });
      if (r.status === 201) results.push({ id: e.id, status: 'appended', seq: r.body.entry.seq });
      else {
        const j = makeEntry({ party: p.id, type: 'reject', body: { ref: e.id, code: 'conflict', why: r.body.why.slice(0, 4000) }, from: { role: 'aotm' }, to: ['table'], real: this.now() });
        // The reject is AOTM's own record that an offline entry did not make it.
        const s = sequence(j, { seq: p.log.length + 1, prev: p.table.head, auth: { by: 'aotm', user: 'aotm', role: 'aotm', at: this.now() } });
        fold(p.table, s, p.env);
        p.log.push(s);
        results.push({ id: e.id, status: 'conflict', why: r.body.why, reject: s.seq });
      }
    }
    return ok({ results, head: p.table.head, rev: p.table.rev });
  }

  /** The party's log and head, for tests. */
  logOf(pid) { return this.parties.get(pid).log; }
  tableOf(pid) { return this.parties.get(pid).table; }
  checkChain(pid) { return verifyChain(this.parties.get(pid).log); }
}

const withoutSeq = (e) => { const { seq, prev, auth, hash, ...rest } = e; return rest; };

function verifySync(raw, key, verified) {
  return !!verified && verified[raw.id] === true;
}

/** Checks every offline entry's signature against the keys its sender published in the log. */
MockAOTM.prototype.verifyAll = async function verifyAll(pid, entries) {
  const p = this.parties.get(pid);
  const verified = {};
  for (const e of entries) {
    const key = p && (p.table.keys[e.from?.user] || []).find((k) => k.kid === e.sig?.kid);
    verified[e.id] = !!key && await verifyEntry(e, key);
  }
  return verified;
};

export { hashOf };
