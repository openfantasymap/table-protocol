// character.patch safety: RFC 6902 behaviour, nothing outside the writable paths, the sheet still
// a valid sheet of its format afterwards; and lowering canonical effects into patches for every
// format of every model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadModel, samples, modelIds } from '../reference/node.js';
import { applyPatch, checkPatch, lower, matchPointer, PatchError } from '../reference/patch.js';
import { project, detectFormat } from '../reference/projection.js';

const sheet = (model, file) => structuredClone(samples(model).find((s) => s.file === file).sheet);

test('RFC 6902: add, remove, replace, move, copy, test; atomic', () => {
  const d = { a: { b: 1 }, l: [1, 2] };
  assert.deepEqual(applyPatch(d, [{ op: 'add', path: '/l/1', value: 9 }]), { a: { b: 1 }, l: [1, 9, 2] });
  assert.deepEqual(applyPatch(d, [{ op: 'add', path: '/l/-', value: 3 }]).l, [1, 2, 3]);
  assert.deepEqual(applyPatch(d, [{ op: 'remove', path: '/a/b' }]).a, {});
  assert.deepEqual(applyPatch(d, [{ op: 'replace', path: '/a/b', value: 2 }]).a.b, 2);
  assert.deepEqual(applyPatch(d, [{ op: 'move', from: '/a/b', path: '/c' }]), { a: {}, l: [1, 2], c: 1 });
  assert.deepEqual(applyPatch(d, [{ op: 'copy', from: '/l', path: '/m' }]).m, [1, 2]);
  assert.throws(() => applyPatch(d, [{ op: 'replace', path: '/a/x', value: 1 }]), PatchError);
  assert.throws(() => applyPatch(d, [{ op: 'test', path: '/a/b', value: 2 }]), PatchError);
  assert.throws(() => applyPatch(d, [{ op: 'add', path: '/l/5', value: 1 }]), PatchError);
  assert.throws(() => applyPatch(d, [{ op: 'remove', path: '' }]), PatchError);
  assert.deepEqual(d, { a: { b: 1 }, l: [1, 2] }, 'the original is untouched');
  assert.deepEqual(applyPatch({ 'a/b': { '~': 1 } }, [{ op: 'replace', path: '/a~1b/~0', value: 2 }]), { 'a/b': { '~': 2 } });
});

test('pointer patterns', () => {
  assert.ok(matchPointer('/system/currency/*', '/system/currency/gp'));
  assert.ok(!matchPointer('/system/currency/*', '/system/currency'));
  assert.ok(!matchPointer('/system/currency/*', '/system/currency/gp/x'));
  assert.ok(matchPointer('/system/harm/**', '/system/harm/lesser/0'));
  assert.ok(matchPointer('/items/-', '/items/-'));
});

test('a patch may not touch what the format does not let it', () => {
  const { model } = loadModel('dnd-5.2');
  const s = sheet('dnd-5.2', 'foundry-dnd5e.json');
  const deny = (ops, who) => {
    const r = checkPatch(model, s, { character: 'c1', format: 'foundry:dnd5e', base: { rev: 0 }, ops }, who);
    assert.equal(r.ok, false, JSON.stringify(ops));
    return r.errors[0].code;
  };
  assert.equal(deny([{ op: 'replace', path: '/name', value: 'Mallory' }]), 'not-writable');
  assert.equal(deny([{ op: 'replace', path: '/_stats/systemId', value: 'other' }]), 'not-writable');
  assert.equal(deny([{ op: 'add', path: '/system/attributes/ac', value: 30 }]), 'not-writable');
  assert.equal(deny([{ op: 'move', from: '/system/currency/gp', path: '/system/details/gp' }]), 'not-writable');
  // Players on their own: only selfService (hit points), not money.
  assert.equal(deny([{ op: 'replace', path: '/system/currency/gp', value: 9999 }], { self: true }), 'not-writable');
  assert.ok(checkPatch(model, s, { character: 'c1', format: 'foundry:dnd5e', base: { rev: 0 }, ops: [{ op: 'replace', path: '/system/attributes/hp/value', value: 15 }] }, { self: true }).ok);
});

