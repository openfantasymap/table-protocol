// Slot tables (SPEC §13.3), the table's new messages (rolls, chat, receipts: §6) and a player's
// proposal of a change to their own character (§7.1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, loadValidator, loadModel, SCHEMA } from '../reference/node.js';
import { modelFromSlots, modelForSlots, lowerOnSheet, readSlot, readPath, effectFor, originOf } from '../reference/slots.js';
import { newTable, fold } from '../reference/table.js';
import { mayAppend } from '../reference/authority.js';
import { makeEntry, sequence } from '../reference/envelope.js';

const v = loadValidator();
const json = (p) => JSON.parse(readFileSync(join(ROOT, p), 'utf8'));
const tables = json('vectors/slots/_tables.json');
const modelOf = (name) => (tables[name].tabula?.model ? modelForSlots(tables[name], loadModel(tables[name].tabula.model).model) : modelFromSlots(tables[name]));

test('slot tables are valid, and the models they derive are valid system models', () => {
  for (const t of Object.values(tables)) {
    assert.deepEqual(v.validate(SCHEMA('slots'), t), [], t.ruleset);
    assert.deepEqual(v.validate(SCHEMA('model'), modelFromSlots(t)), [], t.ruleset);
  }
  assert.deepEqual(v.validate(SCHEMA('model'), modelOf('blades')), []);
});

test('slot vectors: the same effects lowered on Foundry, Roll20 and AOTM sheets', () => {
  const files = readdirSync(join(ROOT, 'vectors/slots')).filter((f) => f.endsWith('.json') && !f.startsWith('_')).sort();
  assert.ok(files.length >= 9);
  for (const f of files) {
    const c = json(`vectors/slots/${f}`);
    const model = modelOf(c.table);
    const sheet = c.sheet || json(c.sample);
    if (!c.expect.ok) {
      assert.throws(() => lowerOnSheet(model, sheet, c.effects, 'seed'), (e) => (e.code || 'error') === c.expect.code, f);
      continue;
    }
    const r = lowerOnSheet(model, sheet, c.effects, 'seed');
    assert.equal(r.format, c.expect.format, f);
    assert.deepEqual(r.ops, c.expect.ops, f);
    for (const s of tables[c.table].slots) assert.deepEqual(readSlot(model, tables[c.table], r.sheet, s), c.expect.slots[s.id], `${f}: ${s.id}`);
  }
});

test('one slot, two formats: Blades stress on a Foundry and a Roll20 sheet', () => {
  const t = tables.blades; const model = modelOf('blades');
  const stress = t.slots.find((s) => s.id === 'tracks.stress');
  const foundry = json('models/blades/samples/foundry-blades.json');
  const roll20 = json('models/blades/samples/roll20-blades.json');
  assert.equal(originOf(foundry), 'foundry');
  assert.equal(originOf(roll20), 'roll20');
  assert.deepEqual(readSlot(model, t, foundry, stress), { value: 5, max: 9 });
  assert.deepEqual(readSlot(model, t, roll20, stress), { value: 2, max: 9 });
  const fx = [effectFor(stress, { op: 'adjust', delta: 2 }, 'c1')];
  assert.deepEqual(lowerOnSheet(model, foundry, fx).ops.map((o) => o.path), ['/system/stress/value', '/system/stress/value']);
  assert.deepEqual(lowerOnSheet(model, roll20, fx).ops.map((o) => o.path), ['/attribs/4/name', '/attribs/4/current']);
  assert.equal(readPath(roll20, '@stress'), '2');
  assert.equal(readPath(foundry, 'system.attributes.prowess.skills.skirmish.value'), readSlot(model, t, foundry, t.slots.find((s) => s.id === 'roll.skirmish')));
});

// A table with a master and two seats, for the authority and fold checks below.
function table() {
  const st = newTable('p1');
  const env = { model: null };
  const sync = sequence(makeEntry({ party: 'p1', type: 'party.sync', from: { role: 'aotm' }, to: ['*'], body: { party: { name: 'T', ruleset: 'bitd', model: 'blades' }, master: { user: 'mira' }, seats: [{ seat: 's1', user: 'ana', character: { id: 'c1', format: 'roll20:Blades in the Dark', rev: 0 } }, { seat: 's2', user: 'bo', character: { id: 'c2', format: 'foundry:blades-in-the-dark', rev: 0 } }] }, id: 'sync' }), { seq: 1, prev: null, auth: { by: 'aotm', user: 'aotm', role: 'aotm', at: '2026-12-16T20:00:00.000Z' } });
  fold(st, sync, env);
  let seq = 1; let prev = sync.hash;
  const add = (e) => { const s = sequence(e, { seq: ++seq, prev, auth: { by: 'aotm', user: e.from.user, role: e.from.role, at: e.at.real } }); prev = s.hash; fold(st, s, env); return s; };
  return { st, env, add };
}
const ana = { role: 'player', user: 'ana', seats: ['s1'] };
const mira = { role: 'master', user: 'mira' };
const fromAna = { role: 'player', user: 'ana', seat: 's1' };
const ev = (o) => makeEntry({ party: 'p1', ...o });

