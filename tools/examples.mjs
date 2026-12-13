// Writes examples/ (one downtime log per system model, as the master sees it) and vectors/
// (conformance vectors: envelopes, patches, a sealed handout, replays). Run it once:
//   node tools/examples.mjs
// The files are committed; test/vectors.test.mjs checks them. Sealing and device keys are
// random, so running it again gives different (equally valid) files.
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runDowntime, SCENARIOS } from './flows.mjs';
import { ROOT, samples, loadModel } from '../reference/node.js';
import { detectFormat } from '../reference/projection.js';
import { replay, tableFingerprint, coreFingerprint } from '../reference/table.js';
import { diff } from '../reference/patch.js';
import { makeEntry } from '../reference/envelope.js';
import { makeDeviceKeys, sealHandout } from '../reference/seal.js';

const write = (p, v) => { mkdirSync(join(ROOT, p, '..'), { recursive: true }); writeFileSync(join(ROOT, p), `${JSON.stringify(v, null, 2)}\n`); };

for (const id of Object.keys(SCENARIOS)) {
  const r = await runDowntime(id, { fixed: true });
  const entries = r.aotm.logOf(r.pid);
  const env = { model: r.model, packages: r.packages };
  const st = replay(entries, env, { party: r.pid, sheets: r.initialSheets });
  write(`examples/${id}-downtime.json`, {
    about: `A downtime between two sessions with the ${id} model: the master (mira) lets time pass, the holding works and reports, ana declares an activity, bo's comes from a TTT transcript suggestion, the master resolves both, an item goes from the holding to a sheet, and a handout is sealed for one seat. Users and characters are invented.`,
    model: id,
    party: r.pid,
    users: { master: 'mira', seats: Object.fromEntries(r.seats.map((s, i) => [s, { user: ['ana', 'bo'][i], character: r.cids[i] }])) },
    speakers: r.speakers,
    sheets: r.initialSheets,
    entries,
  });
  write(`vectors/replay/${id}.json`, {
    about: 'Replay the example log from its sheets: the table must end with this head, rev and fingerprint (SHA-256 of the canonical table), and each holding with this engine fingerprint. A fold that runs no holding engine (AOTM\'s core fold) must reach coreFingerprint: the table without the engines\' state.',
    example: `examples/${id}-downtime.json`,
    expect: {
      rev: st.rev,
      head: st.head,
      fingerprint: tableFingerprint(st),
      coreFingerprint: coreFingerprint(replay(entries, { model: r.model, packages: {} }, { party: r.pid, sheets: r.initialSheets })),
      sheets: Object.fromEntries(Object.entries(st.sheets).map(([k, v]) => [k, { rev: v.rev }])),
      holdings: Object.fromEntries(Object.values(st.holdings).map((h) => [h.id, h.report?.fingerprint ?? null])),
      errors: [],
    },
  });
  console.log(id, entries.length, 'entries');
}

