// Projections: the canonical fields of a character (name, level, currencies, stash, inventory,
// tracks, conditions, experience, relationships), read from a raw sheet in its own format
// (a Foundry actor, a Roll20 character, AOTM's own JSON) by the rules of its system model.
// SPEC.md, "Projection rules", defines the path language and the rules; this is the reference.

// ---------------------------------------------------------------------------------------------
// Paths: `a.b.c`, `items[]` (every element), `items[?type=class]` (elements whose field equals a
// value), `items[2]`, `*` (every member of an object). A path gives a list of matches.

const SEG = /^([^[\]]*)((?:\[[^\]]*\])*)$/;

export function parsePath(path) {
  const parts = [];
  let depth = 0; let cur = '';
  for (const ch of path) {
    if (ch === '[') depth++;
    if (ch === ']') depth--;
    if (ch === '.' && depth === 0) { parts.push(cur); cur = ''; } else cur += ch;
  }
  parts.push(cur);
  return parts.map((p) => {
    const m = SEG.exec(p);
    if (!m) throw new Error(`bad path segment "${p}" in ${path}`);
    const filters = [...m[2].matchAll(/\[([^\]]*)\]/g)].map((x) => x[1]);
    return { key: m[1], filters };
  });
}

const cache = new Map();
function compiled(path) {
  let c = cache.get(path);
  if (!c) { c = parsePath(path); cache.set(path, c); }
  return c;
}

/** Every value at `path` in `doc`. */
export function select(doc, path) {
  let cur = [doc];
  for (const { key, filters } of compiled(path)) {
    const next = [];
    for (const v of cur) {
      if (v == null || typeof v !== 'object') continue;
      if (key === '*') next.push(...Object.values(v));
      else if (key !== '') { if (Object.prototype.hasOwnProperty.call(v, key)) next.push(v[key]); } else next.push(v);
    }
    cur = next;
    for (const f of filters) {
      const out = [];
      for (const v of cur) {
        if (!Array.isArray(v)) continue;
        if (f === '') out.push(...v);
        else if (/^\d+$/.test(f)) { if (v[Number(f)] !== undefined) out.push(v[Number(f)]); } else if (f.startsWith('?')) {
          const eq = f.indexOf('=');
          const k = f.slice(1, eq);
          const want = f.slice(eq + 1);
          for (const x of v) if (x && typeof x === 'object' && String(select(x, k)[0]) === want) out.push(x);
        } else throw new Error(`bad filter [${f}]`);
      }
      cur = out;
    }
  }
  return cur;
}

// ---------------------------------------------------------------------------------------------
// Roll20: a character as the API and its exports give it, `attribs: [{name, current, max}]`.

function r20attr(sheet, name) {
  return (sheet.attribs || []).find((a) => a && a.name === name);
}

function r20value(sheet, name, field = 'current') {
  const a = r20attr(sheet, name);
  if (field === 'max') {
    if (a && a.max !== undefined && a.max !== '') return a.max;
    const m = r20attr(sheet, `${name}_max`);
    return m ? m.current : undefined;
  }
  return a ? a.current : undefined;
}

/** Rows of a repeating section, as { rowid: { field: current } }, for the fields named. */
export function r20rows(sheet, section, fields) {
  const prefix = `repeating_${section}_`;
  const rows = new Map();
  for (const a of sheet.attribs || []) {
    if (!a || typeof a.name !== 'string' || !a.name.startsWith(prefix)) continue;
    const rest = a.name.slice(prefix.length);
    // Row ids may hold underscores, so match the known field names from the end.
    const f = fields.filter((x) => rest.endsWith(`_${x}`)).sort((x, y) => y.length - x.length)[0];
    if (!f) continue;
    const rowid = rest.slice(0, rest.length - f.length - 1);
    if (!rows.has(rowid)) rows.set(rowid, { _row: rowid });
    rows.get(rowid)[f] = a.current;
  }
  return [...rows.values()];
}

// ---------------------------------------------------------------------------------------------
// Rules

function convert(v, as) {
  if (v === undefined) return undefined;
  switch (as) {
    case 'int': {
      if (v === null || v === '') return null;
      if (Array.isArray(v)) v = v[0];
      const n = typeof v === 'number' ? Math.trunc(v) : parseInt(String(v), 10);
      return Number.isNaN(n) ? null : n;
    }
    case 'number': {
      if (v === null || v === '') return null;
      if (Array.isArray(v)) v = v[0];
      const n = Number(v);
      return Number.isNaN(n) ? null : n;
    }
    case 'string': return v === null ? null : String(v);
    case 'bool': return v === true || v === 1 || v === '1' || v === 'on' || v === 'true';
    case 'list': return Array.isArray(v) ? v : v == null ? [] : [v];
    default: return v;
  }
}

