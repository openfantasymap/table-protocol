// Adventure references (SPEC §21, integrations/adventure-graph.md): the vectors made from
// adventure-graph's example evening, the cross-check with adventure-graph's own fold, what each
// seat folds from its own view, the leak checks, authority, and a table on the AOTM mock.
//
// With ADVENTURE_GRAPH (a checkout of openfantasymap/adventure-graph; default ../adventure-graph
// when it is there) the fold is also checked against that checkout's examples/fold.json, and,
// where python3 runs, against adventure_graph.tabula.fold itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, loadValidator, loadModel, samples, SCHEMA } from '../reference/node.js';
import { verifyChain, redact, makeEntry, versionFor } from '../reference/envelope.js';
import { deviceFromJwk, openHandout, makeDeviceKeys } from '../reference/seal.js';
import { mayRead, mayAppend } from '../reference/authority.js';
import { replay } from '../reference/table.js';
import { foldAdventure, knownTo, refLeaks, plainRefs, parseRef, advRef, markProblem } from '../reference/adventure.js';
import { MockAOTM } from '../reference/mock/aotm.js';
import { TableClient } from '../reference/client.js';
import { clone } from '../reference/canonical.js';

const v = loadValidator();
const V = JSON.parse(readFileSync(join(ROOT, 'vectors/adventure/crooked-milestone-evening.json'), 'utf8'));
const AG = process.env.ADVENTURE_GRAPH || join(ROOT, '..', 'adventure-graph');
const AG_FOLD = join(AG, 'adventures/crooked-milestone/examples/fold.json');
const HAS_AG = existsSync(AG_FOLD);
const PY = HAS_AG && spawnSync('python3', ['--version']).status === 0;

const openWith = async (who, e) => {
  const me = await deviceFromJwk(V.keys[who]);
  return openHandout(me, e.id, e.body.sealed, V.public.master);
};

/** A reader's view of the vector log: what it may read in full, stubs for the rest. */
const viewOf = (who) => V.entries.map((e) => (e.redacted || mayRead({}, e, who) ? e : redact(e)));

test('the vector log: every entry valid, the chain intact, the 0.2 additions marked 0.2', () => {
  for (const e of V.entries) if (!e.redacted) assert.deepEqual(v.validate(SCHEMA('envelope'), e), [], `${e.seq} ${e.type}`);
  assert.ok(verifyChain(V.entries).ok);
  for (const e of V.entries.filter((x) => !x.redacted)) assert.equal(e.v, versionFor(e.type, e.refs), `${e.id} carries the lowest version it needs`);
  assert.ok(V.entries.some((e) => e.v === 'tabula/0.1') && V.entries.some((e) => e.v === 'tabula/0.2'));
});

test('the sealed notes open to `opened`, each only for the master and its own seat', async () => {
  for (const id of ['e7', 'e8']) {
    const e = V.entries.find((x) => x.id === id);
    assert.deepEqual((await openWith('master', e)).content, V.opened[id], `${id}: the master`);
    const seat = e.to.find((t) => t.startsWith('seat:')).slice(5);
    const other = seat === 's1' ? 's2' : 's1';
    assert.deepEqual((await openWith(seat, e)).content, V.opened[id], `${id}: its seat`);
    assert.equal(await openWith(other, e), null, `${id}: not the other seat`);
  }
  // Refs inside a sealed handout stay sealed: the entry names no node the content cites.
  const e8 = V.entries.find((x) => x.id === 'e8');
  assert.equal(e8.refs, undefined);
  assert.ok(!JSON.stringify(e8).includes('item-lease-letter'));
});

test('the Tabula fold is adventure-graph\'s fold (examples/fold.json)', async () => {
  const opened = {};
  for (const e of V.entries.filter((x) => x.body?.sealed)) opened[e.id] = (await openWith('master', e)).content;
  const f = foldAdventure(V.entries, { opened });
  assert.deepEqual(f, V.expect.fold);
  assert.equal(f.through, 14, 'the stub counts');
  assert.equal(f.table['oduya-1'].state, 'resolved');
  assert.equal(f.seats.s1.k_lease.state, 'revealed', 'the tavern\'s notebook: note ids are clue ids');
  assert.equal(f.seats.s2['item-lease-letter'].state, 'revealed', 'refs inside a sealed handout');
  assert.equal(f.seats.s1.milestone.seq, 11, 'a proposal takes effect at its accept');
  assert.deepEqual(Object.keys(f.gm), ['secret-chiselled']);
  assert.equal(f.table['secret-chiselled'], undefined);
  // Without the sealed contents, no seat learns anything private.
  assert.equal(knownTo(foldAdventure(V.entries), 's1').k_lease, undefined);
});

