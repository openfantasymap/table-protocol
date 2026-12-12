// Sealed handouts and signatures: only recipients open them; tampering and moving fail; reveals
// are checked against the commitment; signed entries verify, altered ones do not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDeviceKeys, deviceFromJwk, sealHandout, openHandout, checkReveal, signEntry, verifyEntry } from '../reference/seal.js';
import { makeEntry } from '../reference/envelope.js';

test('only the recipients (each of their devices) open a sealed handout', async () => {
  const gm = await makeDeviceKeys('gm-k1');
  const ana = await makeDeviceKeys('ana-k1');
  const anaTablet = await makeDeviceKeys('ana-k2');
  const bo = await makeDeviceKeys('bo-k1');
  const content = { text: 'The key is under the third stair.', media: [] };
  const { sealed, salt } = await sealHandout(gm, 'e-1', content, [
    { to: 'master', keys: [gm.public] },
    { to: 'seat:s1', keys: [ana.public, anaTablet.public] },
  ]);
  assert.equal(sealed.keys.length, 3);
  assert.ok(!JSON.stringify(sealed).includes('third stair'));
  assert.deepEqual((await openHandout(ana, 'e-1', sealed, gm.public)).content, content);
  assert.deepEqual((await openHandout(anaTablet, 'e-1', sealed, gm.public)).content, content);
  assert.deepEqual((await openHandout(gm, 'e-1', sealed, gm.public)).content, content);
  assert.equal(await openHandout(bo, 'e-1', sealed, gm.public), null, 'not a recipient');
  assert.equal(await openHandout(ana, 'e-2', sealed, gm.public), null, 'moved into another entry');
  const flipped = { ...sealed, ct: sealed.ct.slice(0, -4) + (sealed.ct.slice(-4) === 'AAAA' ? 'BBBB' : 'AAAA') };
  assert.equal(await openHandout(ana, 'e-1', flipped, gm.public), null, 'tampered');
  const stolenWrap = { ...sealed, keys: sealed.keys.map((k) => (k.to === 'seat:s1' ? { ...k, to: 'seat:s2' } : k)) };
  assert.equal(await openHandout(ana, 'e-1', stolenWrap, gm.public), null, 'a wrap moved to another recipient');
  // Reveal: what is revealed must be what was sealed.
  assert.ok(checkReveal(sealed, { salt, content }));
  assert.ok(!checkReveal(sealed, { salt, content: { text: 'Something else.' } }));
  // Keys survive a reload from their kept private halves.
  const again = await deviceFromJwk(ana.jwk);
  assert.equal(again.public.ecdh, ana.public.ecdh);
  assert.deepEqual((await openHandout(again, 'e-1', sealed, gm.public)).content, content);
});

test('signed entries verify; any change to the sender fields breaks them', async () => {
  const gm = await makeDeviceKeys('gm-k1');
  const other = await makeDeviceKeys('x-k1');
  const e = makeEntry({ party: 'p1', type: 'time.advance', body: { by: [{ unit: 'day', n: 1 }] }, from: { role: 'master', user: 'mira', device: 'gm-k1' }, to: ['*'] });
  const s = await signEntry(gm, e);
  assert.ok(await verifyEntry(s, gm.public));
  assert.ok(!(await verifyEntry(s, { ...other.public, kid: 'gm-k1' })));
  assert.ok(!(await verifyEntry({ ...s, body: { by: [{ unit: 'day', n: 2 }] } }, gm.public)));
  // The sequencer's fields are not signed: adding them keeps it valid.
  assert.ok(await verifyEntry({ ...s, seq: 4, prev: null, auth: { by: 'aotm', user: 'mira', role: 'master' }, hash: 'f'.repeat(64) }, gm.public));
});
