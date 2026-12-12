// In-game time: counters of a system model's calendar units (days; scores and downtime phases;
// missions; shore leaves), and the phase of play. SPEC.md, "Calendars and time".
import { clone } from './canonical.js';

/** A unit's base counter and how many of it one unit is (a week: 7 days). */
export function baseOf(model, unit) {
  const units = model.calendar.units;
  let u = units.find((x) => x.id === unit);
  if (!u) throw new Error(`model ${model.id} has no time unit ${unit}`);
  let n = 1;
  const seen = new Set();
  while (u.base) {
    if (seen.has(u.id)) throw new Error(`time unit ${unit} loops`);
    seen.add(u.id);
    n *= u.base.n;
    const next = units.find((x) => x.id === u.base.unit);
    if (!next) throw new Error(`time unit ${u.id} is based on unknown ${u.base.unit}`);
    u = next;
  }
  return { unit: u.id, n, phase: units.find((x) => x.id === unit).phase };
}

/** The time after a time.advance body. */
export function advanceTime(model, now, body) {
  const out = clone(now);
  out.t ||= {};
  for (const step of body.by) {
    const b = baseOf(model, step.unit);
    out.t[b.unit] = (out.t[b.unit] || 0) + step.n * b.n;
    if (b.phase) out.phase = b.phase;
  }
  if (body.phase) out.phase = body.phase;
  delete out.label;
  return out;
}

/** How many of `unit` passed between two times (for a holding that ticks by it). */
export function elapsed(model, before, after, unit) {
  const b = baseOf(model, unit);
  const d = (after.t[b.unit] || 0) - (before.t[b.unit] || 0);
  return Math.floor(d / b.n);
}

/** A short text for a time ("day 143, downtime"). */
export function describe(model, time) {
  const parts = model.calendar.units.filter((u) => !u.base && time.t[u.id] !== undefined).map((u) => `${u.label} ${time.t[u.id]}`);
  return `${parts.join(', ')}${time.phase ? ` (${time.phase})` : ''}`;
}
