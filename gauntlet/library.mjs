// The Persistent Intelligence Library: plain JSON files on disk, one per entry.
//
//   library/<name>/projects/<project>/<kind>/<id>.json   project-scoped (the default)
//   library/<name>/shared/<kind>/<id>.json               promoted: validated and reusable
//   library/<name>/archive/<project>/...                  the full history, kept out of every prompt
//
// <name> is GAUNTLET_LIBRARY (default "default"), so a run, a test or a
// comparison each gets a library of its own, and every write stays under the
// one tree the network files declare in their `may` ("../library").
//
// A write names its entry by id, so writing the same entry twice leaves one
// file: that is what makes the neurons that write here safe to mark `effect`.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const KINDS = ['knowledge', 'strategies', 'lessons', 'evidence', 'capabilities'];
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'library');

export function home(name = process.env.GAUNTLET_LIBRARY || 'default') {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) throw new Error(`GAUNTLET_LIBRARY must be a plain name, got ${JSON.stringify(name)}`);
  return join(ROOT, name);
}

const safe = (s) => String(s).toLowerCase().replace(/[^a-z0-9@.-]+/g, '-');
const scopeDir = (scope, project) => (scope === 'shared' ? join(home(), 'shared') : join(home(), 'projects', safe(project)));

function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, file);
}

/** Writes one entry: { kind, id, ...fields }. Project scope unless scope is 'shared'. */
export function put(entry, { project, scope = 'project' }) {
  if (!KINDS.includes(entry.kind)) throw new Error(`no library kind ${entry.kind}`);
  const file = join(scopeDir(scope, project), entry.kind, `${safe(entry.id)}.json`);
  writeJson(file, { ...entry, scope, ...(scope === 'project' && { project }) });
  return file;
}

function readKind(dir, kind) {
  const d = join(dir, kind);
  if (!existsSync(d)) return [];
  return readdirSync(d)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => JSON.parse(readFileSync(join(d, f), 'utf8')));
}

/** Every entry a project can see: its own, then the shared ones it does not already hold (a promoted entry is seen once). */
export function all(project, kinds = KINDS) {
  return kinds.flatMap((k) => {
    const own = readKind(scopeDir('project', project), k);
    const ids = new Set(own.map((e) => e.id));
    return [...own, ...readKind(scopeDir('shared'), k).filter((e) => !ids.has(e.id))];
  });
}

/** Copies a project entry to the shared scope. */
export function promote(entry) {
  const { project, scope, ...rest } = entry;
  return put({ ...rest, promotedFrom: project }, { scope: 'shared' });
}

/** Keeps something whole, out of every prompt: an attention artefact. */
export function archive(project, name, value) {
  const file = join(home(), 'archive', safe(project), `${safe(name)}.json`);
  writeJson(file, value);
  return file;
}

/** The text an entry is searched by. */
export function text(e) {
  return [e.kind, e.id, e.name, e.title, e.summary, e.lesson, e.description, ...(e.tags ?? [])].filter(Boolean).join(' ');
}
