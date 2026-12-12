// Log entries: building them, the sequencer's fields, hashes and the hash chain.
// SPEC.md, "Envelope" and "The party log".
import { canonical, sha256 } from './canonical.js';

export const PROTOCOL = 'tabula/0.1';

let counter = 0;
/** A new entry id: time, a counter and randomness (sortable enough, unique in practice). */
export function newId(prefix = 'e') {
  const r = globalThis.crypto.getRandomValues(new Uint8Array(6));
  counter = (counter + 1) % 1296;
  return `${prefix}-${Date.now().toString(36)}${counter.toString(36).padStart(2, '0')}${Array.from(r, (x) => (x % 36).toString(36)).join('')}`;
}

/**
 * A new entry as its sender writes it. `from`: { role, user, seat?, app?, device?, holding? }.
 * `game`: the in-game time the sender believes it is (the context's calendar.now).
 */
export function makeEntry({ party, type, body, from, mode = 'commit', to = ['table'], causes = [], game = null, id = null, real = null }) {
  const e = { v: PROTOCOL, id: id || newId(), party, type, mode, from, to, at: { real: real || new Date().toISOString() }, body };
  if (game) e.at.game = game;
  if (causes.length) e.causes = causes;
  return e;
}

/** The hash of an entry: SHA-256 of its canonical JSON without `hash`. */
export function entryHash(entry) {
  const { hash, ...rest } = entry;
  return sha256(canonical(rest));
}

/** The sequencer's part: seq, prev (the previous entry's hash), auth, then hash. */
export function sequence(entry, { seq, prev, auth }) {
  const e = { ...entry, seq, prev: prev ?? null, auth };
  e.hash = entryHash(e);
  return e;
}

/** A stub for an entry a reader may not see: enough to check the chain, nothing else. */
export const redact = (e) => ({ redacted: true, seq: e.seq, id: e.id, prev: e.prev, hash: e.hash });

/**
 * Checks a run of sequenced entries (full or redacted): seq follows on, each prev is the hash
 * before it, each full entry's hash is right. `head`: the hash before the first (null at the
 * start of a log). Returns { ok, at, why }.
 */
export function verifyChain(entries, head = null, firstSeq = null) {
  let prev = head;
  let seq = firstSeq ?? (entries[0]?.seq ?? 1);
  for (const e of entries) {
    if (e.seq !== seq) return { ok: false, at: e.seq, why: `expected seq ${seq}` };
    if ((e.prev ?? null) !== prev) return { ok: false, at: e.seq, why: 'prev is not the hash before' };
    if (!e.redacted && entryHash(e) !== e.hash) return { ok: false, at: e.seq, why: 'hash does not match' };
    prev = e.hash;
    seq += 1;
  }
  return { ok: true, head: prev };
}
