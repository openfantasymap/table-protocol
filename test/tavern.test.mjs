// Tavern evenings (integrations/openizakaya.md, reference/tavern.js): an OpenIzakaya GM runner as
// a holding. One evening told over the mocks (and over a real lilienstern-server with LIL_BIN):
// the master attaches the tavern and runs it; each player's lines reach only that player, sealed;
// a player's proposal is accepted and applied; the GM's words never reach the log; the evening
// closes with a report; a replay of the log gives the same tavern and the same outputs.
//
// The engine is reference/mock/tavern.js, or OpenIzakaya's real runner and The Crooked Milestone
// when OPENIZAKAYA names a checkout of github.com/sirmmo/openizakaya:
//   OPENIZAKAYA=/srv/games/openizakaya LIL_BIN=/lil/lilienstern-server npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { loadModel, loadValidator, SCHEMA, ROOT } from '../reference/node.js';
import { MockAOTM } from '../reference/mock/aotm.js';
import { MockRelay } from '../reference/mock/relay.js';
import { LiliensternTable, createParty, invite, takeSeat } from '../reference/lilienstern.js';
import { makeDeviceKeys } from '../reference/seal.js';
import { verifyChain } from '../reference/envelope.js';
import { b64, canonical, sha256 } from '../reference/canonical.js';
import {
  TAVERN_ENGINE, orderOf, commandOf, attachBody, proposalBody, TavernHolding, TavernDriver, tavernTable,
  replayTavern, checkOutputs, leaks, notebookFrom, effectsOf, pendingOf, isTavernOutput,
} from '../reference/tavern.js';
import { createMockTavern, MOCK_CONTENT, MOCK_GM } from '../reference/mock/tavern.js';

const MODEL = 'dnd-5.2';
const loaded = loadModel(MODEL);
const { model, packages } = loaded;
const validator = loadValidator();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The engine the story runs: the mock, or OpenIzakaya's runner with The Crooked Milestone. */
async function engines() {
  const out = [{ name: 'mock', createTavern: createMockTavern, content: MOCK_CONTENT, gm: MOCK_GM, secrets: Object.values(MOCK_GM), mock: true }];
  const dir = process.env.OPENIZAKAYA;
  if (dir && existsSync(join(dir, 'hosts/gm/runner.js'))) {
    const { createTavern } = await import(join(dir, 'hosts/gm/runner.js'));
    const { loadTavernDir } = await import(join(dir, 'hosts/gm/node.js'));
    const { content, gm } = await loadTavernDir(join(dir, 'modules/milestone'));
    // every GM-only string of the GM layer, as OpenIzakaya's own test collects them
    const secrets = [];
    const walk = (o) => { if (typeof o === 'string') { if (o.length > 24) secrets.push(o); } else if (Array.isArray(o)) o.forEach(walk); else if (o && typeof o === 'object') Object.values(o).forEach(walk); };
    const { looks, areas, coins, ...gmOnly } = gm;
    walk(gmOnly);
    out.push({ name: 'openizakaya', createTavern, content, gm, secrets });
  }
  return out;
}
const ENGINES = await engines();

test('orders and commands: a player speaks only for their own character', () => {
  assert.deepEqual(orderOf({ c: 'seat', pc: 's1', area: 'hearth', extra: 1 }), { op: 'seat', pc: 's1', area: 'hearth' });
  assert.deepEqual(orderOf({ c: 'decide', hook: 'guide', choice: 'taken', note: 'GM text' }), { op: 'decide', hook: 'guide', choice: 'taken' }, 'a decision keeps its note on the master’s device');
  assert.throws(() => orderOf({ c: 'nope' }));
  assert.deepEqual(commandOf({ op: 'listen', pc: 's2', conv: 'c1' }, { role: 'player', seat: 's1' }), { c: 'listen', pc: 's1', conv: 'c1' });
  assert.deepEqual(commandOf({ op: 'serve', pc: 's1', item: 'ale', to: 'sefa', free: true }, { role: 'player', seat: 's1' }), { c: 'serve', pc: 's1', item: 'ale' });
  assert.equal(commandOf({ op: 'advance', to: 'end' }, { role: 'player', seat: 's1' }), null);
  assert.equal(commandOf({ op: 'tell', to: 's1', note: 'n' }, { role: 'player', seat: 's1' }), null);
  assert.equal(commandOf({ op: 'listen', conv: 'c' }, { role: 'app', app: 'x' }), null);
  assert.deepEqual(commandOf({ op: 'advance', to: 'end' }), { c: 'advance', to: 'end' });
  assert.deepEqual(proposalBody('h1', 'ask', { pc: 's9', join: 'j' }), { holding: 'h1', order: { op: 'ask', join: 'j' } });
  assert.throws(() => proposalBody('h1', 'close'));
});

