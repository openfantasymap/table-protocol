// Slot tables: the named things of a character sheet that a table talks about (stress, coin, hit
// points, xp, conditions, inventory, the skills and saves one rolls), and where each lives in each
// sheet format. SPEC.md §13.3.
//
// A slot table serves two purposes:
//   * for a system with a Tabula model, it names the model's canonical fields for the apps (the
//     master's slot pickers) and adds what the model does not cover: the rollables, and writes for
//     slots the model's formats do not write;
//   * for a system without one, it IS the model: `modelFromSlots` derives a system model whose
//     canonical fields, formats, projections and writes come from the slots' paths, so every
//     canonical effect (adjust, set, item.add, condition.add...) lowers to a patch the same way.
//
// A slot: { id, label, kind, group?, min?, max?, control?, at: { foundry?, roll20?, aotm? } }
//   id     a canonical field (`tracks.stress`, `currencies.coin`, `stash.coin`, `experience`,
//          `experience.insight`, `conditions.prone`, `values.armor`, `inventory`) or a rollable
//          (`roll.hunt`, `roll.save-wis`);
//   kind   counter | track | value | flag | list | rollable;
//   control  `master` (a player's change becomes a proposal) or `player` (theirs to change);
//   at     per sheet origin, a path: dotted keys (`system.stress.value`) for Foundry actors and
//          AOTM's own JSON; `@name` (`@name.max`) for a Roll20 attribute. A list's path is an
//          object: Foundry/AOTM `{ array, type?, name?, qty? }`, Roll20 `{ section, name, qty? }`.
import { project, detectFormat, normalizeSheet } from './projection.js';
import { lower, applyPatch as applyOps, bounds } from './patch.js';

export const ORIGINS = ['foundry', 'roll20', 'aotm'];
export const KINDS = ['counter', 'track', 'value', 'flag', 'list', 'rollable'];

/** The canonical group of a slot id: tracks, currencies, stash, experience, conditions, values, inventory or roll. */
export const groupOf = (id) => String(id).split('.')[0];
const keyOf = (id) => String(id).split('.')[1] || '';

/** The model id a slot table of a ruleset derives (`slots.cyberpunk-red`). */
export const derivedModelId = (ruleset) => `slots.${String(ruleset).toLowerCase().replace(/[^a-z0-9.-]+/g, '-')}`;

/** Where a raw sheet comes from: `roll20` (attribs), `foundry` (_stats.systemId) or `aotm`. */
export function originOf(sheet) {
  if (sheet && Array.isArray(sheet.attribs)) return 'roll20';
  if (sheet && sheet._stats && typeof sheet._stats.systemId === 'string') return 'foundry';
  return 'aotm';
}

// ---------------------------------------------------------------------------------------------
// Paths: the charsheet's field paths (field-path.ts), with `@name` for Roll20 attributes.

/** Reads a slot path in a raw sheet: dotted keys; an array step matches elements by `type` (or `@name` by name). */
export function readPath(sheet, path) {
  if (typeof path !== 'string' || !path) return undefined;
  if (path.startsWith('@')) {
    const [name, field = 'current'] = path.slice(1).split('.');
    const a = (sheet?.attribs || []).find((x) => x && x.name === name);
    if (field === 'max') {
      if (a && a.max !== undefined && a.max !== '') return a.max;
      return (sheet?.attribs || []).find((x) => x && x.name === `${name}_max`)?.current;
    }
    return a ? a.current : undefined;
  }
  let cur = sheet;
  for (const step of path.split('.')) {
    if (cur === null || cur === undefined) return undefined;
    if (Array.isArray(cur)) {
      if (/^\d+$/.test(step)) cur = cur[Number(step)];
      else if (step.startsWith('@')) cur = cur.find((x) => x?.name === step.slice(1));
      else {
        const m = cur.filter((x) => x?.type === step);
        cur = m.length === 1 ? m[0] : m.length ? m : undefined;
      }
    } else if (typeof cur === 'object') cur = cur[step];
    else return undefined;
  }
  return cur;
}

/** A plain dotted path (no array steps) as a JSON Pointer, or null. */
export function pointerOf(path) {
  if (typeof path !== 'string' || !path || path.startsWith('@') || path.includes('@')) return null;
  return `/${path.split('.').map((s) => s.replace(/~/g, '~0').replace(/\//g, '~1')).join('/')}`;
}

const numberish = (kind) => kind === 'counter' || kind === 'track';

