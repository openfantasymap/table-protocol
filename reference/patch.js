// character.patch: RFC 6902 JSON Patch on a raw sheet, kept safe by the system model's adapter
// for that sheet's format (SPEC.md, "Writing to sheets"):
//   1. every operation touches only what the format lets a patch touch (`writable`, or
//      `selfService` for a player's own commit);
//   2. the patch applies cleanly, atomically (all or nothing);
//   3. the patched sheet is still a sheet of that format: still detected, required paths still
//      there, the projection still computes, and its numbers stay within the model's bounds.
// `lower` turns a canonical effect (+2 gp, a potion, -3 stress) into such a patch.
import { clone, sha256 } from './canonical.js';
import { detects, project, r20rows, normalizeSheet, select } from './projection.js';

// ---------------------------------------------------------------------------------------------
// JSON Pointer and RFC 6902

export function parsePointer(p) {
  if (p === '') return [];
  if (!p.startsWith('/')) throw new PatchError('pointer', `"${p}" is not a JSON Pointer`);
  return p.slice(1).split('/').map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));
}
export const toPointer = (parts) => parts.map((s) => `/${String(s).replace(/~/g, '~0').replace(/\//g, '~1')}`).join('');

export class PatchError extends Error {
  constructor(code, message, op = null) { super(message); this.code = code; this.op = op; }
}

function equal(a, b) { return JSON.stringify(sortDeep(a)) === JSON.stringify(sortDeep(b)); }
function sortDeep(v) {
  if (Array.isArray(v)) return v.map(sortDeep);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortDeep(v[k])]));
  return v;
}

function parentOf(doc, parts, op) {
  let cur = doc;
  for (const k of parts.slice(0, -1)) {
    if (cur === null || typeof cur !== 'object') throw new PatchError('path', `no such path ${toPointer(parts)}`, op);
    if (Array.isArray(cur)) {
      if (!/^(0|[1-9]\d*)$/.test(k) || Number(k) >= cur.length) throw new PatchError('path', `no such path ${toPointer(parts)}`, op);
      cur = cur[Number(k)];
    } else {
      if (!Object.prototype.hasOwnProperty.call(cur, k)) throw new PatchError('path', `no such path ${toPointer(parts)}`, op);
      cur = cur[k];
    }
  }
  if (cur === null || typeof cur !== 'object') throw new PatchError('path', `no such path ${toPointer(parts)}`, op);
  return cur;
}

function getAt(doc, parts, op) {
  if (!parts.length) return doc;
  const parent = parentOf(doc, parts, op);
  const k = parts[parts.length - 1];
  if (Array.isArray(parent)) {
    if (!/^(0|[1-9]\d*)$/.test(k) || Number(k) >= parent.length) throw new PatchError('path', `no such path ${toPointer(parts)}`, op);
    return parent[Number(k)];
  }
  if (!Object.prototype.hasOwnProperty.call(parent, k)) throw new PatchError('path', `no such path ${toPointer(parts)}`, op);
  return parent[k];
}

function addAt(doc, parts, value, op) {
  if (!parts.length) throw new PatchError('root', 'a patch may not replace the whole sheet', op);
  const parent = parentOf(doc, parts, op);
  const k = parts[parts.length - 1];
  if (Array.isArray(parent)) {
    if (k === '-') parent.push(value);
    else {
      if (!/^(0|[1-9]\d*)$/.test(k) || Number(k) > parent.length) throw new PatchError('path', `bad array index ${toPointer(parts)}`, op);
      parent.splice(Number(k), 0, value);
    }
  } else parent[k] = value;
}

function removeAt(doc, parts, op) {
  if (!parts.length) throw new PatchError('root', 'a patch may not remove the whole sheet', op);
  getAt(doc, parts, op);
  const parent = parentOf(doc, parts, op);
  const k = parts[parts.length - 1];
  if (Array.isArray(parent)) parent.splice(Number(k), 1);
  else delete parent[k];
}

