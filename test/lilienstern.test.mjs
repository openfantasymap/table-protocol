// The Lilienstern client (reference/lilienstern.js), one downtime story told twice: over the
// mocks (AOTM's log, the relay's room; the clients announce their entries) and over a real
// lilienstern-server (the sequencer and the room's announcer), started and stopped by its PID.
//
// The server part runs when LIL_BIN names a built lilienstern-server (with Tabula: it is started
// with LIL_TABULA=on and the test-only LIL_TABULA_DEV_UNSIGNED=1), or LIL_URL a running one.
//   LIL_BIN=/lil/lilienstern-server npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { loadModel, loadValidator, samples } from '../reference/node.js';
import { MockAOTM } from '../reference/mock/aotm.js';
import { MockRelay } from '../reference/mock/relay.js';
import { LiliensternTable, createParty, invite, takeSeat, partyOf, appToken, revokeApp } from '../reference/lilienstern.js';
import { makeDeviceKeys } from '../reference/seal.js';
import { verifyChain } from '../reference/envelope.js';
import { lowerEffects } from '../reference/patch.js';
import { project } from '../reference/projection.js';
import { stores } from '../reference/holding.js';
import { clone, b64 } from '../reference/canonical.js';

const MODEL = 'dnd-5.2';
const loaded = loadModel(MODEL);
const { model, packages } = loaded;
const sheet = () => clone(samples(MODEL).find((s) => s.file === 'foundry-dnd5e.json').sheet);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const POTION = { kind: 'item', id: 'srd:potion-of-healing', name: 'Potion of Healing', qty: 1 };
const potions = (st, cid) => project(model, st.sheets[cid].data).inventory.filter((x) => x.name === POTION.name).reduce((a, b) => a + b.qty, 0);

/**
 * The story. `make()` gives { pid, cid, table(user, extra) } where table() is a connected-to-be
 * LiliensternTable for a user (mira: the master; ana: the player in seat s1 with character cid).
 */
