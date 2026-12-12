// Loading this repository's schemas and models from disk (Node only; a browser fetches the same
// files and calls the same constructors).
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Validator } from './schema.js';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));

/** A Validator holding every schema under schemas/. */
export function loadValidator(root = ROOT) {
  const v = new Validator();
  const walk = (dir) => {
    for (const f of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, f.name);
      if (f.isDirectory()) walk(p);
      else if (f.name.endsWith('.schema.json')) v.add(readJson(p));
    }
  };
  walk(join(root, 'schemas'));
  return v;
}

export const SCHEMA = (name) => `https://openfantasymap.github.io/table-protocol/schemas/${name}.schema.json`;

/** A model and its holding packages (rules text loaded): { model, packages: { id: pkg } }. */
export function loadModel(id, root = ROOT) {
  const dir = join(root, 'models', id);
  const model = readJson(join(dir, 'model.json'));
  const packages = {};
  const hdir = join(dir, 'holdings');
  if (existsSync(hdir)) {
    for (const f of readdirSync(hdir).filter((x) => x.endsWith('.json'))) {
      const pkg = readJson(join(hdir, f));
      if (pkg.rules) pkg.rulesText = readFileSync(join(hdir, pkg.rules), 'utf8');
      packages[pkg.id] = pkg;
    }
  }
  return { model, packages, dir };
}

/** Every model folder under models/. */
export const modelIds = (root = ROOT) => readdirSync(join(root, 'models'), { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(join(root, 'models', d.name, 'model.json'))).map((d) => d.name).sort();

/** A model's sample sheets: [{ file, sheet, expected? }] from models/<id>/samples/. */
export function samples(id, root = ROOT) {
  const dir = join(root, 'models', id, 'samples');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.json') && !f.endsWith('.projection.json')).sort().map((f) => {
    const exp = join(dir, f.replace(/\.json$/, '.projection.json'));
    return { file: f, sheet: readJson(join(dir, f)), expected: existsSync(exp) ? readJson(exp) : undefined };
  });
}