/** Applies RFC 6902 operations to a copy of `doc`; returns the copy or throws a PatchError. */
export function applyPatch(doc, ops) {
  const out = clone(doc);
  for (const op of ops) {
    const parts = parsePointer(op.path);
    switch (op.op) {
      case 'add': addAt(out, parts, clone(op.value), op); break;
      case 'remove': removeAt(out, parts, op); break;
      case 'replace': getAt(out, parts, op); removeAt(out, parts, op); addAt(out, parts, clone(op.value), op); break;
      case 'move': {
        const from = parsePointer(op.from);
        if (op.path.startsWith(`${op.from}/`)) throw new PatchError('path', 'cannot move a value into itself', op);
        const v = getAt(out, from, op);
        removeAt(out, from, op);
        addAt(out, parts, v, op);
        break;
      }
      case 'copy': addAt(out, parts, clone(getAt(out, parsePointer(op.from), op)), op); break;
      case 'test':
        if (!equal(getAt(out, parts, op), op.value)) throw new PatchError('test', `test failed at ${op.path}`, op);
        break;
      default: throw new PatchError('op', `unknown op ${op.op}`, op);
    }
  }
  return out;
}

/**
 * The RFC 6902 operations that turn `a` into `b`: deterministic, so every implementation that
 * records an edit made outside the log (SPEC §12.5) writes the same patch. Object members are
 * visited in sorted order (removals, then changes and additions); arrays of the same length are
 * compared element by element, arrays whose length changed are replaced whole; a value whose
 * type changed is replaced. Every changed value is preceded by a `test` of its old value.
 */
export function diff(a, b, path = '') {
  const ops = [];
  const kind = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
  if (kind(a) !== kind(b)) return path === '' ? (() => { throw new PatchError('root', 'the sheet changed type'); })() : [{ op: 'test', path, value: a }, { op: 'replace', path, value: b }];
  if (kind(a) === 'object') {
    const esc = (k) => `${path}/${String(k).replace(/~/g, '~0').replace(/\//g, '~1')}`;
    for (const k of Object.keys(a).sort()) if (!(k in b)) ops.push({ op: 'test', path: esc(k), value: a[k] }, { op: 'remove', path: esc(k) });
    for (const k of Object.keys(b).sort()) {
      if (!(k in a)) ops.push({ op: 'add', path: esc(k), value: b[k] });
      else ops.push(...diff(a[k], b[k], esc(k)));
    }
    return ops;
  }
  if (kind(a) === 'array') {
    if (a.length !== b.length) return [{ op: 'test', path, value: a }, { op: 'replace', path, value: b }];
    a.forEach((x, i) => ops.push(...diff(x, b[i], `${path}/${i}`)));
    return ops;
  }
  return a === b ? [] : [{ op: 'test', path, value: a }, { op: 'replace', path, value: b }];
}

// ---------------------------------------------------------------------------------------------
// What a patch may touch

/** Whether a pointer matches a pattern (`*`: one segment; `**` at the end: anything below). */
export function matchPointer(pattern, pointer) {
  const p = parsePointer(pattern); const q = parsePointer(pointer);
  for (let i = 0; i < p.length; i++) {
    if (p[i] === '**') return q.length >= i;
    if (i >= q.length) return false;
    if (p[i] !== '*' && p[i] !== q[i]) return false;
  }
  return p.length === q.length;
}

const globRe = (g) => new RegExp(`^${g.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')}$`);

/**
 * The places an operation touches, as the format's patterns name them: a pointer for JSON
 * formats; for Roll20 (`attribs`), `r20:<attribute name>` of the attribute it changes.
 */
function touches(sheet, op) {
  const out = [];
  for (const ptr of op.op === 'move' ? [op.from, op.path] : op.op === 'copy' ? [op.path] : [op.path]) {
    const parts = parsePointer(ptr);
    if (parts[0] === 'attribs' && Array.isArray(sheet.attribs)) {
      if (parts.length === 2 && parts[1] === '-' && op.op === 'add') out.push(`r20:${op.value?.name ?? ''}`);
      else if (parts.length >= 2 && /^\d+$/.test(parts[1])) {
        const a = sheet.attribs[Number(parts[1])];
        if (parts.length === 2 && op.op !== 'remove') out.push('r20-whole-attribute');
        else if (parts.length > 2 && parts[2] === 'name') out.push('r20-rename');
        else out.push(`r20:${a?.name ?? '?'}`);
      } else out.push(ptr);
    } else out.push(ptr);
  }
  return out;
}