test('the vector\'s fold is the adventure-graph checkout\'s examples/fold.json', { skip: !HAS_AG && 'no adventure-graph checkout (set ADVENTURE_GRAPH)' }, () => {
  assert.deepEqual(JSON.parse(readFileSync(AG_FOLD, 'utf8')), V.expect.fold);
});

test('adventure_graph.tabula.fold over the vector log gives the same fold', { skip: !PY && 'needs python3 and an adventure-graph checkout' }, () => {
  const code = 'import sys, json; sys.path.insert(0, sys.argv[1]); from adventure_graph.tabula import fold; v = json.load(open(sys.argv[2])); print(json.dumps(fold(v["entries"], opened=v["opened"])))';
  const r = spawnSync('python3', ['-I', '-c', code, AG, join(ROOT, 'vectors/adventure/crooked-milestone-evening.json')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), foldAdventure(V.entries, { opened: V.opened }));
});

test('each seat folds its own view to what the master\'s fold says it knows', async () => {
  for (const seat of ['s1', 's2']) {
    const who = { role: 'player', user: V.users[seat], seats: [seat] };
    const view = viewOf(who);
    assert.ok(verifyChain(view).ok);
    assert.ok(view.find((e) => e.id === 'e3').redacted, 'the tavern\'s attach goes to the master only');
    assert.ok(view.find((e) => e.id === 'e12').redacted, 'the master\'s own marks too');
    const opened = {};
    for (const e of view.filter((x) => !x.redacted && x.body?.sealed)) opened[e.id] = (await openWith(seat, e)).content;
    const f = foldAdventure(view, { opened, taverns: V.taverns });
    assert.deepEqual(knownTo(f, seat), V.expect.seats[seat], seat);
    assert.deepEqual(f.gm, {}, `${seat}: nothing of the master's own tracking`);
    assert.deepEqual(Object.keys(f.seats), [seat], `${seat}: only its own seat`);
    // Without the tavern's module (the attach is a stub here), the notebook cannot be cited.
    const bare = foldAdventure(view, { opened });
    const notes = Object.values(opened).flatMap((c) => c.tavern?.you?.notes || []).map((n) => n.id);
    for (const n of notes) assert.equal(knownTo(bare, seat)[n], undefined, `${seat}: ${n} needs the module id`);
  }
});

test('no GM-only ref in an entry a player reads', () => {
  // Every plain ref (envelope, mark body) in an entry any seat reads is a players-visible node.
  const seats = ['s1', 's2'];
  for (const e of V.entries.filter((x) => !x.redacted)) {
    const readers = seats.filter((s) => mayRead({}, e, { role: 'player', user: V.users[s], seats: [s] }));
    if (!readers.length) continue;
    for (const r of plainRefs(e)) {
      const n = V.nodes[parseRef(r).node];
      assert.ok(n, `${e.id}: ${r} is a node of the adventure`);
      assert.equal(n.visibility, 'players', `${e.id}: ${r} is read by ${readers}`);
    }
  }
  assert.deepEqual(refLeaks(V.entries, V.nodes, { opened: V.opened }), V.expect.leaks);
  // The master-only mark cites a node the table has not been given: it stays in the GM's part.
  assert.ok(V.entries.find((e) => e.id === 'e12').to.every((t) => t === 'master'));
});

test('refLeaks finds GM-only and other characters\' nodes wherever a player reads them', () => {
  const party = V.entries[0];
  const nodes = { ...V.nodes, 'lantern-truth': { visibility: 'pcs', visible_to: ['c-1'] } };
  const at = { real: '2026-12-24T21:00:00Z' };
  const M = { role: 'master', user: 'u-gm' };
  const e = (id, type, to, extra) => ({ v: 'tabula/0.2', id, party: 'p-wendle', type, mode: 'commit', from: M, to, at, ...extra });
  const log = [
    party,
    e('x1', 'chat.message', ['table'], { refs: ['adv:crooked-milestone/check-odu-insight'], body: { text: 'Roll Insight.' } }),
    e('x2', 'adventure.mark', ['master'], { body: { refs: ['adv:crooked-milestone/check-odu-insight', 'adv:crooked-milestone/undercurrent'], state: 'seen' } }),
    e('x3', 'adventure.mark', ['master', 'seat:s2'], { body: { refs: ['adv:crooked-milestone/undercurrent'], state: 'revealed' } }),
    e('x4', 'handout.send', ['master', 'seat:s1'], { body: { title: 'x', sealed: {} } }),
    e('x5', 'chat.message', ['master', 'seat:s1'], { refs: ['adv:crooked-milestone/lantern-truth'], body: { text: 'Only you see it.' } }),
    e('x6', 'chat.message', ['master', 'seat:s2'], { refs: ['adv:crooked-milestone/lantern-truth'], body: { text: 'Not for you.' } }),
    e('x7', 'chat.message', ['table'], { refs: ['adv:crooked-milestone/lantern-truth', 'adv:other/check-odu-insight', 'adv:crooked-milestone/no-such-node'], body: { text: '…' } }),
  ];
  const opened = { x4: { text: 'A deed.', refs: ['adv:crooked-milestone/item-deed'] } };
  const got = refLeaks(log, nodes, { opened }).map((l) => `${l.id} ${l.node} ${l.where} ${l.seats.join(',')}`);
  assert.deepEqual(got, [
    'x1 check-odu-insight envelope *,s1,s2',
    'x3 undercurrent body s2',
    'x4 item-deed sealed s1',
    'x6 lantern-truth envelope s2',
    'x7 lantern-truth envelope *,s2',
  ]);
});