test('the attach is a valid holding.attach, and the tavern is the same from the same orders', () => {
  for (const E of ENGINES) {
    const body = attachBody({ id: 'tavern-1', name: 'The Inn', module: { id: E.content.M.id, version: E.content.M.version }, seed: 'wendle-1', party: [{ id: 's1', name: 'Isra' }, { id: 's2', name: 'Pell' }], lang: 'en', system: 'srd-5.2.1' });
    assert.deepEqual(validator.validate(SCHEMA('bodies/holding.attach'), body), [], E.name);
    assert.equal(body.holding.engine, TAVERN_ENGINE);
    const att = { id: 'a1', body };
    const a = new TavernHolding({ ...E, attach: att });
    const b = new TavernHolding({ ...E, attach: att });
    const orders = [{ op: 'open', evening: 1 }, { op: 'seat', pc: 's1', seat: E.mock ? 1 : 3 }, { op: 'seat', pc: 's2', area: E.mock ? 'counter' : 'gallery' }, { op: 'advance', minutes: 30 }];
    const outA = orders.map((o, i) => a.apply(o, { role: 'master' }, `o${i}`).outputs);
    const outB = orders.map((o, i) => b.apply(o, { role: 'master' }, `o${i}`).outputs);
    assert.equal(canonical(outA), canonical(outB), E.name);
    assert.equal(a.fingerprint(), b.fingerprint());
    assert.match(a.fingerprint(), /^[0-9a-f]{16}$/);
    // The trial changes nothing.
    const fp = a.fingerprint();
    a.trial({ op: 'advance', to: 'end' });
    assert.equal(a.fingerprint(), fp);
    // A report's body is valid.
    assert.deepEqual(validator.validate(SCHEMA('bodies/holding.report'), a.report('o3', ['a line'])), []);
    // Outputs: one note per seat at least once (the first "you"), each only for its seat.
    const flat = outA.flat();
    for (const pc of ['s1', 's2']) assert.ok(flat.some((o) => o.type === 'handout.send' && o.seats.length === 1 && o.seats[0] === pc && o.content.tavern.pc === pc));
    assert.ok(flat.some((o) => o.type === 'chat.message'));
    for (const o of flat) assert.deepEqual(o.causes, ['a1', o.causes[1]]);
    const words = JSON.stringify(flat);
    for (const s of E.secrets) assert.ok(!words.includes(s), `${E.name}: GM text in an output: ${s.slice(0, 50)}`);
    assert.ok(!/DC \d+/.test(words), 'no rules hints in the outputs');
  }
});

/**
 * The story: mira (master) attaches a tavern for ana (s1) and bo (s2) and runs an evening; ana
 * proposes to listen, mira accepts; bo proposes something the runner refuses, mira's trial
 * refuses it; the evening closes with a report. `make()` gives { pid, table(user, extra) } and
 * the seats s1 (ana) and s2 (bo).
 */