test('authority: rolls, chat and receipts; a player proposes changes to their own character only', () => {
  const { st } = table();
  const stress = { op: 'adjust', target: { character: 'c1' }, field: 'tracks.stress', delta: -1 };
  const ok = (e, who) => mayAppend(st, e, who).ok;
  assert.ok(ok(ev({ type: 'roll.request', from: { role: 'master', user: 'mira' }, body: { check: { slot: 'roll.hunt' } } }), mira));
  assert.ok(!ok(ev({ type: 'roll.request', from: fromAna, body: { check: { slot: 'roll.hunt' } } }), ana));
  assert.ok(ok(ev({ type: 'roll.result', from: fromAna, body: { seat: 's1', check: { slot: 'roll.hunt' }, roll: { mode: 'declared', dice: '2d6', results: [3, 6], value: 6 } } }), ana));
  assert.ok(!ok(ev({ type: 'roll.result', from: fromAna, body: { seat: 's2', check: { slot: 'roll.hunt' }, roll: { mode: 'declared', dice: '2d6', results: [3, 6] } } }), ana));
  assert.ok(ok(ev({ type: 'chat.message', from: fromAna, to: ['master'], body: { text: 'hi' } }), ana));
  assert.ok(ok(ev({ type: 'receipt', from: fromAna, to: ['master', 'seat:s1'], body: { refs: ['x'], state: 'seen' } }), ana));
  assert.ok(!ok(ev({ type: 'receipt', from: { role: 'player', user: 'ana' }, body: { refs: ['x'], state: 'seen' } }), ana));
  const mine = { type: 'event.raise', from: fromAna, body: { event: 'slot', target: { character: 'c1' }, effects: [stress] } };
  assert.ok(ok(ev({ ...mine, mode: 'propose' }), ana));
  assert.equal(mayAppend(st, ev({ ...mine }), ana).code, 'propose');
  assert.ok(!ok(ev({ ...mine, mode: 'propose', body: { event: 'slot', target: { character: 'c2' }, effects: [{ ...stress, target: { character: 'c2' } }] } }), ana));
  assert.ok(!ok(ev({ ...mine, mode: 'propose', body: { event: 'heat', target: { character: 'c1' }, tracks: { heat: -2 }, effects: [stress] } }), ana));
  assert.ok(!ok(ev({ ...mine, mode: 'propose', body: { event: 'slot', target: { character: 'c1' }, effects: [stress, { ...stress, target: { character: 'c2' } }] } }), ana));
});

test('fold: roll requests gather results, receipts gather states, chat changes nothing', () => {
  const { st, add } = table();
  const before = JSON.stringify(st);
  add(ev({ type: 'chat.message', from: fromAna, body: { text: 'hello' }, id: 'chat1' }));
  assert.equal(JSON.stringify({ ...st, rev: 1, head: JSON.parse(before).head }), before);
  const rq = add(ev({ type: 'roll.request', from: { role: 'master', user: 'mira' }, body: { check: { slot: 'roll.save-wis', label: 'Wisdom save' }, dc: 13 }, id: 'rq1' }));
  add(ev({ type: 'roll.result', from: fromAna, causes: [rq.id], body: { request: rq.id, seat: 's1', check: { slot: 'roll.save-wis' }, roll: { mode: 'declared', dice: '1d20', results: [15], value: 15 }, total: 18, outcome: 'success' }, id: 'rr1' }));
  assert.deepEqual(st.rolls.rq1.results.s1, { id: 'rr1', seq: 4, total: 18, value: 15, outcome: 'success' });
  add(ev({ type: 'receipt', from: fromAna, body: { refs: ['rq1'], state: 'seen' }, id: 'rc1' }));
  add(ev({ type: 'receipt', from: fromAna, body: { refs: ['rq1'], state: 'applied' }, id: 'rc2' }));
  assert.deepEqual(st.receipts.rq1, { 'seat:s1': 'applied' });
  add(ev({ type: 'roll.result', from: fromAna, body: { request: 'nope', seat: 's1', check: { slot: 'roll.hunt' }, roll: { mode: 'declared', dice: '1d6', results: [2] } }, id: 'rr2' }));
  assert.match(st.errors.at(-1).why, /unknown roll request/);
});

test('envelope vectors of the new messages', () => {
  for (const t of ['roll.request', 'roll.result', 'chat.message', 'receipt']) assert.deepEqual(v.validate(SCHEMA('envelope'), json(`vectors/envelopes/valid/${t}.json`)), [], t);
});
