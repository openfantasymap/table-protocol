// "Listen for my voice": a seat's device tells the scribe WHEN its player speaks, never WHAT.
// integrations/ttt.md §4–§5. Dependency-free: browsers (Web Audio, WebSocket) and Node 22.
//
// On the device:  microphone → 100 ms frames → [vad, db, flux] → clock-stamped → WebSocket.
// No audio, no spectrum, no words leave the device: ten frames a second of three numbers.
//
//   const l = new ListenClient({ url: 'wss://scribe.example/s/<session>/listen', ticket });  // or { token, seat }
//   l.onStatus((s) => show(s));     // {state, seat, label, heard, receiving, offset, ...}
//   await l.start();                // asks for the microphone; stop() lets it go
//
// The pure parts are exported for tests and for other runtimes:
//   new Envelope({ rate }).push(float32Samples) → frames [[vad, db, flux], ...] (10 a second)
//   new ClockSync().add({c0, s1, s2}, c3) → offset (server ms − device ms), from the
//   least-delayed recent exchange (NTP's way).

export const HZ = 10;
export const VERSION = 1;

const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
const sigmoid = (x) => 1 / (1 + Math.exp(-x));
const round = (x, d) => Math.round(x * 10 ** d) / 10 ** d;

/** An in-place radix-2 FFT of (re, im), length a power of two. */
export function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const a = (-2 * Math.PI) / len;
    const wr = Math.cos(a), wi = Math.sin(a);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const p = i + k, q = p + len / 2;
        const tr = re[q] * cr - im[q] * ci, ti = re[q] * ci + im[q] * cr;
        re[q] = re[p] - tr; im[q] = im[p] - ti;
        re[p] += tr; im[p] += ti;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
}

/**
 * The envelope of one device's microphone: 10 frames a second of
 *   vad  — how likely the frame is voice, 0..1 (level above the device's own noise floor, the
 *          share of energy in the voice band 100–4000 Hz, a zero-crossing check);
 *   db   — RMS level in dBFS (−100..0), what the scribe compares across devices;
 *   flux — spectral flux 0..1 (how much the spectrum changed since the last frame: syllables).
 * Frames do not depend on how the samples are chunked (tests check it).
 */
export class Envelope {
  constructor({ rate = 48000, hz = HZ } = {}) {
    this.rate = rate;
    this.size = Math.round(rate / hz);
    this.buf = new Float32Array(this.size);
    this.fill = 0;
    this.n = 1 << Math.ceil(Math.log2(Math.min(this.size, 4096)));
    this.prev = null;
    this.floor = null; // dB, adaptive
    this.frames = 0;
    const lo = Math.floor((100 * this.n) / rate), hi = Math.ceil((4000 * this.n) / rate);
    this.band = [lo, Math.min(hi, this.n / 2)];
    this.win = new Float32Array(this.n);
    for (let i = 0; i < this.n; i++) this.win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (this.n - 1));
  }

  /** Samples (Float32 −1..1, mono) in; whole frames out. */
  push(samples) {
    const out = [];
    let i = 0;
    while (i < samples.length) {
      const take = Math.min(this.size - this.fill, samples.length - i);
      this.buf.set(samples.subarray ? samples.subarray(i, i + take) : samples.slice(i, i + take), this.fill);
      this.fill += take;
      i += take;
      if (this.fill === this.size) {
        out.push(this.frame(this.buf));
        this.fill = 0;
      }
    }
    return out;
  }

  frame(x) {
    let sum = 0, zc = 0;
    for (let i = 0; i < x.length; i++) {
      sum += x[i] * x[i];
      if (i && (x[i] >= 0) !== (x[i - 1] >= 0)) zc++;
    }
    const db = clamp(10 * Math.log10(sum / x.length + 1e-10), -100, 0);
    const zcr = zc / x.length;
    // The spectrum of the frame's middle (a power of two, Hann-windowed).
    const re = new Float64Array(this.n), im = new Float64Array(this.n);
    const off = Math.max(0, (x.length - this.n) >> 1);
    for (let i = 0; i < this.n && off + i < x.length; i++) re[i] = x[off + i] * this.win[i];
    fft(re, im);
    const half = this.n / 2;
    const mag = new Float64Array(half);
    let total = 1e-12, voice = 0;
    for (let k = 1; k < half; k++) {
      const p = re[k] * re[k] + im[k] * im[k];
      mag[k] = Math.log10(1 + 1e3 * Math.sqrt(p));
      total += p;
      if (k >= this.band[0] && k <= this.band[1]) voice += p;
    }
    let flux = 0, norm = 1e-9;
    if (this.prev) {
      for (let k = 1; k < half; k++) {
        const d = mag[k] - this.prev[k];
        if (d > 0) flux += d;
        norm += mag[k];
      }
    }
    this.prev = mag;
    flux = this.frames ? clamp(flux / norm, 0, 1) : 0;
    // The noise floor follows quiet frames quickly and loud ones slowly.
    if (this.floor === null) this.floor = db;
    else this.floor += (db < this.floor ? 0.3 : 0.004) * (db - this.floor);
    this.frames++;
    const excess = db - this.floor;
    const share = voice / total;
    let vad = sigmoid((excess - 8) / 2.5) * clamp((share - 0.2) / 0.4, 0.15, 1);
    if (zcr > 0.3) vad *= 0.6; // hiss, not voice
    if (db < -70) vad = 0;
    return [round(clamp(vad, 0, 1), 2), round(db, 1), round(flux, 2)];
  }
}

