// A downtime between two sessions, for each system model, against the in-memory AOTM and relay:
// the master lets time pass, players declare activities (one of them from a TTT transcript
// suggestion), the master resolves them, the holding works and reports, an item from the
// holding reaches a character's sheet, and the master sends a sealed handout.
// test/flow.test.mjs runs it and checks every step; tools/examples.mjs writes its logs to
// examples/ for SPEC.md. Users and characters are invented.
import { loadModel, loadValidator, samples } from '../reference/node.js';
import { MockAOTM } from '../reference/mock/aotm.js';
import { MockRelay } from '../reference/mock/relay.js';
import { TableClient } from '../reference/client.js';
import { makeDeviceKeys } from '../reference/seal.js';
import { resolveDeclaration, suggestDowntime } from '../reference/activities.js';
import { clone } from '../reference/canonical.js';
import { stores } from '../reference/holding.js';

export const SCENARIOS = {
  'dnd-5.2': {
    ruleset: 'dnd5e',
    world: 'toril',
    sheets: ['foundry-dnd5e.json', 'roll20-5e-legacy.json'],
    holding: {
      type: 'stronghold', id: 'h-stronghold', name: 'Ashvale Keep', engine: 'tabula-glassbox/1', package: 'tabula-stronghold',
      init: { seed: 'ashvale', stores: { Coin: 400, Herbs: 7 } },
      orders: [{ op: 'build', part: 'herb-garden' }, { op: 'order', slot: 'p1', order: 'brew' }],
      playerOrder: { op: 'build', part: 'smithy' },
    },
    open: { by: [{ unit: 'week', n: 1 }], phase: 'downtime', reason: 'A week in town before the road north.' },
    declares: [
      { seat: 's1', activity: 'brew-healing', params: { count: 2 } },
      { seat: 's2', said: "While they rest I'll craft a crossbow, I'll forge it at the smith's.", params: { item: 'srd:light-crossbow', name: 'Light Crossbow', price: 25 } },
    ],
    transfer: { item: { kind: 'item', id: 'srd:potion-of-healing', name: 'Potion of Healing', qty: 2 }, seat: 's2' },
    event: { event: 'reward', text: 'The temple pays for the escort.', effects: [{ op: 'adjust', target: { seat: 's1' }, field: 'currencies.gp', delta: 30 }] },
    external: { source: 'roll20', set: { hp: '14' } },
    handout: { seat: 's2', title: 'A note under the door', content: { text: 'The smith knows who you really are. Meet me at the well at midnight. - R.' } },
  },
  blades: {
    ruleset: 'bitd',
    sheets: ['foundry-blades.json', 'roll20-blades.json'],
    holding: {
      type: 'lair', id: 'h-lair', name: 'The Lamp Room', engine: 'tabula-glassbox/1', package: 'tabula-hideout',
      init: { seed: 'lamp-room', stores: { Coin: 6, Goods: 4, Supplies: 4 } },
      orders: [{ op: 'build', part: 'fence' }, { op: 'order', slot: 'p1', order: 'move-goods' }],
      playerOrder: { op: 'build', part: 'workshop' },
      after: [{ op: 'order', slot: 'p2', order: 'tinker' }],
    },
    open: { by: [{ unit: 'score', n: 1 }], reason: 'The crew pulled off the score at the counting house.' },
    event: { event: 'heat', tracks: { heat: 4, rep: 2 }, text: 'Loud and chaotic: 4 heat. Payoff: 2 rep.' },
    declares: [
      { seat: 's1', activity: 'indulge-vice', params: { dice: 1 } },
      { seat: 's2', said: 'I want to lie low for a bit and bribe the watch, make it disappear.', params: { dice: 2 } },
    ],
    close: { by: [{ unit: 'downtime', n: 1 }], reason: 'Downtime is over.' },
    transfer: { item: { kind: 'item', id: 'fitd:fine-tools', name: 'Fine tools', qty: 1 }, seat: 's1' },
    external: { source: 'roll20', set: { stress: '3' } },
    handout: { seat: 's1', title: 'From your purveyor', content: { text: 'Old Tobb says the Bluecoats asked about you by name.' } },
  },
  'scum-and-villainy': {
    ruleset: 'snv',
    sheets: ['foundry-scum-and-villainy.json', 'roll20-scum-and-villainy.json'],
    holding: {
      type: 'ship', id: 'h-ship', name: 'The Patient Gull', engine: 'tabula-glassbox/1', package: 'tabula-freighter',
      init: { seed: 'gull', stores: { Coin: 5, Cargo: 6, Parts: 2 } },
      orders: [{ op: 'build', part: 'cargo-hold' }, { op: 'order', slot: 'p1', order: 'run-cargo' }, { op: 'build', part: 'galley' }],
      playerOrder: { op: 'order', slot: 'p2', order: 'stock-kits' },
    },
    open: { by: [{ unit: 'job', n: 1 }], reason: 'The job at the orbital yard is done.' },
    event: { event: 'heat', tracks: { heat: 2 }, text: 'Contained: 2 heat.' },
    declares: [
      { seat: 's1', activity: 'train', params: { track: 'prowess' } },
      { seat: 's2', said: "I'll work on the project, the drive coupling, I'll research it in the hold.", params: { dice: 2, clock: 'drive-coupling', size: 8 } },
    ],
    close: { by: [{ unit: 'downtime', n: 1 }] },
    transfer: { item: { kind: 'item', id: 'space:med-kit', name: 'Med kit', qty: 1 }, seat: 's2' },
    external: { source: 'roll20', set: { stress: '7' } },
    handout: { seat: 's1', title: 'Encrypted burst', content: { text: 'Your old captain is alive, and she is hunting the Gull.' } },
  },
  sta: {
    ruleset: 'sta1e',
    sheets: ['foundry-sta.json', 'roll20-sta.json'],
    holding: {
      type: 'vessel', id: 'h-vessel', name: 'Survey vessel Kestrel', engine: 'tabula-glassbox/1', package: 'tabula-vessel',
      init: { seed: 'kestrel', stores: { Spares: 10, Samples: 3 } },
      orders: [{ op: 'build', part: 'engineering' }, { op: 'order', slot: 'p1', order: 'repair' }, { op: 'build', part: 'medical' }, { op: 'order', slot: 'p2', order: 'prepare' }],
      playerOrder: { op: 'build', part: 'lab' },
      after: [{ op: 'order', slot: 'p3', order: 'analyse' }],
    },
    open: { by: [{ unit: 'mission', n: 1 }, { unit: 'day', n: 4 }], reason: 'Four days at the starbase after the mission.' },
    event: { event: 'threat', tracks: { threat: 2, momentum: -1 }, text: 'Something followed the vessel back.' },
    declares: [
      { seat: 's1', activity: 'personal', outcome: 'milestone', effects: [{ op: 'note', text: 'A normal milestone for the letter home.' }] },
      { seat: 's2', said: "I'd like to research the samples in the lab and run the numbers.", params: { target: 11, clock: 'anomaly', size: 6 } },
    ],
    transfer: { item: { kind: 'item', id: 'vessel:medkit', name: 'Medical kit', qty: 1 }, seat: 's1' },
    external: { source: 'roll20', set: { stress: '8' } },
    handout: { seat: 's2', title: 'Eyes only', content: { text: 'The samples are not natural. Tell no one until we know who made them.' } },
  },
  mothership: {
    ruleset: 'mothership1e',
    sheets: ['aotm-mothership.json', 'roll20-mothership.json'],
    holding: {
      type: 'ship', id: 'h-hauler', name: 'Tug Margarethe', engine: 'tabula-glassbox/1', package: 'tabula-hauler',
      init: { seed: 'margarethe', stores: { Credits: 0, Cargo: 3, Supplies: 6 } },
      orders: [{ op: 'build', part: 'cargo-bay' }, { op: 'order', slot: 'p1', order: 'unload' }, { op: 'build', part: 'workshop' }],
      playerOrder: { op: 'order', slot: 'p2', order: 'fill-tanks' },
    },
    open: { by: [{ unit: 'job', n: 1 }, { unit: 'day', n: 3 }], reason: 'Three days docked at the ring station.' },
    event: { event: 'stress', text: 'The station is too quiet.', effects: [{ op: 'adjust', target: { seat: 's1' }, field: 'tracks.stress', delta: 1 }] },
    declares: [
      { seat: 's1', activity: 'buy', params: { item: 'hauler:flashlight', name: 'Flashlight', price: 30, qty: 1 } },
      { seat: 's2', said: "First thing, shore leave: I need to unwind at the bar.", params: { cost: 100 }, outcome: 'relieved', effects: [{ op: 'adjust', target: { character: '$s2' }, field: 'currencies.credits', delta: -100 }, { op: 'adjust', target: { character: '$s2' }, field: 'tracks.stress', delta: -2 }] },
    ],
    transfer: { item: { kind: 'item', id: 'hauler:oxygen-tank', name: 'Oxygen tank', qty: 2 }, seat: 's2' },
    external: { source: 'roll20', set: { stress: '5' } },
    handout: { seat: 's1', title: 'Message on your personal terminal', content: { text: 'Do not open the third container. Whatever they offer you.' } },
  },
};