function readRule(path, as) {
  if (path.startsWith('@')) {
    const [name, field] = path.slice(1).split('.');
    return { r20: name, ...(field === 'max' ? { field: 'max' } : {}), ...(as ? { as } : {}) };
  }
  return { path, ...(as ? { as } : {}) };
}

function writeOf(path, as) {
  if (path.startsWith('@')) {
    const [name, field] = path.slice(1).split('.');
    return { r20: name, ...(field === 'max' ? { field: 'max' } : {}), as: as || 'string' };
  }
  const pointer = pointerOf(path);
  return pointer ? { pointer, ...(as ? { as } : {}) } : null;
}

/** The value type a slot is written with: the slot's `as`, else what the sample value is. */
function asFor(slot, origin) {
  if (slot.as) return slot.as;
  if (origin === 'roll20') return 'string';
  if (slot.kind === 'flag') return 'bool';
  if (slot.kind === 'value') return slot.type === 'text' ? 'string' : 'number';
  return 'number';
}

// ---------------------------------------------------------------------------------------------
// Formats from slots

function formatFromSlots(table, origin) {
  const { ruleset } = table;
  const tab = table.tabula || {};
  const slots = (table.slots || []).filter((s) => s.at && s.at[origin] !== undefined && s.kind !== 'rollable');
  if (!slots.length) return null;
  let id; let detect;
  if (origin === 'foundry') {
    if (!tab.foundry) return null;
    id = `foundry:${tab.foundry}`;
    detect = { path: '_stats.systemId', equals: tab.foundry };
  } else if (origin === 'roll20') {
    id = `roll20:${tab.roll20 || ruleset}`;
    detect = { all: [{ path: 'game', equals: ruleset }, { path: 'attribs' }] };
  } else {
    id = `aotm:${ruleset}`;
    detect = { path: 'game', equals: ruleset };
  }
  const project = { name: origin === 'roll20' ? { first: [{ path: 'name' }, { r20: 'character_name' }] } : { path: 'name' } };
  const write = {};
  const writable = [];
  const selfService = [];
  const allow = (w, slot) => {
    const pat = w.pointer ? w.pointer : `r20:${w.r20}`;
    writable.push(pat);
    if (slot.control === 'player') selfService.push(pat);
  };
  const flags = [];
  for (const s of slots) {
    const g = groupOf(s.id); const k = keyOf(s.id); const p = s.at[origin];
    const as = asFor(s, origin);
    if (s.kind === 'list') {
      if (g !== 'inventory' || typeof p !== 'object') continue;
      if (origin === 'roll20') {
        const name = p.name || 'name';
        project.inventory = { r20rep: p.section, map: { name: { r20f: name }, ...(p.qty ? { qty: { r20f: p.qty } } : {}), id: { r20f: name } } };
        const template = { [name]: '${name}', ...(p.qty ? { [p.qty]: '${qty}' } : {}) };
        write['inventory.add'] = { r20rep: p.section, template, match: { field: name }, ...(p.qty ? { qty: p.qty } : {}) };
        write['inventory.remove'] = { r20rep: p.section, template, match: { field: name }, ...(p.qty ? { qty: p.qty } : {}) };
        writable.push(`r20:repeating_${p.section}_*`);
      } else {
        const arr = p.array || 'items';
        const name = p.name || 'name';
        const each = p.type ? `${arr}[?type=${p.type}]` : `${arr}[]`;
        project.inventory = { each, map: { name: { path: name }, ...(p.qty ? { qty: { path: p.qty, as: 'number', default: 1 } } : {}), id: { first: [{ path: '_id' }, { path: 'id' }, { path: name }] }, kind: { const: p.type || 'item' } } };
        const template = p.template || { _id: '${id16}', name: '${name}', ...(p.type ? { type: p.type } : {}), ...(p.qty ? nest(p.qty, '${qty}') : {}) };
        const w = { array: `/${arr}`, template, match: { path: name }, ...(p.qty ? { qty: p.qty } : {}) };
        write['inventory.add'] = w;
        write['inventory.remove'] = { ...w, template: {} };
        writable.push(`/${arr}/-`, `/${arr}/*`, ...(p.qty ? [`/${arr}/*/${p.qty.split('.').join('/')}`] : []));
      }
      continue;
    }
    if (typeof p !== 'string') continue;
    const w = writeOf(p, as);
    if (g === 'tracks') {
      (project.tracks ||= {})[k] = { value: readRule(p, 'number'), ...(s.maxAt?.[origin] ? { max: readRule(s.maxAt[origin], 'number') } : s.max !== undefined ? { max: { const: s.max } } : {}) };
    } else if (g === 'currencies' || g === 'stash') {
      (project[g] ||= {})[k] = readRule(p, 'number');
    } else if (g === 'experience') {
      project.experience ||= {};
      if (k) (project.experience.tracks ||= {})[k] = readRule(p, 'number');
      else project.experience.value = readRule(p, 'number');
    } else if (g === 'values') {
      (project.values ||= {})[k] = readRule(p, numberish(s.kind) || s.type !== 'text' ? 'number' : 'string');
    } else if (g === 'conditions') {
      flags.push(`${k}=${p.startsWith('@') ? `r20:${p.slice(1)}` : p}`);
    } else continue;
    if (w) { write[s.id] = w; allow(w, s); }
  }
  if (flags.length) project.conditions = { nonEmpty: flags };
  return {
    id, label: `${origin} sheets of ${table.label || ruleset} (from the slot table)`,
    source: `the slot table of ${ruleset} (AOTM charsheet rules.json)`,
    detect, project, write, writable: [...new Set(writable)], selfService: [...new Set(selfService)], required: [],
  };
}