async function story(E, make, { server = false } = {}) {
  const { pid, table } = await make();
  const keys = { mira: await makeDeviceKeys('mira-k1', 'laptop'), ana: await makeDeviceKeys('ana-k1', 'phone'), bo: await makeDeviceKeys('bo-k1', 'phone') };
  const mira = table('mira', { keys: keys.mira });
  const ana = table('ana', { keys: keys.ana });
  const bo = table('bo', { keys: keys.bo });
  const mt = tavernTable(mira);
  const at = tavernTable(ana);
  const bt = tavernTable(bo);
  for (const t of [mira, ana, bo]) await t.connect();
  for (const t of [mira, ana, bo]) await t.client.publishKeys();
  await mira.client.refresh();

  const D = new TavernDriver({ table: mt, ...E });
  const party = mira.st.seats.map((s) => ({ id: s.seat, name: s.character.name }));
  assert.deepEqual(party.map((p) => p.id), ['s1', 's2']);
  const att = await D.attach({ name: 'The Inn', module: { id: E.content.M.id, version: E.content.M.version, title: 'The Inn' }, seed: 'wendle-1', party, lang: 'en', system: 'srd-5.2.1', credits: 'The Inn, CC BY 4.0.' });
  assert.deepEqual(att.to, ['master'], 'the attach (and its seed) is the master’s');

  const run = async (cmd) => { const r = await D.run(cmd); assert.ok(r.sent, `${JSON.stringify(cmd)}: ${r.result?.why}`); return r; };
  const opened = await run({ c: 'open', evening: 1 });
  assert.ok(opened.result.gm.length, 'the GM lines are on the master’s screen');
  assert.ok(mira.st.session.live, 'the tavern started the session');
  await run({ c: 'seat', pc: 's1', seat: E.mock ? 1 : 3 });
  await run({ c: 'seat', pc: 's2', area: E.mock ? 'counter' : 'gallery' });
  // time until ana can overhear something
  let conv = null;
  for (let i = 0; i < 40 && !conv; i++) {
    await run({ c: 'advance', ...(E.mock ? { minutes: 20 } : { to: 'next' }) });
    conv = D.T.overhear('s1').find((o) => !o.heard)?.conv || null;
  }
  assert.ok(conv, 'a conversation ana can hear');
  // A trial refuses what the runner refuses; nothing is sent.
  const before = mira.st.rev;
  const bad = await D.run({ c: 'listen', pc: 's1', conv: 'no-such-talk' });
  assert.equal(bad.sent, false);
  assert.equal(mira.st.rev, before);

  // ana proposes to listen, for herself (whatever pc she writes); mira accepts; the lines reach her.
  await sleep(50);
  await ana.client.refresh();
  const anaView = notebookFrom(await openAll(ana, at.entries));
  assert.ok(anaView.holding, 'ana knows the tavern from her own notes');
  assert.ok(anaView.board?.menu?.length, 'and the board');
  assert.ok(anaView.you.overhear.some((o) => o.conv === conv), 'her notebook says what she can overhear');
  const prop = await ana.propose('holding.order', proposalBody(anaView.holding, 'listen', { pc: 's2', conv }), { to: ['master', 'seat:s1'] });
  await mira.client.refresh();
  D.sync();
  assert.equal(D.pending.length, 1);
  const acc = await D.decide(D.pending[0], true);
  assert.ok(acc.sent);
  assert.equal(acc.cmd.pc, 's1', 'the player’s order is for her own character');
  assert.ok(acc.result.private.s1?.length, 'ana heard something');
  assert.ok(!acc.result.private.s2, 'bo did not');

  // bo proposes something the runner refuses (a talk that is not going on): refused, with why.
  await bo.client.refresh();
  const boView = notebookFrom(await openAll(bo, bt.entries));
  await bo.propose('holding.order', proposalBody(boView.holding, 'listen', { conv: 'no-such-talk' }), { to: ['master', 'seat:s2'] });
  await mira.client.refresh();
  D.sync();
  const ref = await D.decide(D.pending[0], true);
  assert.equal(ref.refused, true);
  assert.equal(ref.why, 'nothingToHear');

  // A drink for bo, then the close: the report and the end of the session.
  if (!E.mock) await run({ c: 'serve', pc: 's2', item: 'hearthtea' }); else await run({ c: 'serve', pc: 's2', item: 'tea' });
  if (!E.mock) { await run({ c: 'advance', to: 'end' }); for (let i = 0; i < 10 && D.T.scene(); i++) await run({ c: 'choose', option: 1 }); }
  const closed = await run({ c: 'close' });
  assert.ok(closed.result.ok);
  await mira.client.refresh();
  const log = mt.entries;
  const report = log.find((e) => e.type === 'holding.report');
  assert.ok(report, 'the evening closed with a report');
  assert.equal(report.body.fingerprint, D.H.fingerprint());
  assert.equal(report.body.tick, 1);
  assert.ok(log.some((e) => e.type === 'session.end' && isTavernOutput(e, att.id)), 'and the session the tavern started ended');
  assert.equal(mira.st.session.live, false);

  // Every entry is valid, the chain holds, and the fold had nothing to complain about.
  for (const e of log) assert.deepEqual(validator.validate(SCHEMA('envelope'), e), [], `${e.seq} ${e.type}`);
  assert.ok(verifyChain(log).ok);
  assert.deepEqual(mira.st.errors, []);

  // Each player reads only their own notes; the other's are stubs, the master opens both.
  await ana.client.refresh();
  await bo.client.refresh();
  const anaNotes = await openAll(ana, at.entries);
  const boNotes = await openAll(bo, bt.entries);
  assert.ok(anaNotes.length >= 2 && boNotes.length >= 1);
  assert.ok(anaNotes.every((x) => x.content.tavern.pc === 's1'));
  assert.ok(boNotes.every((x) => x.content.tavern.pc === 's2'));
  const anaLines = notebookFrom(anaNotes).lines.map((l) => l.text).join('\n');
  for (const l of acc.result.private.s1) assert.ok(anaLines.includes(l), 'the lines ana listened to are hers');
  const boAll = (await bo.client.entries()).filter((e) => !e.redacted).map((e) => JSON.stringify(e)).join('\n');
  for (const l of acc.result.private.s1) assert.ok(!boAll.includes(l), 'and bo’s log does not have them in the clear');
  const anaRaw = await ana.client.entries();
  assert.ok(anaRaw.filter((e) => e.type === 'holding.order' || e.redacted).length > 0);
  assert.ok(anaRaw.find((e) => e.id === att.id).redacted, 'the attach reaches ana as a stub');
  assert.ok(!anaRaw.some((e) => !e.redacted && e.type === 'holding.order' && e.from.role === 'master'), 'the master’s orders reach players as stubs');

  // The GM's words never reach the log, in any reader's view, sealed or not.
  const masterRaw = await mira.client.entries();
  assert.deepEqual(leaks(masterRaw, E.secrets), [], 'no GM text in anything a player could read');
  const raw = JSON.stringify(masterRaw);
  for (const s of E.secrets) assert.ok(!raw.includes(s), `${E.name}: GM text in the log: ${s.slice(0, 50)}`);
  assert.ok(!/DC \d+ /.test(raw), 'no rules hints in the log');
  for (const l of [...opened.result.gm, ...acc.result.gm]) assert.ok(!raw.includes(l), `a GM line in the log: ${l.slice(0, 60)}`);

  // Replay: the same tavern, the same reports, the same outputs, word for word.
  const R = replayTavern(masterRaw, E);
  assert.deepEqual(R.errors, []);
  assert.equal(R.fingerprint, D.H.fingerprint());
  assert.equal(R.reports.length, 1);
  assert.ok(R.reports[0].ok);
  const masterOpened = new Map();
  for (const e of masterRaw.filter((x) => x.type === 'handout.send' && x.body.sealed)) masterOpened.set(e.id, (await mira.open(e)).content);
  const chk = checkOutputs(masterRaw, R, masterOpened);
  assert.deepEqual(chk.errors, []);
  assert.deepEqual(chk.missing, []);
  assert.equal(effectsOf(masterRaw, D.H.id).length, R.effects.length);
  assert.equal(pendingOf(masterRaw, D.H.id).length, 0);
  if (server) assert.ok(masterRaw.every((e) => e.auth.by === 'lilienstern'));
  for (const t of [mira, ana, bo]) t.close();
  return { log: masterRaw, R };
}

