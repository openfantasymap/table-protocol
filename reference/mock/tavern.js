// A tiny tavern engine with the GM runner's shape (OpenIzakaya's hosts/gm/runner.js): for the
// tests of reference/tavern.js where OpenIzakaya is not checked out. Pure and deterministic: the
// same seed and commands give the same words. Its "GM layer" is `gm` ({secret, truth, line,
// answer}): those strings go only to the GM lines, never to the table or a player, as with the
// real runner, so the tests can look for them in the log.
const clone = (o) => JSON.parse(JSON.stringify(o));
const hash = (s) => { let h = 2166136261; for (const c of String(s)) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0; return h; };

export const MOCK_CONTENT = { M: { id: 'mock-inn', version: '1', title: { en: 'The Mock Inn' }, languages: ['en'] } };
export const MOCK_GM = {
  secret: 'The keeper hides a letter under the third stair.',
  truth: 'half: the rider is the keeper’s own daughter',
  line: 'Rider: the bridge did not fall by itself.',
  answer: 'Keeper: ask the miller about the ninth pier.',
};
const AREAS = [{ id: 'hearth', name: 'the hearth', about: 'warm', seats: [1, 2] }, { id: 'counter', name: 'the counter', about: 'loud', seats: [3, 4] }, { id: 'yard', name: 'the yard', about: 'cold', seats: [5] }];
const MENU = [{ id: 'ale', name: 'Ale', price: 4, options: ['cask', 'warmed'] }, { id: 'tea', name: 'Hearth tea', price: 2, options: [] }];

export function createMockTavern(content, gm, opts = {}) {
  const party = (opts.party || [{ id: 'pc1', name: 'Player 1' }]).map((p) => ({ id: p.id, name: p.name || p.id }));
  const log = { format: 'openizakaya-gm/1', module: content.M.id, version: content.M.version, seed: opts.seed ?? 7, party, lang: opts.lang || 'en', system: opts.system || null, rules: {}, commands: [] };
  const book = Object.fromEntries(party.map((p) => [p.id, { notes: [], joins: [], used: [], attention: 3 }]));
  const T = {
    log, party, E: null, evenings: [], hooks: {}, tabs: Object.fromEntries(party.map((p) => [p.id, []])),
    L: { game: { night: 0, heard: [], flags: {}, book } },
    dispatch(cmd) { const r = apply(T, gm, cmd); log.commands.push(clone(cmd)); return r; },
    room: () => (T.E ? { open: true, evening: T.E.n, clock: clock(T.E.t), seats: [1, 2, 3, 4, 5].map((s) => ({ seat: s, area: AREAS.find((a) => a.seats.includes(s)).id, pc: party.find((p) => T.E.pcs[p.id].seat === s)?.id || null, who: null })), standing: [], party: party.map((p) => ({ id: p.id, name: p.name, seat: T.E.pcs[p.id].seat, attention: book[p.id].attention })) } : { open: false, evenings: T.evenings.map((x) => x.n), next: T.evenings.length + 1 }),
    overhear: (pc) => (T.E && T.E.t >= 20 && T.E.talk && hears(T.E.pcs[pc]?.seat) ? [{ conv: 'c-rider', between: ['a rider', 'the keeper'], teaser: '…the ninth pier…', heard: T.L.game.heard.includes(`${pc}:c-rider`), until: clock(60) }] : []),
    notebook: (pc) => ({ pc, name: party.find((p) => p.id === pc)?.name || pc, notes: book[pc].notes.map((id) => ({ id, subject: 'the bridge', text: 'The rider says the bridge did not fall by itself.' })), canJoin: [], joined: book[pc].joins.map((j) => ({ join: j, text: 'Ask the keeper about the bridge.', done: book[pc].used.includes(j) })), attention: T.E ? book[pc].attention : null }),
    bill: (pc) => { const lines = (T.tabs[pc] || []).filter((x) => !x.paid).map((x) => ({ item: x.item, name: MENU.find((m) => m.id === x.item).name, option: x.option, to: null, price: x.price, coins: `${x.price} cp` })); const total = lines.reduce((s, x) => s + x.price, 0); return { pc, name: pc, lines, total, coins: `${total} cp` }; },
    board: () => ({ title: 'The Mock Inn', lang: 'en', menu: MENU.map((m) => ({ id: m.id, kind: 'drink', name: m.name, sub: null, price: m.price, coins: `${m.price} cp`, alcohol: m.id === 'ale', options: m.options.map((o) => ({ id: o, name: o })) })), areas: clone(AREAS), party: party.map((p) => ({ id: p.id, name: p.name })) }),
    asks: (pc) => (T.E && book[pc]?.joins.includes('bridge') && !book[pc].used.includes('bridge') ? [{ join: 'bridge', who: 'the keeper', text: 'Ask the keeper about the bridge.' }] : []),
    gmView: () => ({ gmOnly: true, undercurrent: gm.secret }),
    nextBeat: () => ({ do: 'advance', args: { minutes: 10 }, why: gm.secret }),
    save: () => clone(log),
  };
  return T;
}

const clock = (t) => `${String(17 + Math.floor((30 + t) / 60)).padStart(2, '0')}:${String((30 + t) % 60).padStart(2, '0')}`;
const hears = (seat) => seat === 1 || seat === 2;
const ok = (x = {}) => ({ ok: true, table: [], private: {}, gm: [], data: {}, ...x });
const no = (why) => ({ ok: false, why, table: [], private: {}, gm: [], data: {} });
const name = (T, pc) => T.party.find((p) => p.id === pc)?.name || pc;

