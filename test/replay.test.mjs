// Replay and offline play: the same log gives the same table however it arrives; a master cut
// off from AOTM keeps playing with signed provisional entries, uploads them later, and what no
// longer holds is rejected as a conflict, not lost.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runDowntime } from '../tools/flows.mjs';
import { replay, newTable, withSheets, fold, tableFingerprint } from '../reference/table.js';
import { verifyChain, redact } from '../reference/envelope.js';
import { SCHEMA } from '../reference/node.js';

test('replay is deterministic: whole, in pieces, and against tampering', async () => {
  const r = await runDowntime('2d20-crew');
  const log = r.aotm.logOf(r.pid);
  const env = { model: r.model, packages: r.packages };
  const a = replay(log, env, { party: r.pid, sheets: r.initialSheets });
  const b = withSheets(newTable(r.pid, r.model), r.initialSheets);
  for (let i = 0; i < log.length; i += 3) for (const e of log.slice(i, i + 3)) fold(b, e, env);
  assert.equal(tableFingerprint(a), tableFingerprint(b));
  assert.equal(tableFingerprint(a), tableFingerprint(r.aotm.tableOf(r.pid)));
  // Holding states agree with every client that ran the engine.
  const h = r.sc.holding.id;
  assert.equal(JSON.stringify(a.holdings[h].state), JSON.stringify(r.master.st.holdings[h].state));
  assert.equal(JSON.stringify(a.holdings[h].state), JSON.stringify(r.p1.st.holdings[h].state));
  // A changed entry breaks the chain; a redacted one does not.
  const tampered = log.map((e, i) => (i === 5 ? { ...e, body: { ...e.body, note: 'x' } } : e));
  assert.equal(verifyChain(tampered).ok, false);
  assert.equal(verifyChain(log.map((e, i) => (i % 2 ? redact(e) : e))).ok, true);
  const swapped = [...log];
  [swapped[3], swapped[4]] = [swapped[4], swapped[3]];
  assert.equal(verifyChain(swapped).ok, false);
});

test('offline: provisional entries, a player\'s signed proposal through the room, a conflict', async () => {
  const r = await runDowntime('fitd');
  const { master, p1, p2, aotm, pid, validator } = r;
  const before = aotm.logOf(pid).length;
  const cid = r.cids[0];
  const rev = aotm.characters.get(cid).rev;

  // The master's network goes; the room still works (or the table plays face to face).
  master.offline = true;
  const adv = await master.send('time.advance', { by: [{ unit: 'score', n: 1 }], reason: 'Played without a connection.' }, { to: ['*'] });
  assert.ok(adv.provisional && adv.sig);
  const patch = await master.send('character.patch', { character: cid, format: 'foundry:blades-in-the-dark', base: { rev }, ops: [{ op: 'replace', path: '/system/coins', value: '0' }] }, { to: ['master', `seat:${r.seats[0]}`] });
  assert.ok(patch.provisional);
  // A player proposes while also cut off: signed, through the room to the master.
  p2.offline = true;
  const decl = await p2.send('downtime.declare', { seat: r.seats[1], character: r.cids[1], activity: 'train', params: { track: 'insight' } }, { mode: 'propose', to: ['master', `seat:${r.seats[1]}`] });
  assert.ok(decl.provisional);
  await new Promise((res) => setTimeout(res, 5));
  assert.equal(master.outbox.length, 3, 'the master holds three provisional entries');
  // A forged one: signed by the wrong device.
  const forged = { ...master.outbox[0], id: 'e-forged', sig: { ...master.outbox[0].sig, kid: 'ana-k1' } };
  master.outbox.push(forged);
  // Meanwhile, online, the player changes their own sheet.
  await p1.send('character.patch', { character: cid, format: 'foundry:blades-in-the-dark', base: { rev }, ops: [{ op: 'replace', path: '/system/stress/value', value: '0' }] }, { to: ['master', `seat:${r.seats[0]}`] });
  assert.equal(aotm.logOf(pid).length, before + 1);

  // Back online: upload.
  master.offline = false;
  p2.offline = false;
  const res = await master.flush();
  const by = Object.fromEntries(res.results.map((x) => [x.id, x]));
  assert.equal(by[adv.id].status, 'appended');
  assert.equal(by[decl.id].status, 'appended');
  assert.equal(by[patch.id].status, 'conflict');
  assert.equal(by['e-forged'].status, 'refused');
  const log = aotm.logOf(pid);
  const rej = log.find((e) => e.type === 'reject' && e.body.ref === patch.id);
  assert.ok(rej && rej.body.code === 'conflict' && rej.auth.role === 'aotm');
  const up = log.find((e) => e.id === decl.id);
  assert.equal(up.auth.provisional, true);
  assert.equal(up.auth.user, 'bo');
  assert.ok(up.sig, 'the signature is kept');
  for (const e of log) assert.deepEqual(validator.validate(SCHEMA('envelope'), e), [], `${e.seq} ${e.type}`);
  assert.ok(aotm.checkChain(pid).ok);
  // Uploading again changes nothing (idempotent by id).
  master.outbox.push(...log.filter((e) => e.id === adv.id).map(({ seq, prev, auth, hash, ...x }) => x));
  const again = await master.flush();
  assert.equal(again.results[0].status, 'duplicate');
  await p2.refresh();
  assert.equal(p2.st.head, aotm.tableOf(pid).head);
  assert.equal(aotm.tableOf(pid).proposals[decl.id].type, 'downtime.declare');
});
