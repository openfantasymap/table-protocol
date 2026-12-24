// Writes vectors/tavern/: an evening of a tavern holding (integrations/openizakaya.md) as an
// attach and the orders in the order they take effect, with the fingerprint and the hash of the
// outputs a conforming fold must reach. The mock engine's always; The Crooked Milestone's with
// OPENIZAKAYA (a checkout of github.com/sirmmo/openizakaya):
//   OPENIZAKAYA=/srv/games/openizakaya node tools/tavern-vectors.mjs
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../reference/node.js';
import { attachBody, TavernHolding, orderOf } from '../reference/tavern.js';
import { canonical, sha256 } from '../reference/canonical.js';
import { createMockTavern, MOCK_CONTENT, MOCK_GM } from '../reference/mock/tavern.js';

const dir = join(ROOT, 'vectors/tavern');
mkdirSync(dir, { recursive: true });
const PARTY = [{ id: 's1', name: 'Isra' }, { id: 's2', name: 'Pell' }];
const M = { role: 'master' };
const P = (seat) => ({ role: 'player', user: seat === 's1' ? 'ana' : 'bo', seat });

function write(file, engine, E, effects) {
  const attach = { id: 'mira-001-holding-attach', body: attachBody({ id: 'tavern-vector', name: 'The Inn', module: { id: E.content.M.id, version: E.content.M.version }, seed: 'wendle-1', party: PARTY, lang: 'en', system: 'srd-5.2.1' }) };
  const H = new TavernHolding({ ...E, attach });
  const outs = [];
  for (const x of effects) outs.push(H.apply(x.order, x.from, x.at).outputs);
  const v = {
    about: `An evening of a tavern holding run by the ${engine} engine: the attach and each order in the order it takes effect (a player's at its accept). A fold that runs ${engine === 'mock' ? 'reference/mock/tavern.js' : 'OpenIzakaya’s runner (hosts/gm/runner.js) with modules/milestone'} must reach this fingerprint, and these outputs (the SHA-256 of their canonical JSON, one list per effect).`,
    engine, attach, effects, expect: { fingerprint: H.fingerprint(), outputs: sha256(canonical(outs)), evenings: H.evenings, handouts: outs.flat().filter((o) => o.type === 'handout.send').length, chats: outs.flat().filter((o) => o.type === 'chat.message').length },
  };
  writeFileSync(join(dir, file), `${JSON.stringify(v, null, 1)}\n`);
  console.log(file, v.expect);
}

// The mock: a short evening with a player's listen and ask.
{
  const E = { createTavern: createMockTavern, content: MOCK_CONTENT, gm: MOCK_GM };
  let n = 0;
  const fx = (order, from = M) => ({ order, from, at: `e-${String(++n).padStart(3, '0')}` });
  write('mock-evening.json', 'mock', E, [
    fx({ op: 'open', evening: 1 }), fx({ op: 'seat', pc: 's1', seat: 1 }), fx({ op: 'seat', pc: 's2', area: 'counter' }),
    fx({ op: 'advance', minutes: 20 }), fx({ op: 'listen', conv: 'c-rider' }, P('s1')), fx({ op: 'ask', join: 'bridge' }, P('s1')),
    fx({ op: 'serve', item: 'tea' }, P('s2')), fx({ op: 'settle' }, P('s2')), fx({ op: 'close' }),
  ]);
}

// The Crooked Milestone: its first evening, as the runner's next beat would run it, with two
// of the steps proposed by the players.
if (process.env.OPENIZAKAYA) {
  const { createTavern } = await import(join(process.env.OPENIZAKAYA, 'hosts/gm/runner.js'));
  const { loadTavernDir } = await import(join(process.env.OPENIZAKAYA, 'hosts/gm/node.js'));
  const { content, gm } = await loadTavernDir(join(process.env.OPENIZAKAYA, 'modules/milestone'));
  const E = { createTavern, content, gm };
  const T = createTavern(content, gm, { seed: 'wendle-1', party: PARTY, lang: 'en', system: 'srd-5.2.1' });
  const effects = [];
  let n = 0;
  const push = (cmd, from = M) => { const order = orderOf(cmd); if (from.role === 'player') delete order.pc; effects.push({ order, from, at: `e-${String(++n).padStart(3, '0')}` }); return T.dispatch(cmd); };
  push({ c: 'open', evening: 1 });
  push({ c: 'seat', pc: 's1', seat: 3 }, P('s1'));
  push({ c: 'seat', pc: 's2', area: 'gallery' });
  for (let i = 0; i < 120 && T.E; i++) {
    const s = T.nextBeat();
    if (s.do === 'advance' && T.E.t >= content.clock.close) { push({ c: 'close' }); break; }
    const cmd = s.do === 'choose' ? { c: 'choose', option: 1 } : { c: s.do, ...s.args };
    const player = ['listen', 'join', 'ask'].includes(cmd.c) && cmd.pc;
    const r = push(cmd, player ? P(cmd.pc) : M);
    if (!r.ok) push({ c: 'advance', minutes: 10 });
  }
  write('milestone-evening.json', 'openizakaya', E, effects);
}