// ------------------------------------------------------------------------------- envelopes
const base = makeEntry({ party: 'p1', type: 'time.advance', body: { by: [{ unit: 'day', n: 1 }] }, from: { role: 'master', user: 'mira' }, to: ['*'], id: 'e-valid-1', real: '2026-12-12T20:00:00.000Z' });
const valid = {
  'time.advance': base,
  reject: makeEntry({ party: 'p1', type: 'reject', body: { ref: 'e-ana-007', code: 'withdrawn', why: 'Changed my mind.' }, from: { role: 'player', user: 'ana', seat: 's1' }, to: ['master', 'seat:s1'], id: 'e-valid-2', real: '2026-12-12T20:01:00.000Z' }),
  'handout.reveal': makeEntry({ party: 'p1', type: 'handout.reveal', body: { handout: 'e-mira-020', salt: 'q83vEjRWeJ8=', content: { text: 'The smith knows.' } }, from: { role: 'master', user: 'mira' }, to: ['*'], id: 'e-valid-3', real: '2026-12-12T20:02:00.000Z' }),
  'handout.send.public': makeEntry({ party: 'p1', type: 'handout.send', body: { title: 'A map of the docks', public: { text: 'Drawn in charcoal.', media: ['https://example.org/docks.png'] } }, from: { role: 'master', user: 'mira' }, to: ['table'], id: 'e-valid-4', real: '2026-12-12T20:03:00.000Z' }),
  'event.raise': makeEntry({ party: 'p1', type: 'event.raise', body: { event: 'clock', clocks: [{ clock: 'bluecoat-case', ticks: 2, size: 8, label: 'The Bluecoats build a case' }] }, from: { role: 'master', user: 'mira' }, to: ['table'], id: 'e-valid-5', real: '2026-12-12T20:04:00.000Z' }),
};
for (const [k, e] of Object.entries(valid)) write(`vectors/envelopes/valid/${k}.json`, e);
const invalid = {
  'wrong-version': { ...base, v: 'tabula/9' },
  'unknown-type': { ...base, type: 'time.rewind' },
  'no-body': (({ body, ...x }) => x)(base),
  'bad-recipient': { ...base, to: ['everyone'] },
  'seq-without-hash': { ...base, seq: 3 },
  'bad-unit': { ...base, body: { by: [{ unit: 'Day', n: 1 }] } },
  'zero-advance': { ...base, body: { by: [{ unit: 'day', n: 0 }] } },
  'extra-field': { ...base, secret: 'x' },
  'patch-bad-pointer': { ...base, type: 'character.patch', body: { character: 'c1', format: 'foundry:dnd5e', base: { rev: 0 }, ops: [{ op: 'replace', path: 'system/currency/gp', value: 1 }] } },
  'handout-both': { ...base, type: 'handout.send', body: { title: 'x', public: { text: 'y' }, sealed: { alg: 'ECDH-P256+HKDF-SHA256+A256GCM', from: 'k', iv: 'AA==', ct: 'AA==', keys: [{ to: 'master', kid: 'k', iv: 'AA==', wrap: 'AA==' }], commit: 'a'.repeat(64) } } },
  'transfer-zero': { ...base, type: 'resource.transfer', body: { from: { holding: 'h1' }, to: { character: 'c1' }, items: [{ kind: 'item', id: 'srd:rope', qty: 0 }] } },
  'adjust-without-delta': { ...base, type: 'downtime.resolve', body: { declare: 'e1', outcome: 'done', effects: [{ op: 'adjust', target: { character: 'c1' }, field: 'currencies.gp' }] } },
};
for (const [k, e] of Object.entries(invalid)) write(`vectors/envelopes/invalid/${k}.json`, e);

// ------------------------------------------------------------------------------- patches
const patchCases = [
  { name: 'dnd5e-gold', model: 'dnd-5.2', sample: 'foundry-dnd5e.json', ops: [{ op: 'replace', path: '/system/currency/gp', value: 250 }], expect: { ok: true, projection: { 'currencies.gp': 250 } } },
  { name: 'dnd5e-rename', model: 'dnd-5.2', sample: 'foundry-dnd5e.json', ops: [{ op: 'replace', path: '/name', value: 'Someone else' }], expect: { ok: false, code: 'not-writable' } },
  { name: 'dnd5e-self-gold', model: 'dnd-5.2', sample: 'foundry-dnd5e.json', self: true, ops: [{ op: 'replace', path: '/system/currency/gp', value: 9999 }], expect: { ok: false, code: 'not-writable' } },
  { name: 'dnd5e-negative', model: 'dnd-5.2', sample: 'foundry-dnd5e.json', ops: [{ op: 'replace', path: '/system/currency/gp', value: -1 }], expect: { ok: false, code: 'bounds' } },
  { name: 'blades-stress-self', model: 'blades', sample: 'foundry-blades.json', self: true, ops: [{ op: 'replace', path: '/system/stress/value', value: '7' }], expect: { ok: true, projection: { 'tracks.stress.value': 7 } } },
  { name: 'blades-stale', model: 'blades', sample: 'foundry-blades.json', ops: [{ op: 'test', path: '/system/coins', value: '9' }, { op: 'replace', path: '/system/coins', value: '0' }], expect: { ok: false, code: 'conflict' } },
  { name: 'roll20-rename-attribute', model: 'blades', sample: 'roll20-blades.json', ops: [{ op: 'replace', path: '/attribs/0/name', value: 'coin' }], expect: { ok: false, code: 'not-writable' } },
  { name: 'roll20-new-item-row', model: 'blades', sample: 'roll20-blades.json', ops: [{ op: 'add', path: '/attribs/-', value: { name: 'repeating_item_-Nzzzzzzzzzzzzzzzzz_name', current: 'Spirit bottle', max: '' } }], expect: { ok: true, projection: { 'inventory.length': 3 } } },
  { name: 'roll20-foreign-attribute', model: 'blades', sample: 'roll20-blades.json', ops: [{ op: 'add', path: '/attribs/-', value: { name: 'crew_tier', current: '4', max: '' } }], expect: { ok: false, code: 'not-writable' } },
  { name: 'mothership-equipment', model: 'mothership', sample: 'aotm-mothership.json', ops: [{ op: 'add', path: '/equipment/-', value: { id: 'e9', name: 'Oxygen tank', quantity: 2 } }], expect: { ok: true, projection: { 'inventory.length': 5 } } },
  { name: 'mothership-strip-required', model: 'mothership', sample: 'aotm-mothership.json', ops: [{ op: 'remove', path: '/credits' }], expect: { ok: false, code: 'format' } },
  { name: 'sta-reputation', model: 'sta', sample: 'foundry-sta.json', ops: [{ op: 'replace', path: '/system/reputation', value: 11 }], expect: { ok: true, projection: { 'tracks.reputation.value': 11 } } },
];
for (const c of patchCases) {
  const s = samples(c.model).find((x) => x.file === c.sample);
  if (!s) throw new Error(c.sample);
  write(`vectors/patches/${c.name}.json`, { model: c.model, sample: `models/${c.model}/samples/${c.sample}`, format: detectFormat(loadModel(c.model).model, s.sheet).id, self: !!c.self, ops: c.ops, expect: c.expect });
}

