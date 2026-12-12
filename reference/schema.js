// A small JSON Schema validator (the draft 2020-12 keywords this repository's schemas use), so
// the reference library needs no dependency. Unknown keywords are ignored, as the draft allows
// for annotations; every keyword the schemas in schemas/ use is implemented here and covered by
// test/schema.test.mjs.
//
//   const v = new Validator();
//   v.add(schemaObject);                        // each with an absolute $id
//   const errors = v.validate('https://.../envelope.schema.json', value);   // [] when valid

const TYPES = {
  null: (x) => x === null,
  boolean: (x) => typeof x === 'boolean',
  object: (x) => typeof x === 'object' && x !== null && !Array.isArray(x),
  array: (x) => Array.isArray(x),
  number: (x) => typeof x === 'number' && Number.isFinite(x),
  integer: (x) => Number.isInteger(x),
  string: (x) => typeof x === 'string',
};

const FORMATS = {
  'date-time': (s) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(s) && !Number.isNaN(Date.parse(s)),
  uri: (s) => /^[a-z][a-z0-9+.-]*:[^\s]*$/i.test(s),
  'uri-reference': (s) => !/\s/.test(s),
};

function equal(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === b.length && a.every((x, i) => equal(x, b[i]));
  const ka = Object.keys(a); const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && equal(a[k], b[k]));
}

/** Resolves `ref` against `base` (absolute URIs; relative paths; fragments). */
function resolve(base, ref) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(ref)) return ref;
  const [b] = base.split('#');
  if (ref.startsWith('#')) return b + ref;
  const dir = b.slice(0, b.lastIndexOf('/') + 1);
  const parts = (dir + ref).split('/');
  const out = [];
  for (const p of parts) {
    if (p === '..') out.pop();
    else if (p !== '.') out.push(p);
  }
  return out.join('/');
}

