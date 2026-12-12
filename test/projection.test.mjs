// Projections: every model's sample sheets give their expected canonical fields, valid against
// the projection schema; formats are told apart; visibility hides what a reader may not see.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadModel, modelIds, samples, loadValidator, SCHEMA } from '../reference/node.js';
import { project, detectFormat, visibleProjection, select, evalRule } from '../reference/projection.js';

const v = loadValidator();
const MODELS = ['2d20-crew', 'd100-horror', 'fitd', 'fitd-space', 'srd52'];

test('the five system models are there and valid', () => {
  assert.deepEqual(modelIds(), MODELS);
  for (const id of MODELS) {
    const { model, packages } = loadModel(id);
    assert.deepEqual(v.validate(SCHEMA('model'), model), [], id);
    assert.equal(model.id, id);
    for (const h of model.holdings.filter((x) => x.engine === 'tabula-glassbox/1')) {
      assert.ok(Object.values(packages).some((p) => `${p.id}`.length && p.rulesText), `${id}: package for ${h.type}`);
    }
    assert.ok(model.content.length && model.compatibility.length, `${id}: licence and compatibility`);
  }
});

for (const id of MODELS) {
  test(`${id}: sample sheets project as expected`, () => {
    const { model } = loadModel(id);
    const ss = samples(id);
    assert.ok(ss.length >= 2, 'at least two sample sheets');
    const formats = new Set();
    for (const s of ss) {
      const fmt = detectFormat(model, s.sheet);
      assert.ok(fmt, `${s.file}: detected`);
      formats.add(fmt.id);
      const p = project(model, s.sheet);
      assert.deepEqual(v.validate(SCHEMA('projection'), p), [], s.file);
      assert.deepEqual(p, s.expected, `${s.file}: projection`);
      assert.ok(p.name.length > 0);
    }
    assert.equal(formats.size, ss.length, 'each sample is a different format');
    // No other model reads them.
    for (const other of MODELS.filter((x) => x !== id)) {
      const om = loadModel(other).model;
      for (const s of ss) assert.equal(detectFormat(om, s.sheet), null, `${other} must not read ${id}/${s.file}`);
    }
  });
}

test('paths: filters, wildcards, indices', () => {
  const doc = { items: [{ type: 'a', n: 1, s: { q: 2 } }, { type: 'b', n: 2 }, { type: 'a', n: 3 }], o: { x: { v: 1 }, y: { v: 2 } } };
  assert.deepEqual(select(doc, 'items[?type=a].n'), [1, 3]);
  assert.deepEqual(select(doc, 'items[1].n'), [2]);
  assert.deepEqual(select(doc, 'o.*.v'), [1, 2]);
  assert.deepEqual(select(doc, 'items[].s.q'), [2]);
  assert.equal(evalRule({ sum: [{ path: 'items[?type=a].n', all: true }] }, doc), 4);
  assert.equal(evalRule({ first: [{ path: 'nope' }, { const: 9 }] }, doc), 9);
  assert.deepEqual(evalRule({ keysWhere: 'f', equals: true, prefix: 't-' }, { f: { a: true, b: false, c: 'on' } }), ['t-a', 't-c']);
});

test('pre-v10 Foundry exports (data instead of system) are read', () => {
  const { model } = loadModel('2d20-crew');
  const s = samples('2d20-crew').find((x) => x.file === 'foundry-sta.json').sheet;
  const old = { ...s, data: s.system, flags: { exportSource: { system: 'sta' } } };
  delete old.system;
  delete old._stats;
  old._stats = undefined;
  const p = project(model, { ...old, _stats: undefined }, 'foundry:sta');
  assert.equal(p.tracks.stress.value, 7);
});

test('visibility: the master sees all, a player the table fields of others, an observer the name', () => {
  const { model } = loadModel('fitd');
  const p = project(model, samples('fitd')[1].sheet);
  assert.deepEqual(visibleProjection(model, p, { role: 'master' }), p);
  assert.deepEqual(visibleProjection(model, p, { role: 'player', own: true }), p);
  const other = visibleProjection(model, p, { role: 'player', own: false });
  assert.ok(other.tracks && other.conditions && other.currencies, 'fitd shows stress, harm and coin at the table');
  assert.equal(other.stash, undefined);
  assert.equal(other.inventory, undefined);
  assert.equal(other.relationships, undefined);
  const obs = visibleProjection(model, p, { role: 'observer' });
  assert.deepEqual(Object.keys(obs).sort(), ['format', 'model', 'name']);
});