/** Opens the tavern notes among the entries a client has: [{entry, content}]. */
async function openAll(t, entries) {
  const out = [];
  for (const e of entries) {
    if (e.type !== 'handout.send' || !e.body?.sealed) continue;
    const r = await t.open(e).catch(() => null);
    if (r?.content?.tavern) out.push({ entry: e, content: r.content });
  }
  return out;
}

const mockTable = async () => {
  const aotm = new MockAOTM({ validator, models: { [MODEL]: loaded } });
  const relay = new MockRelay();
  const pid = aotm.createParty({ owner: 'mira', name: 'Ashvale', ruleset: 'dnd5e', model: MODEL });
  aotm.join(pid, 'ana', aotm.addCharacter('ana', { name: 'Isra' }));
  aotm.join(pid, 'bo', aotm.addCharacter('bo', { name: 'Pell' }));
  let room = '';
  const table = (user, extra) => {
    const http = { request: (m, p, o = {}) => aotm.request(m, p, { ...o, user }) };
    const rt = relay.client(user);
    const t = new LiliensternTable({ http, pid, model, packages, room: rt, ...extra });
    const connect = t.connect.bind(t);
    t.connect = async () => { await rt.join(room, { game: 'tabula', meta: { party: pid } }); room = rt.room; return connect(); };
    return t;
  };
  return { pid, table };
};