/** Checks that every operation is allowed by `patterns`; returns a list of problems. */
export function checkAllowed(sheet, ops, patterns) {
  const problems = [];
  const ptrs = patterns.filter((p) => p.startsWith('/'));
  const names = patterns.filter((p) => p.startsWith('r20:')).map((p) => globRe(p.slice(4)));
  for (const op of ops) {
    if (op.op === 'test') continue;
    for (const t of touches(sheet, op)) {
      const ok = t.startsWith('r20:') ? names.some((re) => re.test(t.slice(4))) : ptrs.some((p) => matchPointer(p, t));
      if (!ok) problems.push({ code: 'not-writable', message: `${op.op} ${op.path}: ${t} is not writable in this format`, op });
    }
  }
  return problems;
}

/**
 * Checks and applies a character.patch body to a sheet. `who.self`: a player committing on
 * their own character (only `selfService` patterns). Returns { ok, sheet, projection, errors }.
 */
export function checkPatch(model, sheet, body, who = {}) {
  const fmt = model.formats.find((f) => f.id === body.format);
  const errors = [];
  if (!fmt) return { ok: false, errors: [{ code: 'format', message: `model ${model.id} has no format ${body.format}` }] };
  const before = normalizeSheet(sheet);
  if (!detects(fmt.detect, before)) errors.push({ code: 'format', message: `the sheet is not in format ${fmt.id}` });
  errors.push(...checkAllowed(before, body.ops, who.self ? (fmt.selfService || []) : fmt.writable));
  if (errors.length) return { ok: false, errors };
  let after;
  try { after = applyPatch(sheet, body.ops); } catch (e) {
    if (!(e instanceof PatchError)) throw e;
    return { ok: false, errors: [{ code: e.code === 'test' ? 'conflict' : 'apply', message: e.message, op: e.op }] };
  }
  const norm = normalizeSheet(after);
  if (!detects(fmt.detect, norm)) errors.push({ code: 'format', message: 'after the patch the sheet is no longer in its format' });
  for (const p of fmt.required || []) if (!select(norm, p).length) errors.push({ code: 'required', message: `after the patch ${p} is missing` });
  let projection = null;
  try { projection = project(model, norm, fmt.id); } catch (e) { errors.push({ code: 'projection', message: e.message }); }
  if (projection) errors.push(...bounds(model, projection));
  return errors.length ? { ok: false, errors } : { ok: true, sheet: after, projection };
}

/** Numbers outside the model's bounds (negative money, stress past its max...). */
export function bounds(model, proj) {
  const out = [];
  const slots = (list) => Object.fromEntries((list || []).map((s) => [s.id, s]));
  const check = (group, values, defs, floor = 0) => {
    for (const [k, v] of Object.entries(values || {})) {
      const x = typeof v === 'object' && v !== null ? v.value : v;
      if (typeof x !== 'number') continue;
      const d = defs[k] || {};
      const min = d.min ?? floor;
      const max = d.max ?? (typeof v === 'object' && typeof v?.max === 'number' ? v.max : Infinity);
      if (x < min || x > max) out.push({ code: 'bounds', message: `${group}.${k} = ${x} is outside ${min}..${max}` });
    }
  };
  check('currencies', proj.currencies, slots(model.canonical.currencies));
  check('stash', proj.stash, slots(model.canonical.stash));
  check('tracks', proj.tracks, slots(model.canonical.tracks), -Infinity);
  for (const it of proj.inventory || []) if (it.qty < 0) out.push({ code: 'bounds', message: `inventory ${it.name} has ${it.qty}` });
  return out;
}

// ---------------------------------------------------------------------------------------------
// Lowering canonical effects into patches

