// Who may append what, and who may read which entry. SPEC.md, "Authority" and "Visibility".
// AOTM runs the same checks (integrations/aotm.md maps them onto is_party_master,
// can_read_character and can_edit_character); the reference mock in mock/aotm.js uses these.
import { markProblem } from './adventure.js';

/**
 * The capacity a caller has at a table. `caller`: { user } for an OIDC user, or { token } with
 * the token's grant { role: 'app'|'holding'|'observer', seat?, holding?, scope: [...] }.
 */
export function roleOf(st, caller) {
  if (caller.grant) return { ...caller.grant, user: caller.grant.user || caller.user };
  if (caller.aotm) return { role: 'aotm', user: 'aotm' };
  if (st.master.user && caller.user === st.master.user) return { role: 'master', user: caller.user };
  const seats = st.seats.filter((s) => s.user === caller.user).map((s) => s.seat);
  if (seats.length) return { role: 'player', user: caller.user, seats };
  return { role: 'none', user: caller.user };
}

// mode: what each role may do with each type. 'commit', 'propose', or a function (entry, who,
// st) returning one of them or null.
const ownSeat = (e, who) => !!e.from.seat && (who.seats || []).includes(e.from.seat);
const ownCharacter = (st, who, cid) => st.seats.some((s) => s.character?.id === cid && (who.seats || []).includes(s.seat));

// A player's own proposal of a change to their character, in canonical effects (a master-
// controlled slot they changed on their sheet, an item they want): every effect on their own
// character, nothing on the table (SPEC §7.1).
const SHEET_OPS = ['adjust', 'set', 'item.add', 'item.remove', 'condition.add', 'condition.remove'];
export function ownCharacterEvent(e, who, st) {
  const b = e.body || {};
  const cid = b.target?.character;
  if (!cid || !ownCharacter(st, who, cid)) return false;
  if (b.tracks || b.clocks || b.location || b.roll) return false;
  const fx = b.effects || [];
  return fx.length > 0 && fx.every((x) => SHEET_OPS.includes(x.op) && x.target?.character === cid);
}

const PLAYER = {
  'key.publish': 'commit',
  'time.advance': 'propose',
  'downtime.declare': (e, who) => (ownSeat(e, who) && e.body.seat === e.from.seat ? 'propose' : null),
  'resource.transfer': (e, who, st) => (ownSeat(e, who) && e.body.from.character && ownCharacter(st, who, e.body.from.character) ? 'propose' : null),
  'character.patch': (e, who, st) => (ownCharacter(st, who, e.body.character) ? 'self' : null),
  'handout.send': 'commit',
  'handout.reveal': 'commit',
  'holding.attach': 'propose',
  'holding.order': (e, who, st) => {
    const h = st.holdings[e.body.holding];
    if (!h) return null;
    return h.owners.includes('party') || h.owners.some((o) => (who.seats || []).map((s) => `seat:${s}`).includes(o)) ? 'propose' : null;
  },
  'transcript.segment': (e) => (e.from.app ? 'commit' : null),
  'transcript.suggest': (e) => (e.from.app ? 'commit' : null),
  reject: 'withdraw',
  'event.raise': (e, who, st) => (ownSeat(e, who) && ownCharacterEvent(e, who, st) ? 'propose' : null),
  'roll.result': (e, who) => (ownSeat(e, who) && e.body.seat === e.from.seat ? 'commit' : null),
  'chat.message': 'commit',
  receipt: (e, who) => (ownSeat(e, who) ? 'commit' : null),
  // A player proposes the state of nodes for their own seats only (SPEC §21.2).
  'adventure.mark': (e, who) => (e.body.seats?.length && e.body.seats.every((s) => (who.seats || []).includes(s)) ? 'propose' : null),
};

/**
 * Whether `who` may append `e` (sender fields only; the sequencer adds the rest). Returns
 * { ok: true, self? } or { ok: false, code, why }. `self`: a player's own-sheet patch, which the
 * format's selfService patterns must allow (patch.js checkPatch with { self: true }).
 */