function pointer(doc, frag) {
  if (!frag || frag === '/') return doc;
  let cur = doc;
  for (const raw of frag.replace(/^\//, '').split('/')) {
    const k = decodeURIComponent(raw).replace(/~1/g, '/').replace(/~0/g, '~');
    if (cur == null || !(k in cur)) return undefined;
    cur = cur[k];
  }
  return cur;
}

export class Validator {
  constructor() { this.docs = new Map(); }

  /** Adds a schema document (it must have an absolute $id). */
  add(schema) {
    if (!schema.$id) throw new Error('schema without $id');
    this.docs.set(schema.$id.split('#')[0], schema);
    return this;
  }

  has(id) { return this.docs.has(id.split('#')[0]); }

  /** The schema at an absolute reference (with an optional #/pointer). */
  lookup(ref) {
    const [uri, frag = ''] = ref.split('#');
    const doc = this.docs.get(uri);
    if (!doc) throw new Error(`no schema ${uri}`);
    const s = pointer(doc, frag);
    if (s === undefined) throw new Error(`no ${frag} in ${uri}`);
    return { schema: s, base: uri };
  }

  /** Validates `value` against the schema `id`; returns a list of { path, message }. */
  validate(id, value) {
    const { schema, base } = this.lookup(id);
    const errors = [];
    this._check(schema, value, '', base, errors);
    return errors;
  }

  /** Throws a readable error unless valid. */
  assert(id, value, what = 'value') {
    const errors = this.validate(id, value);
    if (errors.length) {
      const e = new Error(`${what} is not valid: ${errors.slice(0, 5).map((x) => `${x.path || '/'} ${x.message}`).join('; ')}`);
      e.errors = errors;
      throw e;
    }
  }

  _check(s, v, path, base, errors) {
    if (s === true) return;
    if (s === false) { errors.push({ path, message: 'is not allowed' }); return; }
    if (s.$id && /^[a-z]+:/i.test(s.$id)) base = s.$id.split('#')[0];
    const err = (message) => errors.push({ path, message });

    if (s.$ref) {
      const target = resolve(base, s.$ref);
      const { schema, base: b } = this.lookup(target);
      this._check(schema, v, path, b, errors);
    }
    if (s.type !== undefined) {
      const types = Array.isArray(s.type) ? s.type : [s.type];
      if (!types.some((t) => TYPES[t](v))) { err(`must be ${types.join(' or ')}`); return; }
    }
    if (s.const !== undefined && !equal(s.const, v)) err(`must be ${JSON.stringify(s.const)}`);
    if (s.enum && !s.enum.some((x) => equal(x, v))) err(`must be one of ${s.enum.map((x) => JSON.stringify(x)).join(', ')}`);

    if (typeof v === 'string') {
      const n = [...v].length;
      if (s.minLength !== undefined && n < s.minLength) err(`must have at least ${s.minLength} characters`);
      if (s.maxLength !== undefined && n > s.maxLength) err(`must have at most ${s.maxLength} characters`);
      if (s.pattern && !new RegExp(s.pattern, 'u').test(v)) err(`must match ${s.pattern}`);
      if (s.format && FORMATS[s.format] && !FORMATS[s.format](v)) err(`must be a ${s.format}`);
    }
    if (typeof v === 'number') {
      if (s.minimum !== undefined && v < s.minimum) err(`must be at least ${s.minimum}`);
      if (s.maximum !== undefined && v > s.maximum) err(`must be at most ${s.maximum}`);
      if (s.exclusiveMinimum !== undefined && v <= s.exclusiveMinimum) err(`must be more than ${s.exclusiveMinimum}`);
      if (s.exclusiveMaximum !== undefined && v >= s.exclusiveMaximum) err(`must be less than ${s.exclusiveMaximum}`);
    }
    if (Array.isArray(v)) {
      if (s.minItems !== undefined && v.length < s.minItems) err(`must have at least ${s.minItems} items`);
      if (s.maxItems !== undefined && v.length > s.maxItems) err(`must have at most ${s.maxItems} items`);
      if (s.uniqueItems && v.some((x, i) => v.findIndex((y) => equal(x, y)) !== i)) err('must have unique items');
      const pre = s.prefixItems || [];
      pre.forEach((ps, i) => { if (i < v.length) this._check(ps, v[i], `${path}/${i}`, base, errors); });
      if (s.items !== undefined) for (let i = pre.length; i < v.length; i++) this._check(s.items, v[i], `${path}/${i}`, base, errors);
      if (s.contains !== undefined && !v.some((x) => this._ok(s.contains, x, base))) err('must contain a matching item');
    }
    if (TYPES.object(v)) {
      const keys = Object.keys(v);
      if (s.minProperties !== undefined && keys.length < s.minProperties) err(`must have at least ${s.minProperties} members`);
      if (s.maxProperties !== undefined && keys.length > s.maxProperties) err(`must have at most ${s.maxProperties} members`);
      for (const r of s.required || []) if (!(r in v)) err(`must have ${r}`);
      for (const [k, deps] of Object.entries(s.dependentRequired || {})) if (k in v) for (const d of deps) if (!(d in v)) err(`must have ${d} with ${k}`);
      const props = s.properties || {};
      const pats = Object.entries(s.patternProperties || {}).map(([p, ps]) => [new RegExp(p, 'u'), ps]);
      for (const k of keys) {
        const sub = `${path}/${k.replace(/~/g, '~0').replace(/\//g, '~1')}`;
        let known = false;
        if (k in props) { known = true; this._check(props[k], v[k], sub, base, errors); }
        for (const [re, ps] of pats) if (re.test(k)) { known = true; this._check(ps, v[k], sub, base, errors); }
        if (!known && s.additionalProperties !== undefined) {
          if (s.additionalProperties === false) errors.push({ path: sub, message: 'is not allowed here' });
          else this._check(s.additionalProperties, v[k], sub, base, errors);
        }
        if (s.propertyNames !== undefined) this._check(s.propertyNames, k, sub, base, errors);
      }
    }
    if (s.allOf) for (const x of s.allOf) this._check(x, v, path, base, errors);
    if (s.anyOf && !s.anyOf.some((x) => this._ok(x, v, base))) err('must match one of the alternatives');
    if (s.oneOf) {
      const n = s.oneOf.filter((x) => this._ok(x, v, base)).length;
      if (n !== 1) {
        if (n === 0) {
          // Report the closest alternative's errors, which is what a reader needs.
          let best = null;
          for (const x of s.oneOf) {
            const e = [];
            this._check(x, v, path, base, e);
            if (!best || e.length < best.length) best = e;
          }
          errors.push(...(best || []));
          if (!best?.length) err('must match exactly one alternative');
        } else err(`matches ${n} alternatives, must match exactly one`);
      }
    }
    if (s.not !== undefined && this._ok(s.not, v, base)) err('must not match');
    if (s.if !== undefined) {
      if (this._ok(s.if, v, base)) { if (s.then !== undefined) this._check(s.then, v, path, base, errors); } else if (s.else !== undefined) this._check(s.else, v, path, base, errors);
    }
  }

  _ok(s, v, base) {
    const e = [];
    this._check(s, v, '', base, e);
    return e.length === 0;
  }
}

/** The base URI of this repository's schemas. */
export const SCHEMA_BASE = 'https://openfantasymap.github.io/table-protocol/schemas/';
