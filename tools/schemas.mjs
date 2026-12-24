// Writes schemas/bodies/*.schema.json, the schema of every message body, from the table below.
// The body schemas are generated so that they share one style; edit them here, then run
//   node tools/schemas.mjs
// and commit both. test/schema.test.mjs checks that the files on disk match this table.
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const BASE = 'https://openfantasymap.github.io/table-protocol/schemas/';
const C = '../common.schema.json#/$defs/';
const ref = (d, extra = {}) => ({ $ref: C + d, ...extra });
const obj = (required, properties, extra = {}) => ({ type: 'object', required, properties, additionalProperties: false, ...extra });
const arr = (items, extra = {}) => ({ type: 'array', items, ...extra });
const str = (max = 200, extra = {}) => ({ type: 'string', maxLength: max, ...extra });
const int = (extra = {}) => ({ type: 'integer', ...extra });

export const BODIES = {
  accept: {
    description: 'The master (or the rules, for holdings) accepts a proposal: it takes effect here, at this entry\'s place in the log.',
    ...obj(['ref'], { ref: ref('id'), note: ref('text') }),
  },
  reject: {
    description: 'A proposal is refused (by the master), withdrawn (by its sender) or found invalid (by the sequencer or the master\'s client).',
    ...obj(['ref', 'code'], { ref: ref('id'), code: { enum: ['denied', 'invalid', 'conflict', 'withdrawn', 'expired'] }, why: ref('text') }),
  },
  'key.publish': {
    description: 'A device publishes its public keys, for sealed handouts and signed (offline) entries. Revoked keys are no longer used for new seals.',
    ...obj(['keys'], { keys: arr(ref('publicKey'), { minItems: 1, maxItems: 8 }), revoke: arr(ref('id'), { maxItems: 16 }) }),
  },
  'party.sync': {
    description: 'AOTM states the party as its database has it: system, master, seats and their characters. Only AOTM writes it.',
    ...obj(['party', 'master', 'seats'], {
      party: obj(['name', 'ruleset', 'model'], { name: str(500), ruleset: ref('slug'), model: ref('modelId'), world: str(80) }),
      master: obj(['user'], { user: ref('user'), agent: ref('id'), name: str() }),
      seats: arr(obj(['seat', 'user', 'character'], {
        seat: ref('seat'), user: ref('user'), agent: ref('id'), name: str(),
        character: obj(['id', 'format', 'rev'], { id: ref('id'), format: str(120), rev: int({ minimum: 0 }), name: str(300), hash: ref('hash') }),
      }), { maxItems: 64 }),
    }),
  },
  'time.advance': {
    description: 'In-game time passes, in the system model\'s calendar units. Holdings step by their tick unit; downtime phases open and close.',
    ...obj(['by'], {
      by: arr(obj(['unit', 'n'], { unit: ref('slug'), n: int({ minimum: 1, maximum: 100000 }) }), { minItems: 1, maxItems: 8 }),
      phase: ref('slug'), reason: ref('text'),
    }),
  },
  'downtime.declare': {
    description: 'A character takes a downtime activity from the system model\'s catalogue (or the group\'s own).',
    ...obj(['seat', 'character', 'activity'], {
      seat: ref('seat'), character: ref('id'), activity: ref('slug'), label: str(),
      params: { type: 'object', maxProperties: 16 }, costs: arr(ref('quantity'), { maxItems: 16 }),
      holding: ref('id'), text: ref('text'),
    }),
  },
  'downtime.resolve': {
    description: 'How a declared activity turned out: the dice, the outcome band, the effects.',
    ...obj(['declare', 'outcome', 'effects'], {
      declare: ref('id'), roll: ref('roll'), outcome: ref('slug'), effects: arr(ref('effect'), { maxItems: 32 }), text: ref('text'),
    }),
  },
  'resource.transfer': {
    description: 'Currencies, items or resources move between characters, holdings, the party and the world.',
    ...obj(['from', 'to', 'items'], { from: ref('endpoint'), to: ref('endpoint'), items: arr(ref('quantity'), { minItems: 1, maxItems: 32 }), reason: ref('text') }),
  },
  'character.patch': {
    description: 'A JSON Patch to a character\'s raw sheet, in that sheet\'s own format, checked by the system model\'s adapter; or, with origin external, the diff of an edit made outside the log.',
    ...obj(['character', 'format', 'base', 'ops'], {
      character: ref('id'), format: str(120),
      base: obj(['rev'], { rev: int({ minimum: 0 }), hash: ref('hash') }),
      ops: arr(ref('patchOp'), { minItems: 1, maxItems: 4096 }), reason: ref('text'),
      origin: { enum: ['table', 'external'], description: 'external: an edit made outside the log (a sheet app, a VTT, an import), recorded by AOTM as the diff (SPEC §12.5).' },
      source: str(80, { description: 'Where an external edit was made: foundry, roll20, charsheet, import...' }),
      result: obj(['rev', 'hash'], { rev: int({ minimum: 1 }), hash: ref('hash') }),
    }, { if: { properties: { origin: { const: 'external' } }, required: ['origin'] }, then: { required: ['source', 'result'] } }),
  },
  'event.raise': {
    description: 'The master sends something the system model lets the master send: a change to a table track, a clock, an entanglement, a complication, a check to make; or moves the party (`location`).',
    ...obj(['event'], {
      event: ref('slug'), target: ref('target'),
      tracks: { type: 'object', propertyNames: ref('slug'), additionalProperties: { type: 'number' }, maxProperties: 16 },
      clocks: arr(obj(['clock', 'ticks'], { clock: ref('id'), ticks: int(), size: int({ minimum: 1, maximum: 64 }), label: str() }), { maxItems: 16 }),
      effects: arr(ref('effect'), { maxItems: 32 }), roll: ref('roll'), text: ref('text'),
      location: ref('location'),
    }),
  },
  'handout.send': {
    description: 'A handout: public, or sealed so that only its recipients (and the master) can read it.',
    ...obj(['title'], {
      title: str(),
      public: obj(['text'], { text: { type: 'string', maxLength: 20000 }, media: arr({ type: 'string', format: 'uri' }, { maxItems: 8 }) }),
      sealed: ref('sealed'),
    }, { oneOf: [{ required: ['public'] }, { required: ['sealed'] }] }),
  },
  'handout.reveal': {
    description: 'The sender of a sealed handout makes it public; anyone checks it against the commitment.',
    ...obj(['handout', 'salt', 'content'], { handout: ref('id'), salt: ref('b64'), content: { type: 'object' } }),
  },
  'holding.attach': {
    description: 'A holding joins the table: a bastion, a ship, a lair. Its state is the replay of its orders by its engine.',
    ...obj(['holding'], {
      holding: obj(['id', 'type', 'name', 'engine', 'package', 'owners', 'init'], {
        id: ref('id'), type: ref('slug'), name: str(), engine: { type: 'string', pattern: '^[a-z0-9-]+/[0-9]+$' },
        package: ref('packageRef'), owners: arr({ type: 'string', pattern: '^(party|seat:[a-z0-9][a-z0-9_-]{0,31})$' }, { minItems: 1, maxItems: 16 }),
        location: ref('location'),
        init: obj(['seed'], { seed: str(64), params: { type: 'object' }, stores: { type: 'object', additionalProperties: { type: 'number' } } }),
      }),
    }),
  },
  'holding.order': {
    description: 'An order to a holding, in its engine\'s own command language (OpenBastion: build, order, hire...; tabula-glassbox: build, order, idle).',
    ...obj(['holding', 'order'], { holding: ref('id'), order: { type: 'object', required: ['op'], properties: { op: { type: 'string', pattern: '^[a-z][a-zA-Z0-9-]{0,31}$' } } } }),
  },
  'holding.report': {
    description: 'What a holding did after a time.advance (or an order): its fingerprint, stores and changes. Anyone with the engine can check it by replay.',
    ...obj(['holding', 'through', 'tick', 'fingerprint'], {
      holding: ref('id'), through: ref('id'), tick: int({ minimum: 0 }), fingerprint: { type: 'string', pattern: '^[0-9a-f]{16,64}$' },
      stores: { type: 'object', additionalProperties: { type: 'number' } },
      delta: { type: 'object', additionalProperties: { type: 'number' } },
      notes: arr(str(500), { maxItems: 32 }),
    }),
  },
  'session.start': {
    description: 'A session begins: its number, the live room, the transcription endpoint.',
    ...obj(['number'], {
      number: int({ minimum: 1 }),
      room: obj(['url', 'game', 'code'], { url: { type: 'string', format: 'uri' }, game: str(24), code: str(16) }),
      transcript: obj(['whip'], {
        whip: { type: 'string', format: 'uri', description: "The scribe's WHIP endpoint for the central microphone (no secret in it)." },
        listen: { type: 'string', format: 'uri', description: "The scribe's WebSocket for the players' listening devices (integrations/ttt.md §4); each device brings its own credential." },
      }),
    }),
  },
  'session.end': {
    description: 'A session ends; the table is between sessions (downtime may begin).',
    ...obj(['number'], { number: int({ minimum: 1 }), summary: ref('text'), xp: arr(obj(['seat', 'amount'], { seat: ref('seat'), amount: int() }), { maxItems: 64 }) }),
  },
  'transcript.segment': {
    description: 'A transcribed stretch of speech (from the scribe behind TTT or a Discord voice channel), its speaker mapped to a seat and character. A later entry with the same `segment` replaces an earlier one (a correction).',
    ...obj(['session', 'segment', 'speaker', 'text', 't0'], {
      session: int({ minimum: 1 }), segment: ref('id'),
      speaker: obj(['label', 'index'], {
        label: str(80), index: int({ minimum: 0 }), seat: ref('seat'), character: ref('id'), role: { enum: ['master', 'player', 'other'] },
        attribution: { enum: ['device', 'discord', 'diarization', 'manual', 'hint', 'none'], description: "How the speaker was found: the seats' listening devices, a per-user Discord stream, voice clustering, a person's correction, the transcriber's speaker bar, or not at all (integrations/ttt.md §5)." },
        confidence: { type: 'number', minimum: 0, maximum: 1, description: 'How sure the attribution is (the text has its own `confidence`).' },
      }),
      text: { type: 'string', maxLength: 4000 }, t0: { type: 'string', format: 'date-time' }, t1: { type: 'string', format: 'date-time' },
      lang: str(16), confidence: { type: 'number', minimum: 0, maximum: 1, description: "The speech recogniser's confidence in the text." },
      source: { enum: ['central', 'discord-user', 'discord-room'], description: 'Where the audio came from: the table\'s central microphone, one Discord user, or a Discord user that is a room microphone.' },
      overlap: { type: 'boolean', description: 'Someone else spoke during part of this segment.' },
    }),
  },
  'transcript.suggest': {
    description: 'A message drafted from the transcript, for a seat or the master to confirm (by sending it, with this entry in `causes`) or to ignore.',
    ...obj(['session', 'segments', 'for', 'draft'], {
      session: int({ minimum: 1 }), segments: arr(ref('id'), { minItems: 1, maxItems: 32 }),
      for: { type: 'string', pattern: '^(master|seat:[a-z0-9][a-z0-9_-]{0,31})$' },
      draft: obj(['type', 'body'], { type: ref('messageType'), mode: { enum: ['commit', 'propose'] }, body: { type: 'object' } }),
      confidence: { type: 'number', minimum: 0, maximum: 1 }, why: ref('text'),
    }),
  },
  'roll.request': {
    description: 'The master asks for a roll: a check on a slot of the sheet (a skill, a save, an attribute), from some seats or from everyone at the table, against a difficulty or DC.',
    ...obj(['check'], {
      check: ref('check'),
      seats: arr(ref('seat'), { minItems: 1, maxItems: 64, uniqueItems: true, description: 'Who rolls; absent: every seat at the table.' }),
      dc: int({ minimum: -100, maximum: 1000 }), difficulty: int({ minimum: 0, maximum: 100 }),
      dice: { type: 'string', pattern: '^[0-9]{0,2}d[0-9]{1,3}([+-][0-9]{1,3})?$' },
      text: ref('text'),
    }),
  },
  'roll.result': {
    description: 'A roll as it came out: the answer to a roll.request (named in `request` and `causes`), or a roll a player made of their own accord.',
    ...obj(['seat', 'check', 'roll'], {
      request: ref('id'), seat: ref('seat'), character: ref('id'), check: ref('check'), roll: ref('roll'),
      total: int(), dc: int({ minimum: -100, maximum: 1000 }), outcome: str(80), text: ref('text'),
    }),
  },
  'chat.message': {
    description: 'A line of table talk: to the table, to the master, or to some seats. `re` names the entry it answers.',
    ...obj(['text'], { text: { type: 'string', minLength: 1, maxLength: 2000 }, re: ref('id') }),
  },
  receipt: {
    description: 'What a seat did with entries addressed to it: seen them, applied them to its sheet, refused them (the sheet or the rules cannot take them), or disputes them ("that is wrong").',
    ...obj(['refs', 'state'], {
      refs: arr(ref('id'), { minItems: 1, maxItems: 64, uniqueItems: true }),
      state: { enum: ['seen', 'applied', 'refused', 'disputed'] },
      character: ref('id'), why: ref('text'),
      sheet: obj(['seq'], { seq: int({ minimum: 0 }), hash: ref('hash') }, { description: 'applied: the stamp the saved sheet now carries (SPEC §12.6).' }),
    }),
  },
  'adventure.attach': {
    description: 'The master names the adventure the party plays (an adventure graph, openfantasymap/adventure-graph): references to it are folded against it. A commercial source is named by its productId only, never by its text (SPEC §21).',
    ...obj(['adventure'], {
      adventure: obj(['id'], {
        id: ref('adventureId'),
        version: { type: 'string', pattern: '^[A-Za-z0-9.+-]{1,32}$', description: 'adventure.version, the adventure\'s own version.' },
        format: { type: 'string', pattern: '^[a-z0-9-]+/[0-9]+$', description: 'The file\'s format: ofm-adventure/1.' },
        uri: { type: 'string', format: 'uri', maxLength: 2000, description: 'Where the graph is read: a public file, or the API that serves it to entitled callers (never the text itself).' },
        hash: { ...ref('hash'), description: 'SHA-256 of the file as published, for a reader to check its copy.' },
        sources: arr(obj(['productId'], {
          id: { type: 'string', pattern: '^[a-z0-9][a-z0-9._-]{0,63}$', description: 'The source\'s id in adventure.sources.' },
          productId: { type: 'string', pattern: '^[a-z0-9-]{1,32}:[A-Za-z0-9._:-]{1,128}$', description: 'The marketplace\'s product id, namespaced by platform (drivethrurpg:999001).' },
        }), { minItems: 1, maxItems: 16, description: 'The commercial products the graph derives from, by productId: what a reader must hold to be served it. No titles, no text.' }),
      }),
    }),
  },
  'adventure.mark': {
    description: 'The state of adventure nodes for the entry\'s readers (or for `seats`): seen, revealed or resolved; `current` opens or closes the scene or act being played. Sent by the master; a player proposes for their own seats (SPEC §21).',
    ...obj(['refs', 'state'], {
      refs: ref('advRefs'),
      state: { enum: ['seen', 'revealed', 'resolved'] },
      seats: arr(ref('seat'), { minItems: 1, maxItems: 64, uniqueItems: true, description: 'Only these seats learn the state; each must read the entry. Absent: whoever the entry is addressed to.' }),
      current: { type: 'boolean', description: 'true: these nodes are being played now; false: no longer.' },
      why: ref('text'),
    }),
  },
};

export function bodySchemas() {
  const out = {};
  for (const [type, s] of Object.entries(BODIES)) {
    out[type] = { $schema: 'https://json-schema.org/draft/2020-12/schema', $id: `${BASE}bodies/${type}.schema.json`, title: `Tabula: the body of ${type}`, ...s };
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = new URL('../schemas/bodies/', import.meta.url);
  mkdirSync(dir, { recursive: true });
  for (const [type, s] of Object.entries(bodySchemas())) writeFileSync(new URL(`${type}.schema.json`, dir), `${JSON.stringify(s, null, 2)}\n`);
  console.log(`wrote ${Object.keys(BODIES).length} body schemas`);
}