function fill(template, vars) {
  if (typeof template === 'string') {
    const whole = /^\$\{(\w+)\}$/.exec(template);
    if (whole) return vars[whole[1]];
    return template.replace(/\$\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));
  }
  if (Array.isArray(template)) return template.map((x) => fill(x, vars));
  if (template && typeof template === 'object') return Object.fromEntries(Object.entries(template).map(([k, v]) => [k, fill(v, vars)]));
  return template;
}

const asType = (v, as) => (as === 'any' ? v : as === 'bool' ? !!v : as === 'string' ? String(v) : as === 'int' ? Math.trunc(Number(v)) : Number(v));
const idFrom = (seed, n, alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789') => {
  const h = sha256(seed);
  let s = '';
  for (let i = 0; i < n; i++) s += alphabet[parseInt(h.slice(i * 2, i * 2 + 2), 16) % alphabet.length];
  return s;
};

function currentOf(proj, field) {
  const [group, key] = field.split('.');
  if (group === 'experience') return (key && proj.experience?.tracks?.[key] !== undefined ? proj.experience.tracks[key] : proj.experience?.value) ?? 0;
  if (group === 'tracks') return proj.tracks?.[key]?.value ?? 0;
  if (group === 'values') return proj.values?.[key] ?? null;
  return proj[group]?.[key] ?? 0;
}

function writeScalar(sheet, w, value) {
  if (w.pointer) {
    const parts = parsePointer(w.pointer);
    let exists = true; let old;
    try { old = getAt(sheet, parts); } catch { exists = false; }
    const v = asType(value, w.as);
    return exists ? [{ op: 'test', path: w.pointer, value: old }, { op: 'replace', path: w.pointer, value: v }] : [{ op: 'add', path: w.pointer, value: v }];
  }
  if (w.r20) {
    const i = (sheet.attribs || []).findIndex((a) => a?.name === w.r20);
    const v = asType(value, w.as || 'string');
    if (i < 0) return [{ op: 'add', path: '/attribs/-', value: { name: w.r20, current: v, max: '' } }];
    const field = w.field || 'current';
    return [{ op: 'test', path: `/attribs/${i}/name`, value: w.r20 }, { op: 'replace', path: `/attribs/${i}/${field}`, value: v }];
  }
  throw new Error('a scalar write needs pointer or r20');
}

/**
 * The patch operations that make a canonical effect true on a sheet. `seed` makes new ids
 * deterministic (the id of the entry that causes the patch). Throws when the format cannot.
 */