/**
 * Runs the downtime of `modelId`. `fixed`: deterministic ids and clock (for examples).
 * Returns everything a test wants to look at.
 */
export async function runDowntime(modelId, { fixed = false } = {}) {
  const sc = SCENARIOS[modelId];
  const validator = loadValidator();
  const loaded = loadModel(modelId);
  const { model, packages } = loaded;
  let tick = Date.parse('2026-12-12T20:00:00Z');
  const now = fixed ? () => new Date((tick += 60000)).toISOString() : () => new Date().toISOString();
  const aotm = new MockAOTM({ validator, models: { [modelId]: loaded }, now });
  const relay = new MockRelay();
  const counters = {};
  const idgen = (who) => (type) => {
    if (!fixed) return null;
    const k = `${who}`;
    counters[k] = (counters[k] || 0) + 1;
    return `${who}-${String(counters[k]).padStart(3, '0')}-${type.replace('.', '-')}`;
  };

  // The people: a master and two players (invented), their characters from the samples.
  const sheetFiles = samples(modelId);
  const sheetOf = (f) => clone(sheetFiles.find((s) => s.file === f).sheet);
  const users = ['ana', 'bo'];
  const cids = sc.sheets.map((f, i) => aotm.addCharacter(users[i], sheetOf(f)));
  const pid = aotm.createParty({ owner: 'mira', name: `${model.name}: a test table`, ruleset: sc.ruleset, model: modelId, world: sc.world || null });
  const seats = cids.map((cid, i) => aotm.join(pid, users[i], cid));
  const initialSheets = Object.fromEntries(cids.map((cid) => {
    const c = aotm.characters.get(cid);
    return [cid, { format: aotm.tableOf(pid).sheets[cid].format, rev: c.rev, data: clone(c.data) }];
  }));

  const mk = async (user, who, label) => new TableClient({ aotm, pid, user, who, model, packages, keys: await makeDeviceKeys(`${label}-k1`, `${label}'s phone`), now, idgen: idgen(label) });
  const master = await mk('mira', { role: 'master' }, 'mira');
  const p1 = await mk('ana', { role: 'player', seat: seats[0] }, 'ana');
  const p2 = await mk('bo', { role: 'player', seat: seats[1] }, 'bo');
  const players = { [seats[0]]: p1, [seats[1]]: p2 };
  for (const c of [master, p1, p2]) await c.refresh();
  await master.loadSheets();

  // The live room (Lilienstern realtime rooms): everyone joins, players claim their seats.
  const rtM = relay.client('mira');
  await rtM.join('', { game: 'tabula', meta: { party: pid } });
  master.attachRoom(rtM);
  await rtM.claim('scribe', { user: 'mira' }); // the device that uploads provisional entries
  for (const [s, c] of Object.entries(players)) {
    const rt = relay.client(c.user);
    await rt.join(rtM.room);
    c.attachRoom(rt);
    c.claim = await rt.claim(`seat:${s}`, { user: c.user });
  }
  for (const c of [master, p1, p2]) await c.publishKeys();

  // Session: start, attach the holding, give it orders (one proposed by a player), end.
  await master.send('session.start', { number: 1, room: { url: 'wss://lilienstern.fantasymaps.org/rt', game: 'tabula', code: rtM.room } }, { to: ['*'] });

  // TTT joins with a context token: speakers become seats.
  const tok = (await master.call('POST', `/parties/${pid}/tokens`, { role: 'app', scope: ['context:read', 'transcript:write'], ttl: 6 * 3600 })).token;
  const ttt = new TableClient({ aotm, pid, token: tok, who: { role: 'app' }, model, packages, app: 'ttt', now, idgen: idgen('ttt') });
  const tctx = (await aotm.request('GET', '/table/context', { token: tok })).body;
  const speakers = [{ label: 'GM', role: 'master' }, ...tctx.seats.map((s) => ({ label: s.name || s.character?.name || s.user, role: 'player', seat: s.seat, character: s.character?.id }))];

  const h = sc.holding;
  const pkg = Object.values(packages).find((p) => p.id === h.package);
  await master.send('holding.attach', { holding: { id: h.id, type: h.type, name: h.name, engine: h.engine, package: { id: pkg.id, version: pkg.version }, owners: ['party'], init: h.init } }, { to: ['table'] });
  for (const o of h.orders) await master.send('holding.order', { holding: h.id, order: o });
  const prop = await p1.send('holding.order', { holding: h.id, order: h.playerOrder }, { mode: 'propose', to: ['master', `seat:${seats[0]}`] });
  await master.refresh();
  const acc = await master.send('accept', { ref: prop.id }, { to: ['table'], causes: [prop.id] });
  for (const o of h.after || []) await master.send('holding.order', { holding: h.id, order: o });
  await master.send('session.end', { number: 1, summary: 'Session over; downtime begins.' }, { to: ['*'] });

  // Downtime opens: the master lets time pass. The holding ticks by its own unit.
  const steps = { acc };
  const holdingReport = async (through) => {
    const st = master.st.holdings[h.id];
    if (!st.last || st.last.through !== through.id) return null;
    return master.send('holding.report', { holding: h.id, through: through.id, tick: st.last.tick, fingerprint: st.last.fingerprint, stores: stores(pkg, st.state), delta: st.last.delta }, { to: ['table'] });
  };
  steps.open = await master.send('time.advance', sc.open, { to: ['*'] });
  steps.openReport = await holdingReport(steps.open);
  if (sc.event) {
    steps.event = await master.send('event.raise', resolveSeats(sc.event, seats, cids), { to: ['table'] });
    steps.eventPatches = await master.patchFor((steps.event.body.effects || []).filter((x) => x.target?.character), steps.event);
  }

  // Declarations. Seat 1 declares itself; seat 2 speaks, and TTT's suggestion becomes its declaration.
  steps.declares = [];
  for (const d of sc.declares) {
    const seat = seats[Number(d.seat.slice(1)) - 1];
    const cid = cids[Number(d.seat.slice(1)) - 1];
    const pc = players[seat];
    await pc.refresh();
    let body; let causes = [];
    if (d.said) {
      const sp = speakers.findIndex((x) => x.seat === seat);
      const seg = await ttt.send('transcript.segment', { session: 1, segment: `seg-${seat}-1`, speaker: { label: speakers[sp].label, index: sp, seat, character: cid, role: 'player' }, text: d.said, t0: now(), lang: 'en', confidence: 0.91 }, { to: ['master', `seat:${seat}`] });
      const [sug] = suggestDowntime(model, [seg.body], tctx);
      if (!sug) throw new Error(`no suggestion from "${d.said}"`);
      const s = await ttt.send('transcript.suggest', sug, { to: ['master', `seat:${seat}`], causes: [seg.id] });
      await pc.refresh();
      const open = pc.context.pending.suggestions.find((x) => x.id === s.id);
      if (!open) throw new Error('the player does not see the suggestion');
      body = { ...sug.draft.body, params: d.params || {} };
      causes = [s.id];
      steps.suggestion = s;
      steps.segment = seg;
    } else body = { seat, character: cid, activity: d.activity, params: d.params || {} };
    const decl = await pc.send('downtime.declare', body, { mode: 'propose', to: ['master', `seat:${seat}`], causes });
    await master.refresh();
    const a = await master.send('accept', { ref: decl.id }, { to: ['table'], causes: [decl.id] });
    // The rules resolve (seeded dice, anchored on the accept), or the master does (from the book).
    const r = resolveDeclaration(model, decl, { anchor: a.hash, outcome: d.outcome || null, effects: d.effects ? resolveSeats({ effects: d.effects }, seats, cids).effects : null });
    const res = await master.send('downtime.resolve', r, { to: ['master', `seat:${seat}`], causes: [decl.id] });
    const patches = await master.patchFor(r.effects.filter((x) => x.target?.character), res);
    steps.declares.push({ decl, accept: a, resolve: res, patches });
  }
  if (sc.close) {
    steps.close = await master.send('time.advance', sc.close, { to: ['*'] });
    steps.closeReport = await holdingReport(steps.close);
  }

  // An item from the holding reaches a character's sheet.
  const tSeat = seats[Number(sc.transfer.seat.slice(1)) - 1];
  const tCid = cids[Number(sc.transfer.seat.slice(1)) - 1];
  steps.transfer = await master.send('resource.transfer', { from: { holding: h.id }, to: { character: tCid }, items: [sc.transfer.item], reason: 'Taken from the holding\'s stores.' }, { to: ['table'] });
  steps.transferPatches = await master.patchFor([{ op: sc.transfer.item.kind === 'currency' ? 'adjust' : 'item.add', target: { character: tCid }, ...(sc.transfer.item.kind === 'currency' ? { field: `currencies.${sc.transfer.item.id}`, delta: sc.transfer.item.qty } : { item: sc.transfer.item }) }], steps.transfer);

  // Bo edits his sheet in Roll20 and AOTM re-imports it: the diff is logged (SPEC §12.5).
  if (sc.external) {
    const cur = clone(aotm.characters.get(cids[1]).data);
    for (const [k, v] of Object.entries(sc.external.set)) {
      const a = cur.attribs.find((x) => x.name === k);
      if (a) a.current = v; else cur.attribs.push({ name: k, current: v, max: '' });
    }
    const res = await aotm.request('PUT', `/characters/${cids[1]}`, { user: 'bo', body: { data: cur, source: sc.external.source } });
    if (res.status !== 200) throw new Error(`external edit: ${JSON.stringify(res.body)}`);
    steps.external = aotm.logOf(pid).find((e) => e.seq === res.body.recorded[0]);
    await master.refresh();
  }

  // A sealed handout for one seat.
  const hSeat = seats[Number(sc.handout.seat.slice(1)) - 1];
  steps.handout = (await master.sendSealed(sc.handout.title, sc.handout.content, [hSeat])).entry;

  for (const c of [master, p1, p2]) await c.refresh();
  await new Promise((r) => setTimeout(r, 0));
  return { model, packages, aotm, relay, pid, seats, cids, master, players, p1, p2, ttt, steps, initialSheets, sc, tSeat, tCid, hSeat, speakers, validator };
}

/** `{ seat: 's1' }` targets and `$s1` placeholders become the scenario's seats and characters. */
function resolveSeats(body, seats, cids) {
  const b = clone(body);
  const fix = (t) => {
    if (t?.seat) { const i = Number(t.seat.slice(1)) - 1; return { character: cids[i] }; }
    if (t?.character?.startsWith?.('$s')) return { character: cids[Number(t.character.slice(2)) - 1] };
    return t;
  };
  if (b.effects) b.effects = b.effects.map((x) => ({ ...x, ...(x.target ? { target: fix(x.target) } : {}) }));
  return b;
}