function nest(path, value) {
  const parts = path.split('.');
  const out = {};
  let cur = out;
  parts.forEach((p, i) => { if (i === parts.length - 1) cur[p] = value; else cur = (cur[p] = {}); });
  return out;
}

/**
 * The system model a slot table derives (SPEC §13.3): canonical fields from the slots, one
 * format per sheet origin the slots have paths for (Foundry when the table names the Foundry
 * system id, Roll20, AOTM's own JSON). `table`: { ruleset, label?, tabula: { foundry?, roll20? }, slots }.
 */
export function modelFromSlots(table) {
  const slots = table.slots || [];
  const canonical = { level: { kind: 'none' }, currencies: [], stash: [], tracks: [], conditions: [], values: [] };
  const xp = [];
  for (const s of slots) {
    const g = groupOf(s.id); const k = keyOf(s.id);
    const slot = { id: k, label: s.label || k, ...(s.min !== undefined ? { min: s.min } : {}), ...(s.max !== undefined ? { max: s.max } : {}) };
    if (g === 'tracks') canonical.tracks.push({ ...slot, ...(s.overflow ? { overflow: s.overflow } : {}) });
    else if (g === 'currencies') canonical.currencies.push({ ...slot, min: s.min ?? 0 });
    else if (g === 'stash') canonical.stash.push({ ...slot, min: s.min ?? 0 });
    else if (g === 'conditions') canonical.conditions.push({ id: k, label: s.label || k });
    else if (g === 'values') canonical.values.push(slot);
    else if (g === 'experience' && k) xp.push({ id: k, label: s.label || k });
  }
  if (xp.length || slots.some((s) => s.id === 'experience')) canonical.experience = { label: 'experience', ...(xp.length ? { tracks: xp } : {}) };
  for (const k of ['stash', 'conditions', 'values']) if (!canonical[k].length) delete canonical[k];
  return {
    tabula: '0.1',
    id: derivedModelId(table.ruleset),
    version: '0.1.0',
    name: `${table.label || table.ruleset} (derived from its slot table)`,
    compatibility: `the sheets of ${table.label || table.ruleset} as AOTM's charsheet names them`,
    family: 'slots',
    rulesets: [table.ruleset],
    content: [{ what: 'field slots', licence: 'structure' }],
    canonical,
    formats: ORIGINS.map((o) => formatFromSlots(table, o)).filter(Boolean),
    calendar: { units: [{ id: 'day', label: 'day' }], phases: [{ id: 'adventure', label: 'adventure' }, { id: 'downtime', label: 'downtime' }], start: { t: { day: 0 }, phase: 'adventure' } },
    tableTracks: [], activities: [], holdings: [], masterSends: [], byob: [],
  };
}

/**
 * The model a table plays with: the Tabula model when there is one, extended by the slot table
 * (formats it lacks, writes its formats lack: the model's own win), else the derived model.
 */