// ------------------------------------------------------------------------------- diffs
// What AOTM records when a sheet is edited outside the log (SPEC §12.5): diff(before, after).
const r20 = samples('blades').find((x) => x.file === 'roll20-blades.json').sheet;
const r20b = structuredClone(r20);
r20b.attribs.find((a) => a.name === 'stress').current = '4';
r20b.attribs.push({ name: 'repeating_item_-Nnewnewnewnewnewnew_name', current: 'Spirit bottle', max: '' });
const fvtt = samples('dnd-5.2').find((x) => x.file === 'foundry-dnd5e.json').sheet;
const fvttb = structuredClone(fvtt);
fvttb.system.currency.gp = 180;
delete fvttb.system.details.flaw;
fvttb.system.details.bond = 'The order that took him in.';
fvttb.items[2].system.quantity = 3;
const diffCases = {
  'scalars-and-keys': { before: { a: 1, b: { c: 'x', d: [1, 2] }, e: true }, after: { a: 2, b: { c: 'x', d: [1, 3], f: null } } },
  'array-grows': { before: { l: [1, 2] }, after: { l: [1, 2, 3] } },
  'type-changes': { before: { v: '3' }, after: { v: 3 } },
  'escaped-keys': { before: { 'a/b': 1, 'c~d': 2 }, after: { 'a/b': 2 } },
  'roll20-sheet': { before: r20, after: r20b },
  'foundry-sheet': { before: fvtt, after: fvttb },
};
for (const [k, c] of Object.entries(diffCases)) write(`vectors/diff/${k}.json`, { about: 'diff(before, after) must give exactly ops, and applying ops to before must give after.', ...c, ops: diff(c.before, c.after) });

// ------------------------------------------------------------------------------- sealing
const gm = await makeDeviceKeys('mira-k1');
const ana = await makeDeviceKeys('ana-k1');
const bo = await makeDeviceKeys('bo-k1');
const content = { text: 'The ferryman has not been seen for a week, but his boat still crosses.' };
const { sealed, salt } = await sealHandout(gm, 'e-mira-042', content, [{ to: 'master', keys: [gm.public] }, { to: 'seat:s1', keys: [ana.public] }]);
write('vectors/seal/handout.json', {
  about: 'A handout sealed by mira-k1 in entry e-mira-042 for the master and seat s1. ana-k1 (seat s1) must open it to `content`; bo-k1 must not; the reveal (salt, content) must match the commitment. Private keys are here only because these are test vectors.',
  entry: 'e-mira-042',
  sender: gm.public,
  sealed,
  recipient: { jwk: ana.jwk },
  outsider: { jwk: bo.jwk },
  expect: { content, reveal: { salt, content } },
});
console.log('vectors written');
