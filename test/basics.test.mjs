// Canonical JSON, SHA-256, the JSON Schema validator, dice, calendars, expressions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonical, sha256 } from '../reference/canonical.js';
import { Validator } from '../reference/schema.js';
import { seededRoll, checkRoll, readRoll } from '../reference/dice.js';
import { advanceTime, elapsed } from '../reference/calendar.js';
import { evaluate } from '../reference/activities.js';
import { loadModel } from '../reference/node.js';

test('sha256 matches node:crypto on many inputs', () => {
  const inputs = ['', 'abc', 'a'.repeat(55), 'a'.repeat(56), 'a'.repeat(64), 'a'.repeat(1000), 'più però ✓ 🎲', JSON.stringify({ x: [1, 2, 3] })];
  for (let i = 0; i < 50; i++) inputs.push(Array.from({ length: i * 7 }, (_, k) => String.fromCharCode(32 + ((k * 31 + i) % 90))).join(''));
  for (const s of inputs) assert.equal(sha256(s), createHash('sha256').update(s, 'utf8').digest('hex'), JSON.stringify(s).slice(0, 40));
});

test('canonical JSON sorts keys, drops undefined, refuses non-finite numbers', () => {
  assert.equal(canonical({ b: 1, a: [true, null, 'x'], c: undefined, d: { z: 0.5, y: -2 } }), '{"a":[true,null,"x"],"b":1,"d":{"y":-2,"z":0.5}}');
  assert.equal(canonical({ é: 1, e: 2 }), '{"e":2,"é":1}');
  assert.throws(() => canonical({ x: NaN }));
  assert.throws(() => canonical({ x: Infinity }));
});

test('the validator implements the keywords the schemas use', () => {
  const v = new Validator();
  v.add({
    $id: 'https://x.test/a.json',
    $defs: { n: { type: 'integer', minimum: 1, maximum: 3 } },
    type: 'object',
    required: ['n', 'kind'],
    properties: {
      n: { $ref: '#/$defs/n' },
      kind: { enum: ['a', 'b'] },
      s: { type: 'string', pattern: '^[a-z]+$', minLength: 2, maxLength: 4 },
      l: { type: 'array', items: { type: 'number' }, minItems: 1, uniqueItems: true },
      o: { type: 'object', propertyNames: { pattern: '^[a-z]$' }, additionalProperties: { type: 'boolean' } },
      one: { oneOf: [{ type: 'string' }, { type: 'integer' }] },
      c: { const: 7 },
      t: { type: 'string', format: 'date-time' },
      b: { $ref: 'b.json' },
    },
    additionalProperties: false,
    allOf: [{ if: { properties: { kind: { const: 'a' } } }, then: { required: ['s'] } }],
    dependentRequired: { c: ['t'] },
  });
  v.add({ $id: 'https://x.test/b.json', type: 'boolean' });
  const ok = { n: 2, kind: 'a', s: 'abc', l: [1, 2], o: { x: true }, one: 3, c: 7, t: '2026-12-12T20:00:00Z', b: false };
  assert.deepEqual(v.validate('https://x.test/a.json', ok), []);
  const bad = (patch) => v.validate('https://x.test/a.json', { ...ok, ...patch }).length > 0;
  assert.ok(bad({ n: 4 }));
  assert.ok(bad({ n: 1.5 }));
  assert.ok(bad({ kind: 'c' }));
  assert.ok(bad({ s: 'ABC' }));
  assert.ok(bad({ s: 'abcde' }));
  assert.ok(bad({ l: [] }));
  assert.ok(bad({ l: [1, 1] }));
  assert.ok(bad({ o: { xy: true } }));
  assert.ok(bad({ o: { x: 1 } }));
  assert.ok(bad({ one: 2.5 }));
  assert.ok(bad({ c: 8 }));
  assert.ok(bad({ t: 'yesterday' }));
  assert.ok(bad({ b: 'no' }));
  assert.ok(bad({ extra: 1 }));
  const { s, ...noS } = ok;
  assert.ok(v.validate('https://x.test/a.json', noS).length > 0, 'if/then');
  const { t, ...noT } = ok;
  assert.ok(v.validate('https://x.test/a.json', noT).length > 0, 'dependentRequired');
});

test('seeded dice are reproducible and checkable; reads', () => {
  const a = seededRoll('f'.repeat(64), '3d6', 'fitd');
  const b = seededRoll('f'.repeat(64), '3d6', 'fitd');
  assert.deepEqual(a, b);
  assert.ok(checkRoll(a));
  assert.ok(!checkRoll({ ...a, results: a.results.map((x) => (x % 6) + 1) }));
  assert.deepEqual(readRoll('2d6', [6, 6], 'fitd'), { value: 6, critical: true });
  assert.deepEqual(readRoll('0d6', [5, 2], 'fitd'), { value: 2, critical: false });
  assert.deepEqual(readRoll('2d20', [3, 15], 'successes', 11), { value: 1 });
  assert.equal(seededRoll('a'.repeat(64), '0d6', 'fitd').results.length, 2);
});

test('calendars: units, bases, phases, elapsed ticks', () => {
  const { model } = loadModel('dnd-5.2');
  const t = advanceTime(model, model.calendar.start, { by: [{ unit: 'week', n: 2 }, { unit: 'day', n: 3 }], phase: 'downtime' });
  assert.deepEqual(t, { t: { day: 17 }, phase: 'downtime' });
  assert.equal(elapsed(model, model.calendar.start, t, 'week'), 2);
  const f = loadModel('blades').model;
  const after = advanceTime(f, f.calendar.start, { by: [{ unit: 'score', n: 1 }] });
  assert.equal(after.phase, 'downtime');
  assert.equal(advanceTime(f, after, { by: [{ unit: 'downtime', n: 1 }] }).phase, 'free-play');
  assert.throws(() => advanceTime(f, after, { by: [{ unit: 'month', n: 1 }] }));
});

test('expressions: arithmetic, functions, variables, and nothing else', () => {
  assert.equal(evaluate('-floor($param.price/2)', { param: { price: 25 } }), -12);
  assert.equal(evaluate('ceil($param.price/10)', { param: { price: 25 } }), 3);
  assert.equal(evaluate('max($param.tier-1,0)', { param: { tier: 0 } }), 0);
  assert.equal(evaluate('-$roll', { roll: 4, param: {} }), -4);
  assert.equal(evaluate('-25*$param.count', { param: { count: 2 } }), -50);
  assert.throws(() => evaluate('process.exit(1)', { param: {} }));
  assert.throws(() => evaluate('$param.nope + 1', { param: {} }));
});