for (const E of ENGINES) {
  test(`a tavern evening over the mocks (${E.name})`, async () => { await story(E, mockTable); });
}

test('the tavern vectors replay to their fingerprints', () => {
  const dir = join(ROOT, 'vectors/tavern');
  for (const f of ['mock-evening.json', 'milestone-evening.json']) {
    const v = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    const E = ENGINES.find((x) => x.name === v.engine);
    assert.equal(v.attach.body.holding.engine, TAVERN_ENGINE);
    if (!E) continue; // the real engine: only with OPENIZAKAYA
    const H = new TavernHolding({ ...E, attach: v.attach });
    const outs = [];
    for (const x of v.effects) outs.push(H.apply(x.order, x.from, x.at).outputs);
    assert.equal(H.fingerprint(), v.expect.fingerprint, f);
    assert.equal(sha256(canonical(outs)), v.expect.outputs, f);
    assert.equal(H.evenings, v.expect.evenings, f);
  }
});

const freePort = () => new Promise((res) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const b64url = (o) => b64(new TextEncoder().encode(JSON.stringify(o))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const devToken = (user) => `${b64url({ alg: 'none', typ: 'JWT' })}.${b64url({ sub: `dev:${user}`, preferred_username: user, exp: Math.floor(Date.now() / 1000) + 3600 })}.`;

const BIN = process.env.LIL_BIN;
test('a tavern evening against a real lilienstern-server, as it is (no server change)', { skip: !BIN && 'set LIL_BIN (a built lilienstern-server)' }, async () => {
  const port = await freePort();
  const data = mkdtempSync(join(tmpdir(), 'lil-tavern-'));
  const child = spawn(BIN, [], { env: { ...process.env, LIL_ADDR: `127.0.0.1:${port}`, LIL_DATA: data, LIL_ORIGINS: 'http://127.0.0.1', LIL_TABULA: 'on', LIL_TABULA_DEV_UNSIGNED: '1', LIL_TABULA_ANY_ORIGIN: 'on' }, stdio: ['ignore', 'ignore', 'pipe'] });
  const exited = new Promise((r) => child.on('exit', r));
  const url = `http://127.0.0.1:${port}`;
  try {
    for (let i = 0; i < 100; i++) { try { if ((await fetch(`${url}/health`)).ok) break; } catch { /* not yet */ } await sleep(100); }
    const E = ENGINES.at(-1);
    await story(E, async () => {
      const pid = (await createParty({ url, token: devToken('mira'), name: 'Ashvale', model: MODEL, ruleset: 'dnd5e' })).id;
      for (const [user, name, cid] of [['ana', 'Isra', 'c-isra'], ['bo', 'Pell', 'c-pell']]) {
        const inv = await invite({ url, token: devToken('mira'), pid });
        await takeSeat({ url, token: devToken(user), invite: inv.invite, character: { id: cid, format: 'foundry:dnd5e', rev: 0, name } });
      }
      let n = 0;
      const table = (user, extra) => new LiliensternTable({ url, token: () => devToken(user), pid, model, packages, peerToken: `${user}device${++n}x`, name: user, ...extra });
      return { pid, table };
    }, { server: true });
  } finally {
    process.kill(child.pid, 'SIGTERM');
    await exited;
    rmSync(data, { recursive: true, force: true });
  }
});