test('authority: the master marks; a player proposes for their own seats only', () => {
  const st = replay(V.entries.slice(0, 1), { model: null, packages: {} });
  const master = { role: 'master', user: 'u-gm' };
  const ana = { role: 'player', user: 'u-1', seats: ['s1'] };
  const mk = (from, type, body, extra = {}) => makeEntry({ party: 'p-wendle', type, body, from, to: ['master', 'seat:s1'], real: '2026-12-24T21:00:00Z', ...extra });
  const M = { role: 'master', user: 'u-gm' };
  const P = { role: 'player', user: 'u-1', seat: 's1' };
  const markBody = (seats) => ({ refs: ['adv:crooked-milestone/milestone'], state: 'seen', ...(seats ? { seats } : {}) });
  assert.equal(mayAppend(st, mk(M, 'adventure.attach', { adventure: { id: 'crooked-milestone' } }, { to: ['table'] }), master).ok, true);
  assert.equal(mayAppend(st, mk(M, 'adventure.mark', markBody(['s1'])), master).ok, true);
  assert.equal(mayAppend(st, mk(M, 'adventure.mark', markBody(['s2'])), master).code, 'invalid', 'a seat that cannot read the mark');
  assert.equal(mayAppend(st, mk(M, 'adventure.mark', markBody(['s2']), { to: ['table'] }), master).ok, true);
  assert.equal(mayAppend(st, mk(P, 'adventure.mark', markBody(['s1']), { mode: 'propose' }), ana).ok, true);
  assert.equal(mayAppend(st, mk(P, 'adventure.mark', markBody(['s1'])), ana).code, 'propose');
  assert.equal(mayAppend(st, mk(P, 'adventure.mark', markBody(null), { mode: 'propose', to: ['table'] }), ana).code, 'forbidden', 'a player marks for their seat, not the table');
  assert.equal(mayAppend(st, mk(P, 'adventure.mark', markBody(['s2']), { mode: 'propose', to: ['master', 'seat:s1', 'seat:s2'] }), ana).code, 'forbidden');
  assert.equal(mayAppend(st, mk(P, 'adventure.attach', { adventure: { id: 'crooked-milestone' } }, { mode: 'propose' }), ana).code, 'forbidden');
  assert.equal(markProblem(mk(M, 'chat.message', { text: 'x' })), null);
});

test('the fold: states only go up, proposals at their accept, other adventures apart, current scenes', () => {
  const at = { real: '2026-12-24T21:00:00Z' };
  let seq = 0;
  const e = (type, body, extra = {}) => ({ v: 'tabula/0.2', id: `y${++seq}`, seq, party: 'p', type, mode: 'commit', from: { role: 'master', user: 'm' }, to: ['table'], at, body, ...extra });
  const log = [
    e('adventure.attach', { adventure: { id: 'x' } }),
    e('adventure.mark', { refs: ['adv:x/a', 'adv:x/s'], state: 'resolved', current: true }),
    e('adventure.mark', { refs: ['adv:x/a'], state: 'seen' }),
    e('chat.message', { text: 'hi' }, { refs: ['adv:x@2/b', 'adv:y/c'] }),
    e('adventure.mark', { refs: ['adv:x/d'], state: 'revealed' }, { mode: 'propose', id: 'p1', from: { role: 'player', user: 'u', seat: 's1' }, to: ['master', 'seat:s1'] }),
    e('reject', { ref: 'p1', code: 'denied' }),
    e('adventure.mark', { refs: ['adv:x/s'], state: 'resolved', current: false }),
    { redacted: true, seq: ++seq, id: 'z', prev: null, hash: '0'.repeat(64) },
  ];
  const f = foldAdventure(log);
  assert.equal(f.adventure, 'x');
  assert.deepEqual(f.table.a, { state: 'resolved', seq: 2 }, 'a later "seen" does not lower it');
  assert.deepEqual(f.table.b, { state: 'seen', seq: 4 }, 'a pinned ref folds by node id');
  assert.deepEqual(f.foreign, ['adv:y/c']);
  assert.equal(f.seats.s1, undefined, 'a rejected proposal never counts');
  assert.deepEqual(f.current, ['a'], 's was closed, a was not');
  assert.deepEqual(foldAdventure(log.slice(0, 3)).current, ['a', 's']);
  assert.equal(f.through, 8);
  assert.equal(advRef('x', 'b', '2'), 'adv:x@2/b');
  assert.deepEqual(parseRef('adv:x@2/b'), { adventure: 'x', version: '2', node: 'b' });
  assert.equal(parseRef('adv:X/b'), null);
  // Node and seat ids that are names of Object.prototype fold like any other.
  const g = foldAdventure([e('adventure.mark', { refs: ['adv:x/constructor'], state: 'seen', seats: ['constructor'] }, { to: ['table'] })]);
  assert.deepEqual(g.seats.constructor.constructor, { state: 'seen', seq: seq });
});