test('after a patch the sheet is still a sheet of its format, within bounds', () => {
  const { model } = loadModel('dnd-5.2');
  const s = sheet('dnd-5.2', 'foundry-dnd5e.json');
  const body = (ops) => ({ character: 'c1', format: 'foundry:dnd5e', base: { rev: 0 }, ops });
  let r = checkPatch(model, s, body([{ op: 'replace', path: '/system/currency/gp', value: -5 }]));
  assert.equal(r.errors[0].code, 'bounds');
  r = checkPatch(model, s, body([{ op: 'replace', path: '/system/currency/gp', value: 'lots' }]));
  assert.ok(r.ok, 'a string is read as null, not a crash');
  r = checkPatch(model, s, body([{ op: 'replace', path: '/items/0', value: { name: 'x', type: 'loot', system: { quantity: -3 } } }]));
  assert.equal(r.errors[0].code, 'bounds');
  r = checkPatch(model, s, body([{ op: 'test', path: '/system/currency/gp', value: 1 }, { op: 'replace', path: '/system/currency/gp', value: 1 }]));
  assert.equal(r.errors[0].code, 'conflict', 'a failed test is a conflict');
  r = checkPatch(model, s, body([{ op: 'replace', path: '/system/currency/gp', value: 100 }]));
  assert.ok(r.ok);
  assert.equal(r.projection.currencies.gp, 100);
  // Roll20: no renaming attributes, no adding attributes outside the list.
  const r20 = sheet('dnd-5.2', 'roll20-5e-legacy.json');
  const rb = (ops) => ({ character: 'c2', format: 'roll20:5th Edition Legacy', base: { rev: 0 }, ops });
  assert.equal(checkPatch(model, r20, rb([{ op: 'replace', path: '/attribs/0/name', value: 'gp' }])).errors[0].code, 'not-writable');
  assert.equal(checkPatch(model, r20, rb([{ op: 'add', path: '/attribs/-', value: { name: 'strength', current: '20', max: '' } }])).errors[0].code, 'not-writable');
  assert.equal(checkPatch(model, r20, rb([{ op: 'remove', path: '/attribs/2' }])).errors[0].code, 'not-writable');
  const gpAt = r20.attribs.findIndex((a) => a.name === 'gp');
  assert.ok(checkPatch(model, r20, rb([{ op: 'replace', path: `/attribs/${gpAt}/current`, value: '100' }])).ok);
});

// Lowering: every format of every model writes what its `write` map promises, and the patch it
// makes passes its own checks.
for (const id of modelIds()) {
  test(`${id}: canonical effects lower into valid patches for every format`, () => {
    const { model } = loadModel(id);
    for (const s of samples(id)) {
      const fmt = detectFormat(model, s.sheet);
      const before = project(model, s.sheet);
      const effects = [];
      const cur = model.canonical.currencies[0];
      if (cur && fmt.write[`currencies.${cur.id}`] || (cur && fmt.write.currencies)) effects.push({ op: 'adjust', field: `currencies.${cur.id}`, delta: 1 });
      const tr = Object.keys(fmt.write).find((k) => k.startsWith('tracks.'));
      if (tr) effects.push({ op: 'adjust', field: tr, delta: -1 });
      if (fmt.write['inventory.add']) effects.push({ op: 'item.add', item: { kind: 'item', id: 'test:lantern', name: 'Hooded lantern', qty: 2 } });
      assert.ok(effects.length >= 1, `${s.file}: the format writes something`);
      let sh = s.sheet;
      for (const e of effects) {
        const ops = lower(model, fmt.id, sh, { ...e, target: { character: 'c' } }, 'seed');
        const r = checkPatch(model, sh, { character: 'c', format: fmt.id, base: { rev: 0 }, ops });
        assert.ok(r.ok, `${s.file} ${e.op} ${e.field || ''}: ${JSON.stringify(r.errors)}`);
        sh = r.sheet;
      }
      const after = project(model, sh);
      if (effects.some((e) => e.field?.startsWith('currencies.'))) assert.equal(after.currencies[cur.id], (before.currencies[cur.id] ?? 0) + 1, `${s.file}: currency`);
      if (tr) {
        const k = tr.split('.')[1];
        assert.equal(after.tracks[k].value, Math.max(0, (before.tracks[k].value ?? 0) - 1), `${s.file}: ${tr}`);
      }
      if (fmt.write['inventory.add']) {
        const items = after.inventory.filter((x) => x.name === 'Hooded lantern');
        assert.equal(items.reduce((a, b) => a + b.qty, 0), 2, `${s.file}: inventory`);
      }
      // Another add of the same item stacks where the format has a quantity.
      if (fmt.write['inventory.add']?.qty) {
        const ops = lower(model, fmt.id, sh, { op: 'item.add', target: { character: 'c' }, item: { kind: 'item', id: 'test:lantern', name: 'Hooded lantern', qty: 1 } }, 'seed2');
        const r = checkPatch(model, sh, { character: 'c', format: fmt.id, base: { rev: 0 }, ops });
        assert.ok(r.ok);
        assert.equal(r.projection.inventory.find((x) => x.name === 'Hooded lantern').qty, 3);
      }
    }
  });
}

test('lowering refuses to spend money that is not there, and clamps tracks', () => {
  const { model } = loadModel('mothership');
  const s = sheet('mothership', 'aotm-mothership.json');
  const ops = lower(model, 'aotm:mothership1e', s, { op: 'adjust', target: { character: 'c' }, field: 'currencies.credits', delta: -1000 });
  const r = checkPatch(model, s, { character: 'c', format: 'aotm:mothership1e', base: { rev: 0 }, ops });
  assert.equal(r.ok, false);
  assert.equal(r.errors[0].code, 'bounds');
  const ops2 = lower(model, 'aotm:mothership1e', s, { op: 'adjust', target: { character: 'c' }, field: 'tracks.stress', delta: -50 });
  assert.equal(ops2.find((o) => o.op === 'replace').value, 0);
});