export function lower(model, formatId, raw, effect, seed = '') {
  const fmt = model.formats.find((f) => f.id === formatId) || (() => { throw new Error(`no format ${formatId}`); })();
  const sheet = normalizeSheet(raw);
  const proj = project(model, sheet, fmt.id);
  const W = fmt.write || {};
  // Pre-v10 Foundry exports (`data` for `system`) are read, but only written once re-exported.
  if (sheet !== raw) throw new Error('this sheet is a pre-v10 Foundry export: re-export it before writing to it');
  const prefix = (ops) => ops;
  switch (effect.op) {
    case 'adjust':
    case 'set': {
      const [group, key = ''] = effect.field.split('.');
      const w0 = W[effect.field] || W[group];
      if (!w0) throw new Error(`format ${fmt.id} cannot write ${effect.field}`);
      const w = { ...w0, ...(w0.pointer ? { pointer: w0.pointer.replace('${key}', key) } : {}), ...(w0.r20 ? { r20: w0.r20.replace('${key}', key) } : {}) };
      let value = effect.op === 'set' ? effect.value : Number(currentOf(proj, effect.field)) + effect.delta;
      if (group === 'tracks') {
        // Tracks stop at their bounds (stress cleared below zero is zero); money does not. A track
        // with `overflow` that reaches its max adds 1 to another track and clears (Blades: stress
        // into trauma), as table tracks do (SPEC §12.4).
        const slot = (model.canonical.tracks || []).find((t) => t.id === key) || {};
        const max = slot.max ?? proj.tracks?.[key]?.max ?? Infinity;
        const min = slot.min ?? 0;
        let spill = 0;
        while (slot.overflow && Number.isFinite(max) && value >= max && effect.op === 'adjust') {
          spill += 1;
          value = slot.overflow.rollover ? value - max : min;
        }
        value = Math.max(min, Math.min(max ?? Infinity, value));
        const ops = writeScalar(sheet, w, value);
        if (spill) {
          const into = slot.overflow.into;
          const other = (model.canonical.tracks || []).find((t) => t.id === into) || {};
          const wi = W[`tracks.${into}`];
          if (!wi) throw new Error(`format ${fmt.id} cannot write tracks.${into}, where ${key} overflows`);
          const omax = other.max ?? proj.tracks?.[into]?.max ?? Infinity;
          ops.push(...writeScalar(sheet, wi, Math.max(other.min ?? 0, Math.min(omax ?? Infinity, Number(currentOf(proj, `tracks.${into}`)) + spill))));
        }
        return prefix(ops);
      }
      return prefix(writeScalar(sheet, w, value));
    }
    case 'item.add':
    case 'item.remove': {
      const w = W[effect.op === 'item.add' ? 'inventory.add' : 'inventory.remove'] || W['inventory.add'];
      if (!w) throw new Error(`format ${fmt.id} cannot write inventory`);
      const it = effect.item;
      const vars = { name: it.name || it.id, qty: it.qty, id: it.id, id16: idFrom(`${seed}|${it.id}`, 16), row: `-${idFrom(`${seed}|${it.id}|row`, 19, 'abcdefghijklmnopqrstuvwxyz0123456789')}` };
      const sign = effect.op === 'item.add' ? 1 : -1;
      if (w.array) {
        const arr = getAt(sheet, parsePointer(w.array));
        const matchPath = w.match?.path || 'name';
        const i = arr.findIndex((el) => select(el, matchPath)[0] === (w.match?.by === 'id' ? it.id : vars.name));
        if (i >= 0 && w.qty) {
          const qp = `${w.array}/${i}/${w.qty.split('.').join('/')}`;
          const old = select(arr[i], w.qty)[0];
          const n = Number(old ?? 1) + sign * it.qty;
          if (n < 0) throw new Error(`not enough ${vars.name}`);
          if (n === 0) return prefix([{ op: 'test', path: `${w.array}/${i}/${matchPath.split('.').join('/')}`, value: select(arr[i], matchPath)[0] }, { op: 'remove', path: `${w.array}/${i}` }]);
          return prefix([{ op: 'test', path: `${w.array}/${i}/${matchPath.split('.').join('/')}`, value: select(arr[i], matchPath)[0] }, { op: 'replace', path: qp, value: typeof old === 'string' ? String(n) : n }]);
        }
        if (sign < 0) {
          if (i < 0) throw new Error(`no ${vars.name} to remove`);
          return prefix([{ op: 'test', path: `${w.array}/${i}/${matchPath.split('.').join('/')}`, value: select(arr[i], matchPath)[0] }, { op: 'remove', path: `${w.array}/${i}` }]);
        }
        // Without a quantity field, one element per item.
        const n = w.qty ? 1 : it.qty;
        return prefix(Array.from({ length: n }, (_, k) => ({ op: 'add', path: `${w.array}/-`, value: fill(w.template, { ...vars, id16: idFrom(`${seed}|${it.id}|${k}`, 16) }) })));
      }
      if (w.r20rep) {
        const fields = Object.keys(w.template);
        const nameField = w.match?.field || fields[0];
        const rows = r20rows(sheet, w.r20rep, fields);
        const row = rows.find((r) => r[nameField] === vars.name);
        const attrIndex = (rowid, f) => sheet.attribs.findIndex((a) => a.name === `repeating_${w.r20rep}_${rowid}_${f}`);
        if (row && w.qty) {
          const i = attrIndex(row._row, w.qty);
          const n = Number(row[w.qty] ?? 1) + sign * it.qty;
          if (n < 0) throw new Error(`not enough ${vars.name}`);
          if (i < 0) return [{ op: 'add', path: '/attribs/-', value: { name: `repeating_${w.r20rep}_${row._row}_${w.qty}`, current: String(n), max: '' } }];
          return [{ op: 'test', path: `/attribs/${i}/name`, value: sheet.attribs[i].name }, { op: 'replace', path: `/attribs/${i}/current`, value: String(n) }];
        }
        if (sign < 0) {
          if (!row) throw new Error(`no ${vars.name} to remove`);
          const idx = fields.map((f) => attrIndex(row._row, f)).filter((i) => i >= 0).sort((a, b) => b - a);
          return idx.flatMap((i) => [{ op: 'test', path: `/attribs/${i}/name`, value: sheet.attribs[i].name }, { op: 'remove', path: `/attribs/${i}` }]);
        }
        const n = w.qty ? 1 : it.qty;
        const ops = [];
        for (let k = 0; k < n; k++) {
          const rowid = k ? `${vars.row}${k}` : vars.row;
          for (const [f, t] of Object.entries(w.template)) ops.push({ op: 'add', path: '/attribs/-', value: { name: `repeating_${w.r20rep}_${rowid}_${f}`, current: String(fill(t, vars)), max: '' } });
        }
        return ops;
      }
      throw new Error('an inventory write needs array or r20rep');
    }
    case 'condition.add':
    case 'condition.remove': {
      // A condition kept as its own flag (a checkbox, a Roll20 attribute) is written there.
      const flag = W[`conditions.${effect.condition}`];
      if (flag && (flag.pointer || flag.r20)) {
        const on = effect.op === 'condition.add';
        const v = flag.as === 'string' || (flag.r20 && !flag.as) ? (on ? 'on' : '0') : flag.as === 'int' || flag.as === 'number' ? (on ? 1 : 0) : on;
        return prefix(writeScalar(sheet, { ...flag, as: 'any' }, v));
      }
      const w = W[effect.op === 'condition.add' ? 'conditions.add' : 'conditions.remove'];
      if (!w) throw new Error(`format ${fmt.id} cannot write conditions`);
      if (w.pointer || w.r20) return prefix(writeScalar(sheet, w, effect.op === 'condition.add' ? (w.as === 'string' ? 'on' : 1) : (w.as === 'string' ? '0' : 0)));
      const arr = getAt(sheet, parsePointer(w.array));
      const i = arr.findIndex((el) => (typeof el === 'string' ? el : el?.id ?? el?.name) === effect.condition);
      if (effect.op === 'condition.add') return i >= 0 ? [] : prefix([{ op: 'add', path: `${w.array}/-`, value: fill(w.template || '${id}', { id: effect.condition, label: effect.label || effect.condition }) }]);
      return i < 0 ? [] : prefix([{ op: 'remove', path: `${w.array}/${i}` }]);
    }
    default:
      throw new Error(`${effect.op} is not an effect on a sheet`);
  }
}

/** The patch bodies that write a list of effects to the characters they target. */
export function lowerEffects(model, sheets, effects, seed) {
  const byChar = new Map();
  effects.forEach((e, i) => {
    const cid = e.target?.character;
    if (!cid || !['adjust', 'set', 'item.add', 'item.remove', 'condition.add', 'condition.remove'].includes(e.op)) return;
    if (e.field && !/^(currencies|stash|tracks|experience|values)/.test(e.field)) return;
    const s = sheets[cid];
    if (!s) throw new Error(`no sheet for ${cid}`);
    let entry = byChar.get(cid);
    if (!entry) { entry = { character: cid, format: s.format, base: { rev: s.rev }, ops: [], sheet: s.data }; byChar.set(cid, entry); }
    const ops = lower(model, s.format, entry.sheet, e, `${seed}|${i}`);
    entry.sheet = applyPatch(entry.sheet, ops);
    entry.ops.push(...ops);
  });
  return [...byChar.values()].filter((b) => b.ops.length).map(({ sheet, ...b }) => b);
}