export function mayAppend(st, e, who, { internal = false } = {}) {
  const no = (code, why) => ({ ok: false, code, why });
  if (e.party !== st.party.id) return no('party', 'wrong party');
  // Edits made outside the log are recorded by AOTM itself, never sent by a client (SPEC §12.5).
  if (e.type === 'character.patch' && e.body.origin === 'external') {
    if (!internal) return no('forbidden', 'only AOTM records edits made outside the log');
    return e.from.user === who.user || who.role === 'aotm' ? { ok: true, external: true } : no('identity', 'the editor is the author');
  }
  if (who.role === 'none') return no('forbidden', 'not at this table');
  if (e.from.user && e.from.user !== who.user && who.role !== 'app' && who.role !== 'holding') return no('identity', 'from.user is not the caller');
  if (e.from.role !== who.role) return no('identity', `the caller is ${who.role} here, not ${e.from.role}`);
  if (e.type === 'party.sync') return who.role === 'aotm' ? { ok: true } : no('forbidden', 'only AOTM states the party');
  if (who.role === 'aotm') return no('forbidden', 'AOTM writes only party.sync');
  const mp = markProblem(e);
  if (mp) return no('invalid', mp);

  if (who.role === 'master') {
    if (e.from.seat) return no('identity', 'the master has no seat');
    if (e.type === 'reject' || e.type === 'accept') {
      const p = st.proposals[e.body.ref];
      if (!p) return no('invalid', `no open proposal ${e.body.ref}`);
    }
    return e.mode === 'commit' || e.mode === 'propose' ? { ok: true } : no('invalid', 'mode');
  }

  if (who.role === 'player') {
    if (e.from.seat && !(who.seats || []).includes(e.from.seat)) return no('identity', 'not your seat');
    if (e.type === 'accept') return no('forbidden', 'only the master accepts');
    const rule = PLAYER[e.type];
    const allowed = typeof rule === 'function' ? rule(e, who, st) : rule;
    if (!allowed) return no('forbidden', `a player may not send ${e.type}`);
    if (allowed === 'withdraw') {
      const p = st.proposals[e.body.ref];
      if (!p || p.entry.from.user !== who.user) return no('forbidden', 'you may withdraw only your own proposals');
      if (e.body.code !== 'withdrawn') return no('forbidden', 'a player may only withdraw');
      return { ok: true };
    }
    if (allowed === 'self') return e.mode === 'commit' ? { ok: true, self: true } : { ok: true };
    if (allowed === 'propose' && e.mode !== 'propose') return no('propose', `a player proposes ${e.type}; the master decides`);
    if (e.type === 'handout.send' && e.to.some((t) => t === '*' || t.startsWith('holding:'))) return no('forbidden', 'players send notes to the table, seats or the master');
    return { ok: true };
  }

  if (who.role === 'app') {
    // A context token (TTT): transcript entries, for the seats or the master it speaks for.
    if (!['transcript.segment', 'transcript.suggest'].includes(e.type)) return no('forbidden', 'an app token writes only transcript entries');
    if (!(who.scope || []).includes('transcript:write')) return no('forbidden', 'this token cannot write transcripts');
    if (e.mode !== 'commit') return no('invalid', 'transcript entries are commits');
    return { ok: true };
  }

  if (who.role === 'holding') {
    // A holding service (a headless OpenBastion, say): reports and orders for its own holding.
    if (!['holding.report', 'holding.order'].includes(e.type) || e.body.holding !== who.holding) return no('forbidden', 'a holding writes only its own reports and orders');
    if (e.type === 'holding.order' && e.mode !== 'propose') return no('propose', 'a holding service proposes orders');
    return { ok: true };
  }

  return no('forbidden', 'observers do not write');
}

/** Whether a reader sees an entry in full (otherwise a redacted stub). */
export function mayRead(st, e, who) {
  if (who.role === 'master' || who.role === 'aotm') return true;
  if (e.from.user && e.from.user === who.user) return true;
  const to = e.to || [];
  if (to.includes('*')) return true;
  if (who.role === 'player') {
    if (to.includes('table')) return true;
    return (who.seats || []).some((s) => to.includes(`seat:${s}`));
  }
  if (who.role === 'holding') {
    if (to.includes(`holding:${who.holding}`)) return true;
    return ['time.advance', 'holding.attach', 'holding.order', 'holding.report', 'resource.transfer'].includes(e.type) && JSON.stringify(e.body).includes(`"${who.holding}"`);
  }
  if (who.role === 'app') return to.includes('table') && ['party.sync', 'session.start', 'session.end', 'key.publish'].includes(e.type);
  return false;
}