/**
 * NTP-style clock offset from ping/pong exchanges. A ping carries the device's time c0; the
 * scribe stamps s1 on receipt and s2 on reply; the device stamps c3 when the pong arrives.
 *   offset = ((s1 − c0) + (s2 − c3)) / 2   (server − device, ms)
 *   delay  = (c3 − c0) − (s2 − s1)
 * The exchange with the least delay of the last 16 gives the offset.
 */
export class ClockSync {
  constructor(keep = 16) { this.keep = keep; this.samples = []; }

  add({ c0, s1, s2 }, c3) {
    const delay = c3 - c0 - (s2 - s1);
    if (!(delay >= 0) || ![c0, s1, s2, c3].every(Number.isFinite)) return this.offset;
    this.samples.push({ delay, offset: (s1 - c0 + (s2 - c3)) / 2 });
    if (this.samples.length > this.keep) this.samples.shift();
    return this.offset;
  }

  best() { return this.samples.reduce((b, s) => (!b || s.delay < b.delay ? s : b), null); }
  get offset() { return this.best()?.offset ?? null; }
  get delay() { return this.best()?.delay ?? null; }
}

// The AudioWorklet that hands samples over (as a Blob module: no extra file to serve).
const WORKLET = `class TabulaTap extends AudioWorkletProcessor {
  process(inputs) { const c = inputs[0] && inputs[0][0]; if (c) this.port.postMessage({ t: currentTime, x: c.slice(0) }); return true; }
}
registerProcessor('tabula-tap', TabulaTap);`;

/**
 * The device's side of /listen. Options:
 *   url     — the scribe's wss://…/s/<session>/listen (the session's `transcript.listen`)
 *   ticket  — a listen link's ticket (one seat), or
 *   token   — the user's own sign-in token (the scribe asks the party who they are), `seat` to pick one
 *   WebSocket, now (ms), audio: injectable for tests and other runtimes
 *   sendEvery — ms between envelope messages (500)
 */
export class ListenClient {
  constructor({ url, ticket = null, token = null, seat = null, WebSocket: WS = globalThis.WebSocket, now = () => Date.now(), sendEvery = 500, pingEvery = 10000 } = {}) {
    Object.assign(this, { url, ticket, token, seat, WS, now, sendEvery, pingEvery });
    this.clock = new ClockSync();
    this.pending = []; // [deviceMs, frame]
    this.listeners = new Set();
    this.state = { state: 'idle', seat: null, label: null, heard: 0, receiving: false, offset: null, last: null };
    this.ws = null;
    this.stopped = true;
    this.pingId = 0;
    this.timers = [];
    this.retry = 1000;
  }