async function story(make, { server = false } = {}) {
  const { pid, cid, table, restart } = await make();
  const mira = table('mira', { keys: await makeDeviceKeys('mira-k1', 'laptop') });
  const ana = table('ana', { keys: await makeDeviceKeys('ana-k1', 'phone'), sheets: { [cid]: { format: 'foundry:dnd5e', rev: 0, data: sheet() } } });
  const ana2 = table('ana', {});
  const seen = [];
  ana.onEntry((e) => seen.push(e.seq));
  await mira.connect();
  await ana.connect();
  await ana2.connect();
  const live = [];
  ana.rt.on('event', (e) => { if (e.type === 'tabula') live.push(e); });
  assert.equal(mira.role, 'master');
  assert.equal(ana.role, 'player');
  assert.equal(ana.seat, 's1');

  // Claims: the master's device is the scribe; one device speaks for the seat (first come).
  assert.equal((await mira.claimScribe()).ok, true);
  assert.equal((await ana.claimSeat()).ok, true);
  assert.equal((await ana2.claimSeat()).ok, false, 'the seat already has its device');

  await mira.client.publishKeys();
  await ana.client.publishKeys();

  // The holding, and a player's order: proposed, then accepted by the master.
  const pkg = packages['tabula-stronghold'];
  const h = 'h-keep';
  await mira.send('holding.attach', { holding: { id: h, type: 'stronghold', name: 'Ashvale Keep', engine: pkg.engine, package: { id: pkg.id, version: pkg.version }, owners: ['party'], init: { seed: 'ashvale', stores: { Coin: 400, Herbs: 7 } } } }, { to: ['table'] });
  await mira.send('holding.order', { holding: h, order: { op: 'build', part: 'herb-garden' } });
  const order = await ana.propose('holding.order', { holding: h, order: { op: 'order', slot: 'p1', order: 'brew' } }, { to: ['table'] });
  await mira.until(order.seq);
  assert.ok(mira.st.proposals[order.id], 'the master sees the proposal (live)');
  const acc = await mira.accept(order.id);
  await ana.until(acc.seq);

  // The master lets a week pass; the holding brews; the master reports it.
  const adv = await mira.send('time.advance', { by: [{ unit: 'week', n: 1 }], phase: 'downtime' }, { to: ['*'] });
  const last = mira.st.holdings[h].last;
  assert.equal(last.through, adv.id);
  const rep = await mira.send('holding.report', { holding: h, through: adv.id, tick: last.tick, fingerprint: last.fingerprint, stores: stores(pkg, mira.st.holdings[h].state), delta: last.delta }, { to: ['table'] });
  await ana.until(rep.seq);
  assert.deepEqual(ana.st.errors, [], 'ana replays the holding to the same fingerprint');
  assert.ok(ana.st.holdings[h].report.stores['Stock.potion-of-healing'] >= 1);

  // A potion from the holding to ana's character; ana's device holds her sheet, lowers the
  // transfer into a patch and proposes it (items are not self-service); the master accepts.
  const tr = await mira.send('resource.transfer', { from: { holding: h }, to: { character: cid }, items: [POTION] }, { to: ['table'] });
  await ana.until(tr.seq);
  const before = potions(ana.st, cid);
  const [body] = lowerEffects(model, ana.st.sheets, [{ op: 'item.add', target: { character: cid }, item: POTION }], tr.id);
  const patch = await ana.propose('character.patch', body, { causes: [tr.id], to: ['master', 'seat:s1'] });
  await mira.until(patch.seq);
  const pacc = await mira.accept(patch.id);
  await ana.until(pacc.seq);
  assert.equal(potions(ana.st, cid), before + 1, 'the potion is on the sheet');
  assert.equal(ana.st.sheets[cid].rev, 1);

  // A sealed handout for seat s1: ana opens it; the other device of hers has no key for it.
  const secret = 'The smith knows who you really are.';
  const { entry: note } = await mira.client.sendSealed('A note under the door', { text: secret }, ['s1']);
  await ana.until(note.seq);
  const got = ana.st.handouts[note.id];
  assert.equal(got.sealed, true);
  assert.equal((await ana.open({ ...note, body: { ...note.body } })).content.text, secret);

  // An entry for the master only reaches ana as a stub, in the same chain.
  const omen = await mira.send('event.raise', { event: 'omen', text: 'The well runs dry at midnight.' }, { to: ['master'] });
  await ana.until(omen.seq);
  const anaLog = await ana.client.entries();
  assert.equal(anaLog.find((e) => e.seq === omen.seq).redacted, true);
  assert.ok(verifyChain(anaLog).ok, 'the chain checks through the stubs');

  // Offline: the master plays on (signed provisional entries) while ana changes her hit points
  // online; back online, the scribe uploads, and the stale patch becomes a reject in the log.
  mira.goOffline();
  const pAdv = await mira.send('time.advance', { by: [{ unit: 'day', n: 1 }] }, { to: ['*'] });
  assert.equal(pAdv.provisional, true);
  const pPatch = await mira.send('character.patch', { character: cid, format: 'foundry:dnd5e', base: { rev: 1 }, ops: [{ op: 'replace', path: '/system/currency/gp', value: 200 }] }, { to: ['master', 'seat:s1'] });
  assert.equal(pPatch.provisional, true);
  const hp = await ana.send('character.patch', { character: cid, format: 'foundry:dnd5e', base: { rev: 1 }, ops: [{ op: 'test', path: '/system/attributes/hp/value', value: 21 }, { op: 'replace', path: '/system/attributes/hp/value', value: 17 }] }, { to: ['master', 'seat:s1'] });
  assert.equal(hp.auth.role, 'player', 'a self-service commit');
  const up = await mira.goOnline();
  assert.deepEqual(up.results.map((r) => r.status), ['appended', 'conflict']);
  const all = await mira.client.entries();
  const rej = all.at(-1);
  assert.equal(rej.type, 'reject');
  assert.equal(rej.body.code, 'conflict');
  assert.equal(rej.body.ref, pPatch.id);
  assert.equal(all.find((e) => e.id === pAdv.id).auth.provisional, true);
  await ana.until(rej.seq);

  // Everyone agrees: one chain, one head; ana saw entries live, not only by catching up.
  assert.ok(verifyChain(all).ok);
  assert.equal(mira.st.head, all.at(-1).hash);
  assert.equal(ana.st.head, mira.st.head);
  assert.deepEqual(mira.st.errors, []);
  assert.ok(seen.length > 10);
  assert.ok(live.filter((e) => e.data.entry).length >= 5, 'entries arrived inline in the room');
  assert.ok(live.some((e) => !e.data.entry), 'and pointers, for what not everyone may read');
  if (server) {
    assert.ok(live.every((e) => e.from === 0), 'announced by the server itself');
    assert.equal(all[0].type, 'party.sync');
    assert.equal(all[0].auth.by, 'lilienstern');
    assert.ok(all.every((e) => e.auth.by === 'lilienstern'));
  }

  if (restart) {
    // The server restarts: the log is still there, the room is new, the clients carry on.
    const head = mira.st.head;
    await restart();
    const back = await mira.client.entries();
    assert.equal(back.at(-1).hash, head);
    const end = await mira.send('session.end', { number: 1, summary: 'A week in town.' }, { to: ['*'] });
    assert.equal(end.prev, head);
    await ana.until(end.seq, 15000);
    assert.equal(ana.st.head, end.hash);
  }
  for (const t of [mira, ana, ana2]) t.close();
}

