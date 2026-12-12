// Device keys, sealed handouts and entry signatures, with WebCrypto only (browsers and Node 22).
//
// The approach is OpenCongress's sealed letters (src/seal.js: ECDH P-256, HKDF, AES-256-GCM),
// extended for many recipients and for a log that outlives the room (SPEC.md, "Secrets"):
//   - a handout's content is sealed once with a random content key (AES-256-GCM);
//   - the content key is wrapped for each recipient device with the key the sender's device and
//     that device share (ECDH P-256 -> HKDF-SHA-256, info "tabula-handout");
//   - every additional-data string binds a ciphertext to its entry id and recipient, so a sealed
//     body cannot be moved into another entry;
//   - a commitment (SHA-256 of salt and canonical content) lets the sender reveal it later and
//     anyone check that what is revealed is what was sent.
// The relay and the log only ever carry ciphertext. Signing keys (ECDSA P-256) sign the sender
// fields of an entry, for entries made while AOTM is out of reach.
import { b64, unb64, canonical, sha256 } from './canonical.js';

const subtle = () => globalThis.crypto.subtle;
const enc = (s) => new TextEncoder().encode(s);
export const ALG = 'ECDH-P256+HKDF-SHA256+A256GCM';

/** A device's keys: { kid, ecdh: {priv, pub}, ecdsa: {priv, pub}, public: {kid, ecdh, ecdsa}, jwk } */
export async function makeDeviceKeys(kid, device = '') {
  const dh = await subtle().generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const ds = await subtle().generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  return deviceFrom(kid, device, dh.privateKey, ds.privateKey);
}

async function deviceFrom(kid, device, dhPriv, dsPriv) {
  const dhJwk = await subtle().exportKey('jwk', dhPriv);
  const dsJwk = await subtle().exportKey('jwk', dsPriv);
  const pubOf = async (jwk, alg, uses) => subtle().importKey('jwk', { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, ext: true }, alg, true, uses);
  const dhPub = await pubOf(dhJwk, { name: 'ECDH', namedCurve: 'P-256' }, []);
  const dsPub = await pubOf(dsJwk, { name: 'ECDSA', namedCurve: 'P-256' }, ['verify']);
  const pub = { kid, ecdh: b64(await subtle().exportKey('raw', dhPub)), ecdsa: b64(await subtle().exportKey('raw', dsPub)), ...(device ? { device } : {}) };
  return { kid, ecdhPriv: dhPriv, ecdsaPriv: dsPriv, public: pub, jwk: { kid, device, ecdh: dhJwk, ecdsa: dsJwk } };
}

/** Device keys back from their kept private halves (`keys.jwk`). */
export async function deviceFromJwk(j) {
  const dh = await subtle().importKey('jwk', j.ecdh, { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const ds = await subtle().importKey('jwk', j.ecdsa, { name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  return deviceFrom(j.kid, j.device || '', dh, ds);
}

async function pairKey(priv, theirEcdh, info) {
  const theirs = await subtle().importKey('raw', unb64(theirEcdh), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const bits = await subtle().deriveBits({ name: 'ECDH', public: theirs }, priv, 256);
  const hk = await subtle().importKey('raw', bits, 'HKDF', false, ['deriveKey']);
  return subtle().deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: enc(info) }, hk, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

const rnd = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));

/** The commitment to a content: SHA-256 of `<salt base64>|<canonical JSON>`. */
export const commitment = (salt, content) => sha256(`${salt}|${canonical(content)}`);

/**
 * Seals `content` (any JSON object) in entry `entryId` from device `me` for `recipients`:
 * [{ to: 'seat:s1' | 'master' | ..., keys: [publicKey...] }]. Returns { sealed, salt }; keep the
 * salt to reveal it later. The master SHOULD always be among the recipients.
 */
export async function sealHandout(me, entryId, content, recipients) {
  const salt = b64(rnd(16));
  const inner = { salt, content };
  const cek = await subtle().generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
  const iv = rnd(12);
  const ct = await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: enc(`tabula|${entryId}`) }, cek, enc(canonical(inner)));
  const raw = new Uint8Array(await subtle().exportKey('raw', cek));
  const keys = [];
  for (const r of recipients) {
    for (const k of r.keys) {
      const kek = await pairKey(me.ecdhPriv, k.ecdh, 'tabula-handout');
      const wiv = rnd(12);
      const wrap = await subtle().encrypt({ name: 'AES-GCM', iv: wiv, additionalData: enc(`tabula|${entryId}|${r.to}|${k.kid}`) }, kek, raw);
      keys.push({ to: r.to, kid: k.kid, iv: b64(wiv), wrap: b64(wrap) });
    }
  }
  return { sealed: { alg: ALG, from: me.kid, iv: b64(iv), ct: b64(ct), keys, commit: commitment(salt, content) }, salt };
}

/**
 * Opens a sealed body with device `me`, given the sender's public keys. Returns
 * { content, salt } or null when it is not for this device (or was tampered with).
 */
export async function openHandout(me, entryId, sealed, senderPublic) {
  const mine = sealed.keys.filter((k) => k.kid === me.kid);
  for (const k of mine) {
    try {
      const kek = await pairKey(me.ecdhPriv, senderPublic.ecdh, 'tabula-handout');
      const raw = await subtle().decrypt({ name: 'AES-GCM', iv: unb64(k.iv), additionalData: enc(`tabula|${entryId}|${k.to}|${k.kid}`) }, kek, unb64(k.wrap));
      const cek = await subtle().importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
      const pt = await subtle().decrypt({ name: 'AES-GCM', iv: unb64(sealed.iv), additionalData: enc(`tabula|${entryId}`) }, cek, unb64(sealed.ct));
      const inner = JSON.parse(new TextDecoder().decode(pt));
      if (commitment(inner.salt, inner.content) !== sealed.commit) return null;
      return inner;
    } catch { /* not this one */ }
  }
  return null;
}

/** Whether a handout.reveal matches the sealed handout's commitment. */
export const checkReveal = (sealed, reveal) => commitment(reveal.salt, reveal.content) === sealed.commit;

// ---------------------------------------------------------------------------------------------
// Signatures

/** The fields of an entry its sender signs (everything the sender writes, nothing the sequencer adds). */
export function signedPart(entry) {
  const { seq, prev, auth, hash, sig, ...rest } = entry;
  return canonical(rest);
}

/** Signs an entry with device `me`; returns the entry with `sig`. */
export async function signEntry(me, entry) {
  const s = await subtle().sign({ name: 'ECDSA', hash: 'SHA-256' }, me.ecdsaPriv, enc(signedPart(entry)));
  return { ...entry, sig: { alg: 'ES256', kid: me.kid, value: b64(s) } };
}

/** Checks an entry's signature against a public key {kid, ecdsa}. */
export async function verifyEntry(entry, publicKey) {
  if (!entry.sig || entry.sig.kid !== publicKey.kid) return false;
  try {
    const k = await subtle().importKey('raw', unb64(publicKey.ecdsa), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    return await subtle().verify({ name: 'ECDSA', hash: 'SHA-256' }, k, unb64(entry.sig.value), enc(signedPart(entry)));
  } catch { return false; }
}