  onStatus(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  set(patch) {
    Object.assign(this.state, patch);
    for (const fn of this.listeners) fn({ ...this.state });
  }

  /** Starts listening: the socket, then the microphone (unless `audio` is given: a source of
   * {at: device ms of the first sample, rate, samples: Float32Array} chunks, for tests). */
  async start({ audio = null } = {}) {
    this.stopped = false;
    this.connect();
    if (audio) this.feed = audio;
    else await this.openMic();
  }

  connect() {
    if (this.stopped) return;
    this.set({ state: 'connecting' });
    const ws = new this.WS(this.url);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 1000;
      ws.send(JSON.stringify({ t: 'hello', v: VERSION, ...(this.ticket ? { ticket: this.ticket } : { token: this.token, seat: this.seat }) }));
    };
    ws.onmessage = (ev) => this.onMessage(typeof ev.data === 'string' ? ev.data : String(ev.data));
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.clearTimers();
      if (this.stopped) return this.set({ state: 'idle' });
      if (ev && ev.code >= 4400 && ev.code < 4500 && ev.code !== 4408) return this.set({ state: 'refused' });
      this.set({ state: 'reconnecting' });
      this.later(() => this.connect(), this.retry);
      this.retry = Math.min(30000, this.retry * 2);
    };
    ws.onerror = () => {};
  }

  onMessage(text) {
    let m;
    try { m = JSON.parse(text); } catch { return; }
    if (m.t === 'welcome') {
      this.set({ state: 'listening', seat: m.seat, label: m.label });
      // A few quick pings to sync the clock, then one now and then.
      for (let i = 0; i < 5; i++) this.later(() => this.ping(), 150 * i);
      this.every(() => this.ping(), this.pingEvery);
      this.every(() => this.flush(), this.sendEvery);
    } else if (m.t === 'pong') {
      const offset = this.clock.add(m, this.now());
      this.set({ offset: offset === null ? null : Math.round(offset), delay: this.clock.delay });
    } else if (m.t === 'status') {
      this.set({ receiving: !!m.receiving, heard: m.heard | 0, central: !!m.central });
    } else if (m.t === 'heard') {
      this.set({ last: { text: m.text, confidence: m.confidence, at: this.now() } });
    } else if (m.t === 'error') {
      this.set({ state: 'refused', why: m.why });
    } else if (m.t === 'end') {
      this.set({ state: 'ended' });
      this.stop();
    }
  }

  ping() {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify({ t: 'ping', id: ++this.pingId, c0: this.now() }));
  }

  /** Frames measured on the device: kept until the clock is known, then sent in the scribe's time. */
  frames(deviceMs, frames) {
    const step = 1000 / HZ;
    frames.forEach((f, i) => this.pending.push([deviceMs + i * step, f]));
    // Keep at most a minute while disconnected.
    if (this.pending.length > 600) this.pending.splice(0, this.pending.length - 600);
  }

  flush() {
    const off = this.clock.offset;
    if (off === null || !this.ws || this.ws.readyState !== 1 || !this.pending.length) return;
    const step = 1000 / HZ;
    // One message per run of consecutive frames.
    while (this.pending.length) {
      let n = 1;
      while (n < this.pending.length && n < 50 && Math.abs(this.pending[n][0] - this.pending[0][0] - n * step) < step / 2) n++;
      const run = this.pending.splice(0, n);
      this.ws.send(JSON.stringify({ t: 'env', t0: Math.round(run[0][0] + off), hz: HZ, f: run.map((x) => x[1]) }));
    }
  }

  /** Samples from any source (the worklet, a test): {at: device ms of samples[0], rate, samples}. */
  samples({ at, rate, samples }) {
    if (!this.env || this.env.rate !== rate) {
      this.env = new Envelope({ rate });
      this.envAt = null;
    }
    // envAt: the device time where the frame being filled starts. A gap (the tab slept, a
    // dropout) drops the partial frame and starts again at the chunk's own time.
    const expected = this.envAt === null ? null : this.envAt + (this.env.fill / rate) * 1000;
    if (expected === null || Math.abs(at - expected) > 250) {
      this.env.fill = 0;
      this.envAt = at;
    }
    const out = this.env.push(samples);
    if (out.length) {
      this.frames(this.envAt, out);
      this.envAt += out.length * (1000 / HZ);
    }
  }

  async openMic() {
    const md = globalThis.navigator?.mediaDevices;
    if (!md) throw new Error('no microphone here');
    // Raw levels: no automatic gain or noise suppression (they flatten what the scribe compares).
    this.stream = await md.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 }, video: false });
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    const ctx = new AC();
    this.ctx = ctx;
    const src = ctx.createMediaStreamSource(this.stream);
    // Device ms of a context time: performance time of the output, and the origin.
    const wall = (ctxTime) => {
      const ts = ctx.getOutputTimestamp ? ctx.getOutputTimestamp() : null;
      if (ts && ts.performanceTime) return performance.timeOrigin + ts.performanceTime + (ctxTime - ts.contextTime) * 1000;
      return this.now() - (ctx.currentTime - ctxTime) * 1000;
    };
    if (ctx.audioWorklet && globalThis.Blob && globalThis.URL?.createObjectURL) {
      const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
      await ctx.audioWorklet.addModule(url);
      const node = new AudioWorkletNode(ctx, 'tabula-tap');
      node.port.onmessage = (e) => this.samples({ at: wall(e.data.t), rate: ctx.sampleRate, samples: e.data.x });
      src.connect(node);
      this.node = node;
    } else {
      // Older browsers: a ScriptProcessor (deprecated, still everywhere). Silent output.
      const node = ctx.createScriptProcessor(2048, 1, 1);
      node.onaudioprocess = (e) => this.samples({ at: wall(e.playbackTime) - (2048 / ctx.sampleRate) * 1000, rate: ctx.sampleRate, samples: e.inputBuffer.getChannelData(0) });
      const mute = ctx.createGain();
      mute.gain.value = 0;
      src.connect(node).connect(mute).connect(ctx.destination);
      this.node = node;
    }
    if (ctx.state === 'suspended') await ctx.resume();
  }

  stop() {
    this.stopped = true;
    this.clearTimers();
    try { this.ws?.readyState === 1 && this.ws.send(JSON.stringify({ t: 'bye' })); } catch {}
    try { this.ws?.close(); } catch {}
    this.ws = null;
    try { this.node?.disconnect(); } catch {}
    for (const t of this.stream?.getTracks?.() || []) t.stop();
    this.stream = null;
    try { this.ctx?.close(); } catch {}
    this.ctx = null;
    if (this.state.state !== 'ended') this.set({ state: 'idle' });
  }

  later(fn, ms) { const t = setTimeout(fn, ms); this.timers.push(() => clearTimeout(t)); }
  every(fn, ms) { const t = setInterval(fn, ms); this.timers.push(() => clearInterval(t)); }
  clearTimers() { for (const c of this.timers.splice(0)) c(); }
}
