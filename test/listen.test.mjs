// The device envelope (reference/listen.js): its pure parts on synthetic audio, the clock sync,
// and the client against a fake scribe (a fake WebSocket and a fake clock).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Envelope, ClockSync, ListenClient, HZ, fft } from '../reference/listen.js';

const RATE = 48000;

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

function noise(seconds, amp = 0.002, seed = 1) {
  const r = rng(seed);
  const x = new Float32Array(Math.round(seconds * RATE));
  // Roughly Gaussian (sum of uniforms).
  for (let i = 0; i < x.length; i++) x[i] = amp * (r() + r() + r() + r() - 2) * 1.7;
  return x;
}

/** Voice-like: harmonics of a wobbling pitch, syllables at 4 Hz, over the noise. */
function voice(seconds, { f0 = 140, amp = 0.15, seed = 2 } = {}) {
  const x = noise(seconds, 0.002, seed);
  let ph = 0;
  for (let i = 0; i < x.length; i++) {
    const t = i / RATE;
    ph += (2 * Math.PI * f0 * (1 + 0.05 * Math.sin(2 * Math.PI * 0.7 * t))) / RATE;
    let s = 0;
    for (let k = 1; k < 12; k++) s += Math.sin(k * ph) / k;
    x[i] += amp * s * (0.55 + 0.45 * Math.sin(2 * Math.PI * 4 * t + seed));
  }
  return x;
}

const cat = (...xs) => {
  const out = new Float32Array(xs.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of xs) { out.set(x, o); o += x.length; }
  return out;
};

test('fft: a sine lands in its bin', () => {
  const n = 256, re = new Float64Array(n), im = new Float64Array(n);
  for (let i = 0; i < n; i++) re[i] = Math.sin((2 * Math.PI * 10 * i) / n);
  fft(re, im);
  const mag = Array.from(re, (r, i) => Math.hypot(r, im[i]));
  assert.equal(mag.indexOf(Math.max(...mag.slice(0, n / 2))), 10);
});

test('envelope: ten frames a second; silence and noise are not voice, voice is', () => {
  const e = new Envelope({ rate: RATE });
  const audio = cat(noise(3), voice(2), noise(2));
  const f = e.push(audio);
  assert.equal(f.length, 7 * HZ);
  for (const fr of f) assert.equal(fr.length, 3);
  const mean = (a, b, k) => f.slice(a, b).reduce((s, x) => s + x[k], 0) / (b - a);
  assert.ok(mean(10, 30, 0) < 0.1, `noise vad ${mean(10, 30, 0)}`);
  assert.ok(mean(32, 49, 0) > 0.7, `voice vad ${mean(32, 49, 0)}`);
  assert.ok(mean(55, 70, 0) < 0.15, `noise after vad ${mean(55, 70, 0)}`);
  // db is the frame's RMS level.
  const fr = new Envelope({ rate: RATE }).push(new Float32Array(RATE / HZ).fill(0.1))[0];
  assert.equal(fr[1], -20);
  // Voice is louder than the noise by a lot; flux is in 0..1.
  assert.ok(mean(32, 49, 1) - mean(10, 30, 1) > 25);
  assert.ok(f.every((x) => x[2] >= 0 && x[2] <= 1));
});

test('envelope: frames do not depend on how the samples are chunked', () => {
  const audio = cat(noise(1), voice(1.3));
  const whole = new Envelope({ rate: RATE }).push(audio);
  const e = new Envelope({ rate: RATE });
  const parts = [];
  const r = rng(9);
  for (let i = 0; i < audio.length; ) {
    const n = 1 + Math.floor(r() * 3000);
    parts.push(...e.push(audio.subarray(i, i + n)));
    i += n;
  }
  assert.deepEqual(parts, whole);
});

test('envelope: a steady hum is learnt as the floor', () => {
  const e = new Envelope({ rate: RATE });
  const hum = new Float32Array(10 * RATE);
  for (let i = 0; i < hum.length; i++) hum[i] = 0.05 * Math.sin((2 * Math.PI * 220 * i) / RATE);
  const f = e.push(hum);
  assert.ok(f.slice(-20).every((x) => x[0] < 0.1), JSON.stringify(f.slice(-3)));
});

test('clock sync: the least-delayed exchange wins', () => {
  const c = new ClockSync();
  const truth = 5000; // the scribe's clock is 5 s ahead of the device's
  for (const [out, back] of [[90, 30], [8, 7], [200, 20]]) {
    const c0 = 1000, s1 = c0 + truth + out, s2 = s1 + 2, c3 = s2 - truth + back;
    c.add({ c0, s1, s2 }, c3);
  }
  assert.ok(Math.abs(c.offset - truth) <= 1, String(c.offset));
  assert.equal(c.delay, 15);
  assert.equal(new ClockSync().offset, null);
});