function apply(T, gm, c) {
  const has = (pc) => T.party.some((p) => p.id === pc);
  const B = T.L.game.book;
  switch (c.c) {
    case 'open': {
      if (T.E) return no('eveningOpen');
      const n = c.evening ?? T.evenings.length + 1;
      T.E = { n, t: 0, talk: false, pcs: Object.fromEntries(T.party.map((p) => [p.id, { seat: null }])) };
      T.L.game.night = n;
      for (const p of T.party) B[p.id].attention = 3;
      return ok({ table: [`The Mock Inn, evening ${n}. ${hash(`${T.log.seed}|${n}`) % 2 ? 'Rain' : 'Clear'}.`], gm: [`Tonight: ${gm.secret}`] });
    }
    case 'seat': {
      if (!T.E) return no('noEvening');
      if (!has(c.pc)) return no('noSuchCharacter');
      const seat = c.seat ?? AREAS.find((a) => a.id === c.area)?.seats.find((s) => !Object.values(T.E.pcs).some((x) => x.seat === s)) ?? null;
      if (c.area && !seat) return no('areaFull');
      if (seat && Object.entries(T.E.pcs).some(([pc, x]) => pc !== c.pc && x.seat === seat)) return no('seatTaken');
      T.E.pcs[c.pc].seat = seat;
      return ok({ table: [`${name(T, c.pc)} sits: seat ${seat}.`], private: { [c.pc]: [hears(seat) ? 'The hearth: you hear the keeper’s corner.' : 'From here you hear only the room.'] } });
    }
    case 'advance': {
      if (!T.E) return no('noEvening');
      T.E.t += c.minutes || 20;
      const r = ok({ table: [`${clock(T.E.t)}: time passes.`] });
      if (T.E.t >= 20 && !T.E.talk) {
        T.E.talk = true;
        r.table.push(`${clock(T.E.t)}: in comes a rider, soaked to the skin.`);
        for (const p of T.party) if (hears(T.E.pcs[p.id].seat)) r.private[p.id] = ['From the hearth you catch a rider and the keeper: …the ninth pier…'];
        r.gm.push(`Conversation c-rider: ${gm.truth}`);
      }
      return r;
    }
    case 'listen': {
      if (!T.E) return no('noEvening');
      if (!has(c.pc)) return no('noSuchCharacter');
      if (c.conv !== 'c-rider' || !T.E.talk) return no('nothingToHear');
      if (!hears(T.E.pcs[c.pc].seat)) return no('outOfEarshot');
      if (B[c.pc].attention < 1) return no('noAttention');
      B[c.pc].attention -= 1;
      T.L.game.heard.push(`${c.pc}:c-rider`);
      if (!B[c.pc].notes.includes('n-bridge')) B[c.pc].notes.push('n-bridge');
      if (!B[c.pc].joins.includes('bridge')) B[c.pc].joins.push('bridge');
      return ok({ table: [`${name(T, c.pc)} listens.`], private: { [c.pc]: [gm.line.replace('Rider: ', 'Rider: '), `Into ${name(T, c.pc)}’s notebook: The rider says the bridge did not fall by itself.`] }, gm: [`Note n-bridge: ${gm.truth}`, 'Optional check (Mock): DC 12 Wisdom'] });
    }
    case 'ask': {
      if (!T.E) return no('noEvening');
      if (!has(c.pc) || c.join !== 'bridge' || !B[c.pc].joins.includes('bridge') || B[c.pc].used.includes('bridge')) return no('cannotAsk');
      B[c.pc].used.push('bridge');
      return ok({ table: [`${name(T, c.pc)} asks the keeper.`], private: { [c.pc]: [gm.answer] }, gm: [`Answered: ${gm.secret}`] });
    }
    case 'tell': {
      if (!has(c.pc) || !has(c.to) || c.pc === c.to) return no('nobodyToTell');
      if (!B[c.pc].notes.includes(c.note)) return no('unknownNote');
      if (!B[c.to].notes.includes(c.note)) B[c.to].notes.push(c.note);
      return ok({ private: { [c.pc]: [`${name(T, c.pc)} tells ${name(T, c.to)} about the bridge.`] } });
    }
    case 'serve': {
      if (!T.E) return no('noEvening');
      const m = MENU.find((x) => x.id === c.item);
      if (!has(c.pc) || !m) return no('noSuchItem');
      T.tabs[c.pc].push({ n: T.E.n, item: m.id, option: c.option || null, price: c.free ? 0 : m.price, to: null });
      return ok({ table: [`${m.name} for ${name(T, c.pc)} (${m.price} cp).`] });
    }
    case 'settle': {
      if (!has(c.pc)) return no('noSuchCharacter');
      const total = T.tabs[c.pc].filter((x) => !x.paid).reduce((s, x) => s + x.price, 0);
      for (const x of T.tabs[c.pc]) x.paid = true;
      return ok({ table: [`${name(T, c.pc)} pays ${total} cp.`] });
    }
    case 'decide': T.hooks[c.hook] = { choice: c.choice, n: T.E?.n ?? null, note: null }; return ok({ gm: [`Recorded: ${c.hook} ${c.choice}.`] });
    case 'close': {
      if (!T.E) return no('noEvening');
      T.evenings.push({ n: T.E.n, heard: T.L.game.heard.slice() });
      T.E = null;
      return ok({ table: ['The chairs go up on the tables. The evening is over.'], gm: [`Evening over: ${gm.secret}`] });
    }
    case 'move': case 'leave': case 'story': case 'choose': return no('notInTheMock');
    default: throw new Error(`unknown command ${c.c}`);
  }
}