/** Evaluates a projection rule against `doc` (`sheet` is the whole sheet, for Roll20 lookups). */
export function evalRule(rule, doc, sheet = doc) {
  let v;
  if ('const' in rule) v = rule.const;
  else if (rule.path === '') v = doc;
  else if (rule.path !== undefined) {
    const all = select(doc, rule.path);
    v = rule.all ? all.flat() : all[0];
  } else if (rule.first) {
    v = undefined;
    for (const r of rule.first) {
      const x = evalRule(r, doc, sheet);
      if (x !== undefined && x !== null && x !== '' && !(Array.isArray(x) && !x.length)) { v = x; break; }
    }
  } else if (rule.sum) {
    let total = 0; let any = false;
    for (const r of rule.sum) {
      const x = evalRule(r, doc, sheet);
      for (const y of Array.isArray(x) ? x : [x]) {
        const n = Number(Array.isArray(y) ? y[0] : y);
        if (y !== undefined && y !== null && y !== '' && !Number.isNaN(n)) { total += n; any = true; }
      }
    }
    v = any ? total : undefined;
  } else if (rule.concat) {
    v = rule.concat.flatMap((r) => convert(evalRule(r, doc, sheet), 'list'));
  } else if (rule.each !== undefined) {
    v = select(doc, rule.each).map((el) => mapObject(rule.map || {}, el, sheet));
  } else if (rule.r20rep !== undefined) {
    const fields = Object.values(rule.map || {}).map((r) => r.r20f).filter(Boolean);
    v = r20rows(sheet, rule.r20rep, fields).map((row) => mapObject(rule.map || {}, row, sheet));
  } else if (rule.r20f !== undefined) {
    v = doc[rule.r20f];
  } else if (rule.r20 !== undefined) {
    v = r20value(sheet, rule.r20, rule.field);
  } else if (rule.keysWhere !== undefined) {
    const o = select(doc, rule.keysWhere)[0];
    const want = 'equals' in rule ? rule.equals : true;
    v = o && typeof o === 'object' ? Object.keys(o).filter((k) => convert(o[k], 'bool') === convert(want, 'bool')) : [];
  } else if (rule.r20keys !== undefined) {
    v = rule.r20keys.filter((n) => convert(r20value(sheet, n), 'bool')).map((n) => n.replace(rule.strip || '', ''));
  } else if (rule.count !== undefined) {
    v = select(doc, rule.count).length;
  } else if (rule.nonEmpty) {
    v = [];
    for (const spec of rule.nonEmpty) {
      const [id, p] = spec.includes('=') ? spec.split('=') : [spec, spec];
      const x = p.startsWith('r20:') ? r20value(sheet, p.slice(4)) : select(doc, p)[0];
      if (x !== undefined && x !== null && String(x).trim() !== '' && x !== false && x !== '0') v.push({ id, label: x === true ? null : String(x) });
    }
  } else throw new Error(`a projection rule needs one of path, first, sum, concat, each, r20, r20rep, keysWhere, count, nonEmpty, const: ${JSON.stringify(rule)}`);
  if (rule.lookup && v !== undefined && v !== null) {
    const look = (x) => (Object.prototype.hasOwnProperty.call(rule.lookup, String(x)) ? rule.lookup[String(x)] : rule.lookup['*'] ?? x);
    v = Array.isArray(v) ? v.map(look) : look(v);
  }
  if (rule.prefix && v !== undefined && v !== null) v = Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? rule.prefix + x : x)) : typeof v === 'string' ? rule.prefix + v : v;
  if (rule.as) v = convert(v, rule.as);
  if ((v === undefined || v === null) && 'default' in rule) v = rule.default;
  return v;
}

function mapObject(map, el, sheet) {
  const out = {};
  for (const [k, r] of Object.entries(map)) out[k] = evalRule(r, el, sheet);
  return out;
}

// ---------------------------------------------------------------------------------------------
// Formats and projections

/** Whether a sheet is in a format (its `detect` rule). */
export function detects(detect, sheet) {
  if (!detect) return false;
  if (detect.all) return detect.all.every((d) => detects(d, sheet));
  if (detect.any) return detect.any.some((d) => detects(d, sheet));
  if (detect.r20has) return Array.isArray(sheet.attribs) && detect.r20has.every((n) => r20attr(sheet, n));
  if (detect.path !== undefined) {
    const v = select(sheet, detect.path)[0];
    if ('equals' in detect) return v === detect.equals;
    if (detect.in) return detect.in.includes(v);
    return v !== undefined;
  }
  return false;
}