test('a 0.1 table fold takes the 0.2 entries as no-ops', () => {
  const { model, packages } = loadModel('dnd-5.2');
  const st = replay(V.entries, { model, packages });
  assert.deepEqual(st.errors, []);
  assert.equal(st.rev, 14);
});

test('a table on the AOTM mock: attach, cite, mark, a player proposes, the master accepts', async () => {
  const loaded = loadModel('dnd-5.2');
  const { model, packages } = loaded;
  const aotm = new MockAOTM({ validator: v, models: { 'dnd-5.2': loaded } });
  const sheet = () => clone(samples('dnd-5.2').find((s) => s.file === 'foundry-dnd5e.json').sheet);
  const cids = ['ana', 'bo'].map((u) => aotm.addCharacter(u, sheet()));
  const pid = aotm.createParty({ owner: 'mira', name: 'Wendle Cross', ruleset: 'dnd5e', model: 'dnd-5.2' });
  const [s1, s2] = ['ana', 'bo'].map((u, i) => aotm.join(pid, u, cids[i]));
  const mk = async (user, who) => new TableClient({ aotm, pid, user, who, model, packages, keys: await makeDeviceKeys(`${user}-k1`) });
  const mira = await mk('mira', { role: 'master' });
  const ana = await mk('ana', { role: 'player', seat: s1 });
  const bo = await mk('bo', { role: 'player', seat: s2 });
  for (const c of [mira, ana, bo]) { await c.refresh(); await c.publishKeys(); }
  await mira.refresh();

  const A = (n) => advRef('crooked-milestone', n);
  await mira.send('adventure.attach', { adventure: { id: 'crooked-milestone', version: '1', format: 'ofm-adventure/1' } });
  const chat = await mira.send('chat.message', { text: 'Wenna wipes the counter.' }, { refs: [A('wenna')] });
  assert.equal(chat.v, 'tabula/0.2');
  await mira.send('adventure.mark', { refs: [A('evening-1')], state: 'seen', current: true });
  await mira.send('adventure.mark', { refs: [A('secret-chiselled')], state: 'seen' }, { to: ['master'] });
  const { entry: note } = await mira.sendSealed('A letter', { text: 'The lease, signed twice.', refs: [A('item-lease-letter')] }, [s2]);
  assert.equal(note.refs, undefined);
  const p = await ana.send('adventure.mark', { refs: [A('milestone')], state: 'seen', seats: [s1] }, { mode: 'propose', to: ['master', `seat:${s1}`] });
  await assert.rejects(ana.send('adventure.mark', { refs: [A('milestone')], state: 'resolved' }, { mode: 'propose' }), /403|forbidden/);
  await mira.refresh();
  await mira.send('accept', { ref: p.id }, { to: ['master', `seat:${s1}`], causes: [p.id] });

  const log = aotm.logOf(pid);
  assert.ok(aotm.checkChain(pid).ok);
  assert.deepEqual(aotm.tableOf(pid).errors, []);
  const opened = { [note.id]: (await mira.open(note)).content };
  const f = foldAdventure(log, { opened });
  assert.deepEqual(knownTo(f, s1), { 'evening-1': 'seen', milestone: 'seen', wenna: 'seen' });
  assert.deepEqual(knownTo(f, s2), { 'evening-1': 'seen', 'item-lease-letter': 'revealed', wenna: 'seen' });
  assert.deepEqual(Object.keys(f.gm), ['secret-chiselled']);
  assert.deepEqual(f.current, ['evening-1']);
  // Bo's own view: his sealed note, and none of the master's own marks.
  const boView = (await bo.entries());
  const boOpened = {};
  for (const e of boView.filter((x) => !x.redacted && x.body?.sealed)) { const o = await bo.open(e); if (o) boOpened[e.id] = o.content; }
  const fb = foldAdventure(boView, { opened: boOpened });
  assert.deepEqual(knownTo(fb, s2), knownTo(f, s2));
  assert.deepEqual(fb.gm, {});
  // Nothing on the wire names the sealed note's node.
  assert.ok(!aotm.traffic.join('\n').includes('item-lease-letter'));
});
