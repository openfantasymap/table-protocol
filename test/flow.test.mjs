// A full downtime between two sessions for every system model, against the AOTM and relay mocks
// (tools/flows.mjs): every entry valid, the chain intact, every step where it should be, the
// holding's report what a replay gives, the item on the sheet, the handout readable only by its
// recipient, and no plaintext anywhere on the wire.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runDowntime, SCENARIOS } from '../tools/flows.mjs';
import { SCHEMA } from '../reference/node.js';
import { replay, tableFingerprint, coreFingerprint } from '../reference/table.js';
import { hashOf } from '../reference/canonical.js';
import { project } from '../reference/projection.js';
import { checkRoll } from '../reference/dice.js';

for (const id of Object.keys(SCENARIOS)) {
  test(`${id}: a downtime from time.advance to a sealed handout`, async () => {
    const r = await runDowntime(id);
    const { aotm, pid, steps, master, p1, p2, model, validator } = r;
    const log = aotm.logOf(pid);
    const table = aotm.tableOf(pid);

    // Every entry is valid, the chain holds, the fold had nothing to complain about.
    for (const e of log) assert.deepEqual(validator.validate(SCHEMA('envelope'), e), [], `${e.seq} ${e.type}`);
    assert.ok(aotm.checkChain(pid).ok);
    assert.deepEqual(table.errors, []);
    for (const t of ['party.sync', 'key.publish', 'session.start', 'holding.attach', 'holding.order', 'accept', 'session.end', 'time.advance', 'holding.report', 'downtime.declare', 'downtime.resolve', 'character.patch', 'transcript.segment', 'transcript.suggest', 'resource.transfer', 'handout.send']) {
      assert.ok(log.some((e) => e.type === t), `a ${t} entry`);
    }

    // Every client agrees with AOTM, and a replay from the start gives the same table.
    for (const c of [master, p1, p2]) assert.equal(c.st.head, table.head);
    const again = replay(log, { model, packages: r.packages }, { party: pid, sheets: r.initialSheets });
    assert.equal(tableFingerprint(again), tableFingerprint(table));
    assert.equal(tableFingerprint(replay(log, { model, packages: r.packages }, { party: pid, sheets: r.initialSheets })), tableFingerprint(again));

    // The player's proposal was a proposal, and the master's accept made it count.
    assert.equal(steps.acc.type, 'accept');
    assert.equal(table.holdings[r.sc.holding.id].orders, r.sc.holding.orders.length + 1 + (r.sc.holding.after || []).length);

    // The declarations: one by a seat, one confirmed from a TTT suggestion.
    assert.equal(steps.declares.length, 2);
    const [d1, d2] = steps.declares;
    assert.equal(d1.decl.mode, 'propose');
    assert.equal(d1.decl.auth.role, 'player');
    assert.ok(d2.decl.causes.includes(steps.suggestion.id), 'the declaration follows the suggestion');
    assert.equal(table.suggestions[steps.suggestion.id].state, 'taken');
    assert.equal(steps.segment.body.speaker.seat, r.seats[1], 'the speaker is mapped to the seat');
    assert.equal(steps.segment.auth.role, 'app');
    for (const d of steps.declares) {
      assert.equal(table.downtime[d.decl.id].state, 'resolved');
      if (d.resolve.body.roll) {
        assert.ok(checkRoll(d.resolve.body.roll), 'the seeded roll is what its seed gives');
        assert.ok(d.resolve.body.roll.seed, 'seeded');
      }
    }

    // The holding: its report is what any replay of its orders gives.
    const report = steps.closeReport || steps.openReport;
    assert.ok(report, 'the holding reported');
    assert.equal(report.body.fingerprint, again.holdings[r.sc.holding.id].last.fingerprint);
    assert.ok(Object.values(report.body.delta).some((x) => x > 0), 'the holding made something');

    // The item reached the sheet, through a character.patch caused by the transfer.
    const tp = steps.transferPatches;
    assert.equal(tp.length, 1);
    assert.deepEqual(tp[0].causes, [steps.transfer.id]);
    const c = aotm.characters.get(r.tCid);
    const proj = project(model, c.data);
    const want = r.sc.transfer.item;
    const got = proj.inventory.filter((x) => x.name === want.name).reduce((a, b) => a + b.qty, 0);
    assert.ok(got >= want.qty, `${want.name} on the sheet (${got})`);
    assert.ok(c.rev >= 1);

    // An edit made in Roll20 is in the log, authored by its editor, and replays exactly.
    const x = steps.external;
    assert.equal(x.type, 'character.patch');
    assert.equal(x.body.origin, 'external');
    assert.equal(x.body.source, 'roll20');
    assert.equal(x.from.user, 'bo');
    assert.equal(x.from.role, 'player');
    assert.equal(x.auth.by, 'aotm');
    assert.equal(x.body.result.rev, x.body.base.rev + 1);
    const c2 = aotm.characters.get(r.cids[1]);
    assert.equal(hashOf(c2.data), again.sheets[r.cids[1]] ? hashOf(again.sheets[r.cids[1]].data) : null);
    assert.equal(c2.rev, again.sheets[r.cids[1]].rev);
    assert.equal(master.st.sheets[r.cids[1]].rev, c2.rev, 'the master folded it too');
    // A fold without holding engines (AOTM's core) agrees on everything else.
    assert.equal(coreFingerprint(replay(log, { model, packages: {} }, { party: pid, sheets: r.initialSheets })), coreFingerprint(table));

    // What players see of each other, through AOTM's context.
    const ctx1 = (await aotm.request('GET', `/parties/${pid}/context`, { user: 'ana' })).body;
    assert.deepEqual(validator.validate(SCHEMA('context'), ctx1), []);
    const own = ctx1.seats.find((s) => s.seat === r.seats[0]);
    const other = ctx1.seats.find((s) => s.seat === r.seats[1]);
    assert.ok(own.projection.inventory, 'a player sees their own inventory');
    assert.equal(other.projection.inventory, model.canonical.visibility?.inventory === 'table' ? other.projection.inventory : undefined);
    const ctxM = (await aotm.request('GET', `/parties/${pid}/context`, { user: 'mira' })).body;
    assert.deepEqual(validator.validate(SCHEMA('context'), ctxM), []);
    assert.ok(ctxM.seats.every((s) => s.projection?.inventory), 'the master sees every inventory');
    const ctxT = (await aotm.request('GET', '/table/context', { token: (await master.call('POST', `/parties/${pid}/tokens`, { role: 'app', scope: ['context:read'] })).token })).body;
    assert.deepEqual(validator.validate(SCHEMA('context'), ctxT), []);
    assert.ok(ctxT.seats.every((s) => !s.projection?.inventory), 'an app token sees no inventories');

    // The sealed handout: its recipient reads it, the other seat does not, and neither the relay
    // nor AOTM ever carried its text.
    const ho = steps.handout;
    const rec = r.hSeat === r.seats[0] ? p1 : p2;
    const not = rec === p1 ? p2 : p1;
    const logNot = (await not.call('GET', `/parties/${pid}/log`, { after: 0 })).entries;
    assert.ok(logNot.find((e) => e.seq === ho.seq).redacted, 'the other seat gets a stub');
    const opened = await rec.open(ho);
    assert.deepEqual(opened.content, r.sc.handout.content);
    assert.equal(await not.open(ho), null);
    assert.deepEqual((await master.open(ho)).content, r.sc.handout.content, 'the master can read it again');
    const secret = r.sc.handout.content.text;
    assert.ok(!aotm.traffic.some((t) => t.includes(secret)), 'AOTM never saw the plaintext');
    assert.ok(!r.relay.traffic.some((t) => t.includes(secret)), 'the relay never saw the plaintext');
    assert.ok(r.relay.traffic.every((t) => t.length <= 2048), 'room events within 2 KB');
  });
}

