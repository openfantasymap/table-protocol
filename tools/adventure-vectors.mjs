// Writes vectors/adventure/ and the adventure envelope vectors (vectors/envelopes/*/adventure.*)
// from adventure-graph's example evening of The Crooked Milestone
// (openfantasymap/adventure-graph: adventures/crooked-milestone/examples/), SPEC §21:
//   ADVENTURE_GRAPH=/srv/ofm/adventure-graph node tools/adventure-vectors.mjs
// (default: ../adventure-graph next to this repository). The source log leaves hashes and
// signatures out and elides its sealed handouts; here every entry is a full Tabula entry
// (sequenced, hash-chained, its sealed notes really sealed), so a conforming reader can check
// the chain, open the notes with the master's or the seat's keys, and fold. Device keys and
// seals are random: running it again gives different, equally valid files. The expected fold is
// adventure-graph's examples/fold.json, unchanged.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT } from '../reference/node.js';
import { makeEntry, sequence, redact, versionFor } from '../reference/envelope.js';
import { makeDeviceKeys, sealHandout } from '../reference/seal.js';
import { foldAdventure, knownTo } from '../reference/adventure.js';
import { canonical } from '../reference/canonical.js';

const AG = process.env.ADVENTURE_GRAPH || join(ROOT, '..', 'adventure-graph');
const MILESTONE = join(AG, 'adventures/crooked-milestone');
if (!existsSync(MILESTONE)) throw new Error(`no adventure-graph checkout at ${AG} (set ADVENTURE_GRAPH)`);
const read = (p) => JSON.parse(readFileSync(join(MILESTONE, p), 'utf8'));
const write = (p, v, indent = 1) => { mkdirSync(join(ROOT, p, '..'), { recursive: true }); writeFileSync(join(ROOT, p), `${JSON.stringify(v, null, indent)}\n`); };
let commit = process.env.ADVENTURE_GRAPH_COMMIT || null;
try { commit = commit || execFileSync('git', ['-C', AG, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(); } catch { /* no git here */ }

const source = read('examples/tabula-log.json').entries;
const opened = read('examples/opened.json');
delete opened._about;
const expected = read('examples/fold.json');
const adventure = read('adventure.json');

// Users and device keys (invented): the master u-gm, Isra's player u-1 (s1), Pell's u-2 (s2).
const USERS = { master: 'u-gm', s1: 'u-1', s2: 'u-2' };
const keys = { master: await makeDeviceKeys('u-gm-k1', 'laptop'), s1: await makeDeviceKeys('u-1-k1', 'phone'), s2: await makeDeviceKeys('u-2-k1', 'tablet') };

// What the source writes loosely, as the schemas want it: the party.sync's master and
// characters, the ruleset's slug, and `from.user`.
function normal(e) {
  const x = structuredClone(e);
  for (const k of ['seq', 'prev', 'hash', 'auth', 'v']) delete x[k];
  if (x.from.role === 'master') x.from = { role: 'master', user: USERS.master, device: keys.master.kid };
  else if (x.from.role === 'player') x.from = { role: 'player', user: USERS[x.from.seat], seat: x.from.seat, device: keys[x.from.seat].kid };
  if (x.type === 'party.sync') {
    x.body.party.ruleset = 'dnd5e';
    x.body.master = { user: x.body.master };
    for (const s of x.body.seats) s.character = { ...s.character, format: 'foundry:dnd5e', rev: 0 };
  }
  return x;
}

const entries = [];
let prev = null;
for (const e of source) {
  let x;
  if (e.redacted) {
    // The source's e14 is a stub: an entry this vector does not show. Here it is a seat's word to
    // the master, sequenced so the chain runs through it, and given as its stub.
    x = makeEntry({ party: 'p-wendle', type: 'chat.message', body: { text: 'Pell lingers by the arches after closing.' }, from: { role: 'player', user: USERS.s2, seat: 's2', device: keys.s2.kid }, to: ['master', 'seat:s2'], id: e.id, real: '2026-12-24T23:05:00Z' });
  } else {
    x = normal(e);
    x = { v: versionFor(x.type, x.refs), ...x };
  }
  if (x.type === 'handout.send' && x.body.sealed) {
    const seat = x.to.find((t) => t.startsWith('seat:')).slice(5);
    const { sealed } = await sealHandout(keys.master, x.id, opened[x.id], [{ to: 'master', keys: [keys.master.public] }, { to: `seat:${seat}`, keys: [keys[seat].public] }]);
    x.body.sealed = sealed;
  }
  const auth = { by: 'lilienstern', user: x.from.user || 'lilienstern', role: x.from.role, ...(x.from.seat ? { seat: x.from.seat } : {}), at: x.at.real };
  const s = sequence(x, { seq: e.seq, prev, auth });
  prev = s.hash;
  entries.push(e.redacted ? redact(s) : s);
}

const fold = foldAdventure(entries, { opened });
if (canonical(fold) !== canonical(expected)) throw new Error(`the reference fold is not adventure-graph's fold.json:\n${JSON.stringify(fold)}`);

// The visibility of every node, as the adventure gives it (default gm), for the leak checks.
const nodes = Object.fromEntries(adventure.nodes.map((n) => [n.id, { visibility: n.visibility || 'gm', ...(n.visible_to ? { visible_to: n.visible_to } : {}) }]));

write('vectors/adventure/crooked-milestone-evening.json', {
  about: 'An invented first evening of The Crooked Milestone (adventure-graph examples/tabula-log.json, two seats), as full Tabula entries: sequenced, hash-chained, the two tavern notes (e7 for s1, e8 for s2) sealed for the master and their seat. e14 is a stub. A conforming reader must: verify the chain; open e7 and e8 with `keys.master` (and each with its own seat\'s keys only) to `opened`; fold the log with `opened` to `expect.fold`, which is adventure-graph\'s examples/fold.json; fold each seat\'s own view (stubs for what it may not read, its own notes opened, `taverns` for the attach it cannot see) and reach `expect.seats[seat]` (what that seat\'s players know: the table\'s states and the seat\'s own); and find no reference to a node a player may not see (`nodes`, from the adventure) in any entry a player reads. Private keys are here only because these are test vectors.',
  source: { repository: 'openfantasymap/adventure-graph', commit, files: ['adventures/crooked-milestone/examples/tabula-log.json', 'adventures/crooked-milestone/examples/opened.json', 'adventures/crooked-milestone/examples/fold.json', 'adventures/crooked-milestone/adventure.json'], licence: 'The Crooked Milestone: CC BY 4.0, Marco Montanari' },
  users: USERS,
  keys: { master: keys.master.jwk, s1: keys.s1.jwk, s2: keys.s2.jwk },
  public: { master: keys.master.public, s1: keys.s1.public, s2: keys.s2.public },
  taverns: { 'tavern-wendle1': 'crooked-milestone' },
  entries,
  opened,
  nodes,
  expect: {
    fold: expected,
    seats: Object.fromEntries(['s1', 's2'].map((s) => [s, knownTo(expected, s)])),
    leaks: [],
  },
});

// Envelopes: valid and invalid uses of the 0.2 additions.
const at = (n) => `2026-12-24T19:${String(n).padStart(2, '0')}:00.000Z`;
const M = { role: 'master', user: 'mira' };
const P = { role: 'player', user: 'ana', seat: 's1' };
const attach = makeEntry({ party: 'p1', type: 'adventure.attach', body: { adventure: { id: 'crooked-milestone', version: '1', format: 'ofm-adventure/1', uri: 'https://github.com/openfantasymap/adventure-graph/blob/main/adventures/crooked-milestone/adventure.json' } }, from: M, id: 'e-adv-1', real: at(1) });
const mark = makeEntry({ party: 'p1', type: 'adventure.mark', body: { refs: ['adv:crooked-milestone/evening-1', 'adv:crooked-milestone/keeper-1'], state: 'seen', current: true }, from: M, id: 'e-adv-2', real: at(2) });
const chat = makeEntry({ party: 'p1', type: 'chat.message', body: { text: 'A letter from the toll-house, Kit.' }, refs: ['adv:crooked-milestone/wenna', 'adv:crooked-milestone/kit'], from: M, id: 'e-adv-3', real: at(3) });
const valid = {
  'adventure.attach': attach,
  'adventure.attach.commercial': makeEntry({ party: 'p1', type: 'adventure.attach', body: { adventure: { id: 'fictive-lantern', version: '2', format: 'ofm-adventure/1', uri: 'https://gm-central.example.org/api/adventures/fictive-lantern', sources: [{ id: 'lantern', productId: 'drivethrurpg:999001' }] } }, from: M, id: 'e-adv-4', real: at(4) }),
  'adventure.mark': mark,
  'adventure.mark.gm': makeEntry({ party: 'p1', type: 'adventure.mark', body: { refs: ['adv:crooked-milestone/secret-chiselled'], state: 'seen', why: 'Not yet said aloud.' }, from: M, to: ['master'], id: 'e-adv-5', real: at(5) }),
  'adventure.mark.proposal': makeEntry({ party: 'p1', type: 'adventure.mark', mode: 'propose', body: { refs: ['adv:crooked-milestone/milestone'], state: 'seen', seats: ['s1'] }, from: P, to: ['master', 'seat:s1'], id: 'e-adv-6', real: at(6) }),
  'adventure.refs.chat': chat,
  'adventure.refs.handout': makeEntry({ party: 'p1', type: 'handout.send', body: { title: 'Credits', public: { text: 'The Crooked Milestone, by Marco Montanari, CC BY 4.0' } }, refs: ['adv:crooked-milestone@1/handout-credits'], from: M, id: 'e-adv-7', real: at(7) }),
};
for (const [k, e] of Object.entries(valid)) write(`vectors/envelopes/valid/${k}.json`, e, 2);
const sealedBody = { title: 'The Crooked Milestone', sealed: { alg: 'ECDH-P256+HKDF-SHA256+A256GCM', from: 'k', iv: 'AA==', ct: 'AA==', keys: [{ to: 'master', kid: 'k', iv: 'AA==', wrap: 'AA==' }], commit: 'a'.repeat(64) } };
const invalid = {
  'adventure.refs-on-0.1': { ...chat, v: 'tabula/0.1' },
  'adventure.mark-on-0.1': { ...mark, v: 'tabula/0.1' },
  'adventure.refs-on-sealed-handout': { ...chat, type: 'handout.send', to: ['master', 'seat:s1'], body: sealedBody },
  'adventure.refs-on-mark-envelope': { ...mark, refs: ['adv:crooked-milestone/kit'] },
  'adventure.refs-on-accept': { ...chat, type: 'accept', body: { ref: 'e-adv-6' } },
  'adventure.refs-bad-form': { ...chat, refs: ['crooked-milestone/kit'] },
  'adventure.refs-upper-case': { ...chat, refs: ['adv:Crooked-Milestone/kit'] },
  'adventure.refs-repeated': { ...chat, refs: ['adv:crooked-milestone/kit', 'adv:crooked-milestone/kit'] },
  'adventure.refs-empty': { ...chat, refs: [] },
  'adventure.mark-bad-state': { ...mark, body: { ...mark.body, state: 'forgotten' } },
  'adventure.mark-no-state': { ...mark, body: { refs: mark.body.refs } },
  'adventure.attach-source-text': { ...attach, body: { adventure: { ...attach.body.adventure, sources: [{ productId: 'drivethrurpg:999001', text: 'Chapter 1: the lantern…' }] } } },
  'adventure.attach-no-id': { ...attach, body: { adventure: { version: '1' } } },
};
for (const [k, e] of Object.entries(invalid)) write(`vectors/envelopes/invalid/${k}.json`, e, 2);
console.log('adventure vectors written', { entries: entries.length, valid: Object.keys(valid).length, invalid: Object.keys(invalid).length, commit });