test('Lilienstern client over the mocks (AOTM-like sequencer, relay room)', async () => {
  await story(async () => {
    const aotm = new MockAOTM({ validator: loadValidator(), models: { [MODEL]: loaded } });
    const relay = new MockRelay();
    const cid = aotm.addCharacter('ana', sheet());
    const pid = aotm.createParty({ owner: 'mira', name: 'Ashvale', ruleset: 'dnd5e', model: MODEL });
    aotm.join(pid, 'ana', cid);
    let room = '';
    const table = (user, extra) => {
      const http = { request: (m, p, o = {}) => aotm.request(m, p, { ...o, user }) };
      const rt = relay.client(user);
      const t = new LiliensternTable({ http, pid, model, packages, room: rt, ...extra });
      const connect = t.connect.bind(t);
      t.connect = async () => { await rt.join(room, { game: 'tabula', meta: { party: pid } }); room = rt.room; return connect(); };
      return t;
    };
    return { pid, cid, table };
  });
});

const freePort = () => new Promise((res) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const b64url = (o) => b64(new TextEncoder().encode(JSON.stringify(o))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
/** An unsigned token: only a server started with LIL_TABULA_DEV_UNSIGNED=1 takes it. */
const devToken = (user) => `${b64url({ alg: 'none', typ: 'JWT' })}.${b64url({ sub: `dev:${user}`, preferred_username: user, exp: Math.floor(Date.now() / 1000) + 3600 })}.`;

async function startServer(bin, port, data) {
  const child = spawn(bin, [], {
    env: { ...process.env, LIL_ADDR: `127.0.0.1:${port}`, LIL_DATA: data, LIL_ORIGINS: 'http://127.0.0.1', LIL_TABULA: 'on', LIL_TABULA_DEV_UNSIGNED: '1', LIL_TABULA_ANY_ORIGIN: 'on' },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const pid = child.pid;
  const exited = new Promise((r) => child.on('exit', r));
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) return { pid, exited }; } catch { /* not yet */ }
    await sleep(100);
  }
  process.kill(pid, 'SIGTERM');
  throw new Error('the server did not start');
}

const BIN = process.env.LIL_BIN;
const URL_ = process.env.LIL_URL;
test('Lilienstern client against a real lilienstern-server', { skip: !BIN && !URL_ && 'set LIL_BIN (a built lilienstern-server) or LIL_URL' }, async () => {
  const port = URL_ ? 0 : await freePort();
  const data = mkdtempSync(join(tmpdir(), 'lil-tabula-'));
  let srv = BIN && !URL_ ? await startServer(BIN, port, data) : null;
  const url = URL_ || `http://127.0.0.1:${port}`;
  try {
    // Unsigned tokens are refused by a server that was not told to take them; this one was.
    assert.equal((await fetch(`${url}/tabula/me`)).status, 401);
    await story(async () => {
      const party = await createParty({ url, token: devToken('mira'), name: 'Ashvale', model: MODEL, ruleset: 'dnd5e' });
      const pid = party.id;
      const inv = await invite({ url, token: devToken('mira'), pid });
      assert.equal(inv.seat, 's1');
      const cid = 'c-brannoc';
      const seat = await takeSeat({ url, token: devToken('ana'), invite: inv.invite, character: { id: cid, format: 'foundry:dnd5e', rev: 0, name: 'Brannoc Ashvale' } });
      assert.equal(seat.seat, 's1');
      assert.equal((await partyOf({ url, token: devToken('ana'), pid })).you.role, 'player');
      await assert.rejects(partyOf({ url, token: devToken('eve'), pid }), /403/);
      let n = 0;
      const table = (user, extra) => new LiliensternTable({ url, token: () => devToken(user), pid, model, packages, peerToken: `${user}device${++n}x`, name: user, ...extra });
      const restart = srv && (async () => {
        process.kill(srv.pid, 'SIGTERM');
        await srv.exited;
        srv = await startServer(BIN, port, data);
      });
      return { pid, cid, table, restart };
    }, { server: true });
  } finally {
    if (srv) { process.kill(srv.pid, 'SIGTERM'); await srv.exited; }
    rmSync(data, { recursive: true, force: true });
  }
});

test('an app token for the scribe (integrations/ttt.md) against a real lilienstern-server', { skip: !BIN && !URL_ && 'set LIL_BIN (a built lilienstern-server) or LIL_URL' }, async () => {
  const port = URL_ ? 0 : await freePort();
  const data = mkdtempSync(join(tmpdir(), 'lil-tabula-'));
  const srv = BIN && !URL_ ? await startServer(BIN, port, data) : null;
  const url = URL_ || `http://127.0.0.1:${port}`;
  try {
    const pid = (await createParty({ url, token: devToken('mira'), name: 'Ashvale', model: MODEL, ruleset: 'dnd5e' })).id;
    const inv = await invite({ url, token: devToken('mira'), pid });
    const cid = 'c-brannoc';
    await takeSeat({ url, token: devToken('ana'), invite: inv.invite, character: { id: cid, format: 'foundry:dnd5e', rev: 0, name: 'Brannoc Ashvale' } });
    // The scribe's app token: transcript entries for this party, in the app's own name.
    await assert.rejects(appToken({ url, token: devToken('ana'), pid }), /403/);
    const app = await appToken({ url, token: devToken('mira'), pid, ttl: 600, label: 'test' });
    assert.match(app.token, new RegExp(`^lilapp\\.${pid}\\.`));
    assert.equal((await partyOf({ url, token: app.token, pid })).you.role, 'app');
    const seg = { v: 'tabula/0.1', id: `scribe-${pid}-1`, party: pid, type: 'transcript.segment', mode: 'commit', from: { role: 'app', app: 'scribe' },
      to: ['master', 'seat:s1'], at: { real: new Date().toISOString() },
      body: { session: 1, segment: `scribe-${pid}-1`, text: 'I search the cellar.', t0: new Date().toISOString(), source: 'central',
        speaker: { label: 'Brannoc Ashvale', index: 1, seat: 's1', character: cid, role: 'player', attribution: 'device', confidence: 0.8 } } };
    const post = (token, entry) => fetch(`${url}/tabula/parties/${pid}/log`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ entry }) });
    const r = await post(app.token, seg);
    assert.equal(r.status, 201);
    assert.equal((await r.json()).entry.auth.role, 'app');
    assert.equal((await post(app.token, { ...seg, id: 'scribe-chat', type: 'chat.message', body: { text: 'hi' } })).status, 403);
    await revokeApp({ url, token: devToken('mira'), pid, id: app.id });
    assert.equal((await post(app.token, { ...seg, id: 'scribe-2' })).status, 401);
  } finally {
    if (srv) { process.kill(srv.pid, 'SIGTERM'); await srv.exited; }
    rmSync(data, { recursive: true, force: true });
  }
});