/** A scribe that answers a ListenClient, in one process: fake time, fake WebSocket. */
function fakeScribe({ skew = 3000, refuse = false } = {}) {
  const sent = [];
  let device = 1_000_000;
  const scribeNow = () => device + skew;
  class FakeWS {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      FakeWS.last = this;
      queueMicrotask(() => { this.readyState = 1; this.onopen?.(); });
    }
    send(text) {
      const m = JSON.parse(text);
      sent.push(m);
      const reply = (r) => queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(r) }));
      if (m.t === 'hello') {
        if (refuse) { reply({ t: 'error', why: 'no' }); queueMicrotask(() => { this.readyState = 3; this.onclose?.({ code: 4401 }); }); return; }
        reply({ t: 'welcome', seat: m.ticket ? 's2' : 'master', label: 'Pell Orrin', hz: 10 });
      }
      if (m.t === 'ping') { const s1 = scribeNow() + 20; reply({ t: 'pong', id: m.id, c0: m.c0, s1, s2: s1 + 1 }); device += 40; }
    }
    close() { this.readyState = 3; }
  }
  return { FakeWS, sent, now: () => device, advance: (ms) => (device += ms), skew };
}

test('client: hello with the ticket, clock sync, envelopes in the scribe\'s time, never audio', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const s = fakeScribe({ skew: 3000 });
  const l = new ListenClient({ url: 'wss://scribe.test/s/x/listen', ticket: 'l.x.s2.1.mac', WebSocket: s.FakeWS, now: s.now });
  const states = [];
  l.onStatus((st) => states.push(st.state));
  await l.start({ audio: true });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(s.sent[0], { t: 'hello', v: 1, ticket: 'l.x.s2.1.mac' });
  assert.equal(l.state.seat, 's2');
  // Pings: five quick ones.
  for (let i = 0; i < 5; i++) { t.mock.timers.tick(150); await new Promise((r) => setImmediate(r)); }
  assert.ok(s.sent.filter((m) => m.t === 'ping').length >= 5);
  assert.ok(Math.abs(l.clock.offset - s.skew) <= 21, String(l.clock.offset));
  // Two seconds of audio measured on the device, starting at device time T.
  const T = s.now();
  const audio = cat(noise(1), voice(1));
  for (let i = 0; i < audio.length; i += 4800) l.samples({ at: T + (i / RATE) * 1000, rate: RATE, samples: audio.subarray(i, i + 4800) });
  t.mock.timers.tick(500);
  const env = s.sent.filter((m) => m.t === 'env');
  assert.equal(env.length, 1);
  assert.equal(env[0].hz, 10);
  assert.equal(env[0].f.length, 20);
  assert.ok(Math.abs(env[0].t0 - (T + l.clock.offset)) < 1, `${env[0].t0} vs ${T + l.clock.offset}`);
  // Only these message types, and nothing that could carry audio.
  for (const m of s.sent) assert.ok(['hello', 'ping', 'env'].includes(m.t));
  assert.ok(JSON.stringify(env).length < 1200);
  l.stop();
  assert.equal(l.state.state, 'idle');
});

test('client: frames wait for the clock; a gap re-anchors; a refusal stops retrying', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const s = fakeScribe();
  const l = new ListenClient({ url: 'wss://x/listen', token: 'oidc', seat: 's1', WebSocket: s.FakeWS, now: s.now });
  l.samples({ at: 0, rate: RATE, samples: noise(0.5) });
  assert.equal(l.pending.length, 5);
  l.flush();
  assert.equal(l.pending.length, 5, 'no clock yet: kept');
  // A 3 s gap: the next frames start at the new chunk's time.
  l.samples({ at: 3500, rate: RATE, samples: noise(0.2, 0.002, 4) });
  assert.equal(l.pending.at(-1)[0], 3600);
  assert.equal(l.pending.at(-2)[0], 3500);

  const r = fakeScribe({ refuse: true });
  const l2 = new ListenClient({ url: 'wss://x/listen', ticket: 'bad', WebSocket: r.FakeWS, now: r.now });
  await l2.start({ audio: true });
  await new Promise((res) => setImmediate(res));
  await new Promise((res) => setImmediate(res));
  assert.equal(l2.state.state, 'refused');
  t.mock.timers.tick(60000);
  assert.equal(r.sent.filter((m) => m.t === 'hello').length, 1);
});