export function modelForSlots(table, base = null) {
  const derived = modelFromSlots(table);
  if (!base) return derived;
  const formats = base.formats.map((f) => {
    const d = derived.formats.find((x) => x.id === f.id);
    if (!d) return f;
    return {
      ...f,
      write: { ...d.write, ...f.write },
      writable: [...new Set([...(f.writable || []), ...d.writable])],
      selfService: [...new Set([...(f.selfService || []), ...d.selfService])],
      project: { ...d.project, ...f.project },
    };
  });
  for (const d of derived.formats) if (!formats.some((f) => f.id === d.id)) formats.push(d);
  const canonical = { ...base.canonical };
  for (const k of ['values']) if (derived.canonical[k] && !canonical[k]) canonical[k] = derived.canonical[k];
  return { ...base, canonical, formats };
}

// ---------------------------------------------------------------------------------------------
// Reading and writing slots

/** The format of a sheet in a model, or null (also for a sheet no format detects). */
export function formatOf(model, sheet) {
  return detectFormat(model, normalizeSheet(sheet))?.id || null;
}

/**
 * A slot's value in a raw sheet: a number (counters, tracks, values), `{ value, max }` for a track
 * with a max, a boolean (flags), a list of `{ name, qty }` (inventory), or undefined.
 */
export function readSlot(model, table, sheet, slot) {
  const g = groupOf(slot.id); const k = keyOf(slot.id);
  const origin = originOf(sheet);
  const path = slot.at?.[origin];
  let proj = null;
  try { proj = project(model, sheet); } catch { proj = null; }
  if (g === 'inventory') return proj?.inventory ?? [];
  if (g === 'tracks' && proj?.tracks?.[k]) {
    const t = proj.tracks[k];
    const max = t.max ?? slot.max;
    return max === undefined || max === null ? t.value : { value: t.value, max };
  }
  if ((g === 'currencies' || g === 'stash') && proj?.[g]?.[k] !== undefined && proj[g][k] !== null) return proj[g][k];
  if (g === 'experience' && proj?.experience) {
    const v = k ? proj.experience.tracks?.[k] : proj.experience.value;
    if (v !== undefined && v !== null) return v;
  }
  if (g === 'conditions') {
    if (typeof path === 'string') {
      const v = readPath(sheet, path);
      return v === true || v === 1 || v === '1' || v === 'on' || v === 'true';
    }
    return !!proj?.conditions?.some((c) => c.id === k);
  }
  if (typeof path !== 'string') return undefined;
  const v = readPath(sheet, path);
  if (slot.kind === 'value' && slot.type === 'text') return v;
  const n = Number(v);
  return v === undefined || v === null || v === '' || Number.isNaN(n) ? v : n;
}

/** The canonical effect that a slot action is: adjust, set, give, take, on, off. */
export function effectFor(slot, action, cid) {
  const target = { character: cid };
  const g = groupOf(slot.id); const k = keyOf(slot.id);
  switch (action.op) {
    case 'adjust': return { op: 'adjust', target, field: slot.id, delta: action.delta };
    case 'set': return { op: 'set', target, field: slot.id, value: action.value };
    case 'give':
    case 'take': {
      const item = { kind: 'item', id: action.item.id || slugify(action.item.name), name: action.item.name, qty: action.item.qty || 1 };
      return { op: action.op === 'give' ? 'item.add' : 'item.remove', target, item };
    }
    case 'on':
    case 'off':
      if (g !== 'conditions') throw new Error(`${slot.id} is not a condition`);
      return { op: action.op === 'on' ? 'condition.add' : 'condition.remove', target, condition: k, ...(slot.label ? { label: slot.label } : {}) };
    default: throw new Error(`unknown slot action ${action.op}`);
  }
}

export const slugify = (s) => String(s || 'item').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'item';

/**
 * The patch operations that make canonical effects true on one raw sheet, in order (each on the
 * sheet the ones before it made): the lowering of SPEC §12.4 with the model a slot table gives.
 * Returns { ops, sheet } or throws (a format that cannot write a slot, not enough coin...).
 */
export function lowerOnSheet(model, sheet, effects, seed = '') {
  const formatId = formatOf(model, sheet);
  if (!formatId) throw new Error(`no format of ${model.id} reads this sheet`);
  let cur = sheet;
  const ops = [];
  effects.forEach((e, i) => {
    const o = lower(model, formatId, cur, e, `${seed}|${i}`);
    cur = applyOps(cur, o);
    ops.push(...o);
  });
  // The rules' bounds: no negative money or quantities, no track past its max (SPEC §12.3).
  const problems = bounds(model, project(model, cur, formatId));
  if (problems.length) throw Object.assign(new Error(problems.map((p) => p.message).join('; ')), { code: 'bounds' });
  return { ops, sheet: cur, format: formatId };
}
