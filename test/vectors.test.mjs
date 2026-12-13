// Conformance vectors (vectors/) and the worked examples (examples/, and the JSON blocks of
// SPEC.md marked as entries): any implementation of Tabula should pass these.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, loadValidator, loadModel, SCHEMA } from '../reference/node.js';
import { replay, tableFingerprint, coreFingerprint } from '../reference/table.js';
import { verifyChain } from '../reference/envelope.js';
import { checkPatch, diff, applyPatch } from '../reference/patch.js';
import { deviceFromJwk, openHandout, checkReveal } from '../reference/seal.js';
import { select } from '../reference/projection.js';
import { bodySchemas } from '../tools/schemas.mjs';

const v = loadValidator();
const json = (p) => JSON.parse(readFileSync(join(ROOT, p), 'utf8'));
const files = (d) => readdirSync(join(ROOT, d)).filter((f) => f.endsWith('.json')).sort();

test('the body schemas on disk are the ones tools/schemas.mjs makes', () => {
  for (const [type, s] of Object.entries(bodySchemas())) assert.deepEqual(json(`schemas/bodies/${type}.schema.json`), s, type);
  assert.equal(files('schemas/bodies').length, Object.keys(bodySchemas()).length);
});

test('valid envelopes validate, invalid ones do not', () => {
  for (const f of files('vectors/envelopes/valid')) assert.deepEqual(v.validate(SCHEMA('envelope'), json(`vectors/envelopes/valid/${f}`)), [], f);
  for (const f of files('vectors/envelopes/invalid')) assert.ok(v.validate(SCHEMA('envelope'), json(`vectors/envelopes/invalid/${f}`)).length > 0, f);
});

test('patch vectors', () => {
  for (const f of files('vectors/patches')) {
    const c = json(`vectors/patches/${f}`);
    const { model } = loadModel(c.model);
    const sheet = json(c.sample);
    const format = c.format;
    const r = checkPatch(model, sheet, { character: 'c', format, base: { rev: 0 }, ops: c.ops }, { self: c.self });
    assert.equal(r.ok, c.expect.ok, `${f}: ${JSON.stringify(r.errors)}`);
    if (!c.expect.ok) assert.equal(r.errors[0].code, c.expect.code, f);
    for (const [path, want] of Object.entries(c.expect.projection || {})) {
      const got = path.endsWith('.length') ? select(r.projection, path.replace(/\.length$/, ''))[0].length : select(r.projection, path)[0];
      assert.equal(got, want, `${f}: ${path}`);
    }
  }
});

test('diff vectors: edits made outside the log', () => {
  const fs = files('vectors/diff');
  assert.ok(fs.length >= 5);
  for (const f of fs) {
    const c = json(`vectors/diff/${f}`);
    assert.deepEqual(diff(c.before, c.after), c.ops, f);
    assert.deepEqual(applyPatch(c.before, c.ops), c.after, f);
    assert.throws(() => applyPatch(c.after, c.ops.filter((o) => o.op === 'test').length ? c.ops : [{ op: 'test', path: '', value: c.before }]), `${f}: the tests guard the old values`);
  }
});

test('the sealed handout vector', async () => {
  const c = json('vectors/seal/handout.json');
  const ana = await deviceFromJwk(c.recipient.jwk);
  const bo = await deviceFromJwk(c.outsider.jwk);
  assert.deepEqual((await openHandout(ana, c.entry, c.sealed, c.sender)).content, c.expect.content);
  assert.equal(await openHandout(bo, c.entry, c.sealed, c.sender), null);
  assert.ok(checkReveal(c.sealed, c.expect.reveal));
});

test('every example entry is valid and every example replays to its vector', () => {
  const ex = files('examples');
  assert.equal(ex.length, 5);
  for (const f of files('vectors/replay')) {
    const c = json(`vectors/replay/${f}`);
    const e = json(c.example);
    for (const x of e.entries) assert.deepEqual(v.validate(SCHEMA('envelope'), x), [], `${c.example} ${x.seq}`);
    assert.ok(verifyChain(e.entries).ok);
    const { model, packages } = loadModel(e.model);
    const st = replay(e.entries, { model, packages }, { party: e.party, sheets: e.sheets });
    assert.equal(st.rev, c.expect.rev);
    assert.equal(st.head, c.expect.head);
    assert.deepEqual(st.errors, c.expect.errors);
    assert.equal(tableFingerprint(st), c.expect.fingerprint, f);
    for (const [h, fp] of Object.entries(c.expect.holdings)) assert.equal(st.holdings[h].report?.fingerprint ?? null, fp);
    for (const [cid, s] of Object.entries(c.expect.sheets)) assert.equal(st.sheets[cid].rev, s.rev);
    assert.equal(coreFingerprint(replay(e.entries, { model, packages: {} }, { party: e.party, sheets: e.sheets })), c.expect.coreFingerprint, `${f}: core`);
    assert.ok(e.entries.some((x) => x.type === 'character.patch' && x.body.origin === 'external'), `${f}: an external edit`);
  }
});

test('the JSON entries in SPEC.md are valid', () => {
  const spec = readFileSync(join(ROOT, 'SPEC.md'), 'utf8');
  const blocks = [...spec.matchAll(/```json entry\n([\s\S]*?)```/g)].map((m) => m[1]);
  assert.ok(blocks.length >= 10, `SPEC.md has ${blocks.length} entry blocks`);
  for (const b of blocks) {
    const e = JSON.parse(b);
    assert.deepEqual(v.validate(SCHEMA('envelope'), e), [], b.slice(0, 120));
  }
  const ctx = [...spec.matchAll(/```json context\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]));
  for (const c of ctx) assert.deepEqual(v.validate(SCHEMA('context'), c), []);
  const models = [...spec.matchAll(/```json model\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]));
  assert.ok(ctx.length >= 1);
  assert.ok(models.length >= 0);
});