/** The format of a raw sheet among a model's formats, or null. */
export function detectFormat(model, sheet) {
  // `data` instead of `system`: a Foundry export from before v10 (the same keys inside).
  for (const f of model.formats) if (detects(f.detect, sheet)) return f;
  return null;
}

/** Foundry exports from before v10 keep the system data in `data`; read them as `system`. */
export function normalizeSheet(sheet) {
  if (sheet && sheet.system === undefined && sheet.data && typeof sheet.data === 'object' && sheet._stats === undefined && sheet.flags?.exportSource) {
    return { ...sheet, system: sheet.data };
  }
  return sheet;
}

const num = (x) => (x === undefined ? null : x);

/** The projection of a raw sheet: canonical fields, as schemas/projection.schema.json. */
export function project(model, raw, formatId = null) {
  const sheet = normalizeSheet(raw);
  const fmt = formatId ? model.formats.find((f) => f.id === formatId) : detectFormat(model, sheet);
  if (!fmt) throw new Error(`no format of model ${model.id} reads this sheet`);
  const p = fmt.project;
  const ev = (r) => (r ? evalRule(r, sheet) : undefined);
  const out = { model: model.id, format: fmt.id, name: String(ev(p.name) ?? '') };
  if (p.role) out.role = ev(p.role) ?? null;
  if (p.level || model.canonical.level) {
    const lv = ev(p.level);
    out.level = { kind: model.canonical.level.kind, value: lv === undefined ? null : lv };
  }
  if (p.currencies) out.currencies = Object.fromEntries(Object.entries(p.currencies).map(([k, r]) => [k, num(ev(r))]));
  if (p.stash) out.stash = Object.fromEntries(Object.entries(p.stash).map(([k, r]) => [k, num(ev(r))]));
  if (p.inventory) {
    out.inventory = (ev(p.inventory) || []).filter((x) => x && x.name).map((x) => ({
      id: x.id == null ? null : String(x.id),
      name: String(x.name),
      qty: x.qty == null || x.qty === '' || Number.isNaN(Number(x.qty)) ? 1 : Number(x.qty),
      kind: x.kind == null ? null : String(x.kind),
    }));
  }
  if (p.tracks) {
    out.tracks = {};
    for (const [k, t] of Object.entries(p.tracks)) out.tracks[k] = { value: num(ev(t.value)), ...(t.max ? { max: num(ev(t.max)) } : {}) };
  }
  if (p.conditions) {
    out.conditions = convert(ev(p.conditions), 'list').flat().filter((c) => c !== null && c !== undefined && c !== '' && !(typeof c === 'object' && 'label' in c && (c.label === '' || c.label === null) && c.value === undefined && c.keepEmpty !== true)).map((c) => (typeof c === 'object' ? { id: String(c.id), ...(c.label !== undefined ? { label: c.label === null ? null : String(c.label) } : {}), ...(c.value !== undefined ? { value: c.value } : {}) } : { id: String(c) }));
  }
  if (p.experience) {
    out.experience = {};
    if (p.experience.value) out.experience.value = num(ev(p.experience.value));
    if (p.experience.max) out.experience.max = num(ev(p.experience.max));
    if (p.experience.tracks) out.experience.tracks = Object.fromEntries(Object.entries(p.experience.tracks).map(([k, r]) => [k, num(ev(r))]));
  }
  if (p.values) out.values = Object.fromEntries(Object.entries(p.values).map(([k, r]) => [k, num(ev(r))]));
  if (p.relationships) {
    out.relationships = (ev(p.relationships) || []).filter((x) => x && x.name).map((x) => ({
      name: String(x.name),
      stance: ['friend', 'rival', 'ally', 'enemy', 'contact', 'other'].includes(x.stance) ? x.stance : x.stance == null ? null : 'other',
      note: x.note == null || x.note === '' ? null : String(x.note),
    }));
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Visibility

export const DEFAULT_VISIBILITY = {
  name: 'public', role: 'table', level: 'table', tracks: 'table', conditions: 'table',
  currencies: 'own', stash: 'own', inventory: 'own', experience: 'own', relationships: 'own',
};

/**
 * What of a projection a reader may see. `who`: { role, own } where `own` is true when the
 * reader plays this character. The master sees everything; observers only `public` fields.
 */
export function visibleProjection(model, proj, who) {
  if (who.role === 'master' || who.role === 'aotm' || who.own) return proj;
  const vis = { ...DEFAULT_VISIBILITY, ...(model.canonical.visibility || {}) };
  const out = { model: proj.model, format: proj.format, name: proj.name };
  for (const [k, v] of Object.entries(proj)) {
    if (k in out) continue;
    const level = vis[k] || 'own';
    if (level === 'public' || (level === 'table' && (who.role === 'player' || who.role === 'holding'))) out[k] = v;
  }
  return out;
}