test('players cannot do what only the master does', async () => {
  const r = await runDowntime('blades');
  const { p1, aotm, pid, master } = r;
  const fails = async (fn, code) => { await assert.rejects(fn, (e) => e.body?.code === code); };
  await fails(() => p1.send('time.advance', { by: [{ unit: 'day', n: 1 }] }), 'propose');
  await fails(() => p1.send('event.raise', { event: 'heat', tracks: { heat: -9 } }), 'forbidden');
  await fails(() => p1.send('downtime.declare', { seat: r.seats[1], character: r.cids[1], activity: 'train' }, { mode: 'propose' }), 'forbidden');
  const prop = await p1.send('time.advance', { by: [{ unit: 'day', n: 1 }] }, { mode: 'propose' });
  await fails(() => p1.send('accept', { ref: prop.id }), 'forbidden');
  await fails(() => r.p2.send('reject', { ref: prop.id, code: 'withdrawn' }), 'forbidden');
  await p1.send('reject', { ref: prop.id, code: 'withdrawn' });
  // A player's own sheet: stress (self-service) yes, coin no.
  const cid = r.cids[0];
  await master.refresh();
  const rev = aotm.characters.get(cid).rev;
  await p1.send('character.patch', { character: cid, format: 'foundry:blades-in-the-dark', base: { rev }, ops: [{ op: 'replace', path: '/system/stress/value', value: '1' }] }, { to: ['master', `seat:${r.seats[0]}`] });
  await fails(() => p1.send('character.patch', { character: cid, format: 'foundry:blades-in-the-dark', base: { rev: rev + 1 }, ops: [{ op: 'replace', path: '/system/coins', value: '4' }] }), 'not-writable');
  await fails(() => p1.send('character.patch', { character: r.cids[1], format: 'roll20:Blades in the Dark', base: { rev: 0 }, ops: [{ op: 'replace', path: '/attribs/4/current', value: '0' }] }, { mode: 'propose' }), 'forbidden');
  // A stale base revision is a conflict.
  await fails(() => master.send('character.patch', { character: cid, format: 'foundry:blades-in-the-dark', base: { rev }, ops: [{ op: 'replace', path: '/system/coins', value: '4' }] }), 'conflict');
  // A transfer from an empty store is refused.
  await fails(() => master.send('resource.transfer', { from: { holding: 'h-lair' }, to: { character: cid }, items: [{ kind: 'item', id: 'fitd:fine-tools', name: 'Fine tools', qty: 5 }] }), 'invalid');
  // Only AOTM records edits made outside the log.
  await fails(() => p1.send('character.patch', { character: cid, format: 'foundry:blades-in-the-dark', base: { rev: rev + 1 }, ops: [{ op: 'replace', path: '/system/coins', value: '4' }], origin: 'external', source: 'foundry', result: { rev: rev + 2, hash: 'a'.repeat(64) } }), 'forbidden');
  // Someone who cannot edit the character cannot PUT it either.
  assert.equal((await aotm.request('PUT', `/characters/${cid}`, { user: 'bo', body: { data: aotm.characters.get(cid).data } })).status, 403);
  // An app token writes transcripts only.
  await fails(() => r.ttt.send('time.advance', { by: [{ unit: 'day', n: 1 }] }), 'forbidden');
  // The master moves the party; a hidden place is the master's alone.
  await master.send('event.raise', { event: 'travel', location: { world: 'doskvol', place: 'Crow\'s Foot', hidden: true } }, { to: ['table'] });
  assert.equal((await aotm.request('GET', `/parties/${pid}/context`, { user: 'mira' })).body.location.place, 'Crow\'s Foot');
  assert.equal((await aotm.request('GET', `/parties/${pid}/context`, { user: 'ana' })).body.location, null);
  assert.ok(aotm.checkChain(pid).ok);
});
