// The one way this repo calls the agent-neuron engine. It holds no engine:
// the binary is NEURON_ENGINE, or `neuron-engine` on PATH (`cargo install
// --path rust-engine --locked` in agent-neuron), or the release build in a
// sibling ../agent-neuron checkout. ENGINE names the agent-neuron commit this
// repo was last proven against; a different engine is a warning, not a refusal.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { delimiter, dirname, join, resolve } from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const GAUNTLET = join(ROOT, 'gauntlet', 'gauntlet.network.json');
export const NETWORKS = ['gauntlet', 'task', 'attend'].map((n) => join(ROOT, 'gauntlet', `${n}.network.json`));
const PIN = join(ROOT, 'ENGINE');

export function engine() {
  let bin = process.env.NEURON_ENGINE;
  if (!bin) {
    bin = (process.env.PATH || '').split(delimiter).map((d) => d && join(d, 'neuron-engine')).find((p) => p && existsSync(p));
  }
  bin ??= resolve(ROOT, '../agent-neuron/rust-engine/target/release/neuron-engine');
  if (!existsSync(bin)) throw new Error(`No engine at ${bin}. Install it from agent-neuron (cargo install --path rust-engine --locked) or set NEURON_ENGINE.`);
  return bin;
}

/** The commit `neuron-engine --version` names, or null. */
export function engineCommit() {
  const out = spawnSync(engine(), ['--version'], { encoding: 'utf8' });
  const words = out.status === 0 ? out.stdout.trim().split(' ') : [];
  return words.length === 3 && words[0] === 'neuron-engine' ? words[2] : null;
}

export function pinned() {
  if (!existsSync(PIN)) return null;
  return readFileSync(PIN, 'utf8').split('\n').find((l) => l.trim() && !l.startsWith('#'))?.trim() ?? null;
}

export function pin() {
  const have = engineCommit();
  if (!have || have.endsWith('-dirty')) throw new Error(`not pinning: the engine reports ${have ?? 'no version'}`);
  writeFileSync(PIN, `# The agent-neuron commit this repo was last proven against (npm run pin writes it).\n${have}\n`);
  return have;
}

export function warnOnMismatch(say = console.error) {
  const want = pinned();
  const have = engineCommit();
  if (want && have && have !== want) say(`warning: engine is ${have.slice(0, 7)}, ENGINE wants ${want.slice(0, 7)} (npm run check, then npm run pin)`);
}

/** The engine's check of a file: { ok, out }. */
export function check(file) {
  const r = spawnSync(engine(), ['check', file], { encoding: 'utf8' });
  return { ok: r.status === 0, out: `${r.stdout}${r.stderr}`.trim() };
}

/** One request to the run's desk (the page for `human` neurons), as its owner. */
function desk(url, method, route, body) {
  const u = new URL(url);
  const text = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((done, fail) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: u.port,
        path: route,
        method,
        headers: {
          host: `127.0.0.1:${u.port}`,
          'x-desk-token': u.searchParams.get('token') ?? '',
          connection: 'close',
          ...(text !== undefined && { origin: `http://127.0.0.1:${u.port}`, 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) }),
        },
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (raw += c));
        res.on('end', () => done({ status: res.statusCode, json: raw ? JSON.parse(raw) : null }));
      },
    );
    req.on('error', fail);
    if (text !== undefined) req.write(text);
    req.end();
  });
}

/**
 * Runs goals through the gauntlet: `goals` is [goal, ...], one trace each.
 * `library` names the library (library/<name>); `llm` is 'standin' or 'claude'.
 * With `person` (desk item => option id, or null to leave it) the run answers
 * its own desk as its owner, which is how the tests stand in for the operator;
 * without it the desk's address goes to `onDesk` for a person to open.
 * Resolves to { code, result, dir, ms }: result is the engine's --result.
 */
export function runGauntlet(goals, { dir, library = 'default', llm = 'standin', confine = false, person, onDesk = () => {}, onLog = () => {} } = {}) {
  mkdirSync(dir, { recursive: true });
  // The library tree must exist before a confined run: the sandbox resolves `may` paths when it plants.
  mkdirSync(join(ROOT, 'library'), { recursive: true });
  const extra = [];
  if (confine) {
    const file = join(dir, 'confine.json');
    writeFileSync(file, JSON.stringify({ version: 0, tools: [toolsTree()] }));
    extra.push('--confine', file);
  }
  const inputsFile = join(dir, 'inputs.jsonl');
  writeFileSync(inputsFile, goals.map((payload) => JSON.stringify({ at: 0, source: 'goal', payload })).join('\n') + '\n');
  const resultFile = join(dir, 'result.json');
  const started = Date.now();
  const child = spawn(engine(), ['run', GAUNTLET, '--inputs', inputsFile, '--trace', join(dir, 'trace.json'), '--stream', join(dir, 'stream.jsonl'), '--result', resultFile, ...extra], {
    cwd: dirname(GAUNTLET),
    stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...process.env, GAUNTLET_LIBRARY: library, GAUNTLET_LLM: llm === 'claude' ? 'claude' : '' },
  });
  let over = false;
  const answered = new Set();
  async function play(url) {
    while (!over) {
      const s = await desk(url, 'GET', '/state').catch(() => null);
      const item = s?.json?.items?.find((i) => i.status === 'waiting' && !answered.has(i.id));
      if (!item) {
        await new Promise((r) => setTimeout(r, 50));
        continue;
      }
      answered.add(item.id);
      const option = person(item);
      if (option) await desk(url, 'POST', '/answer', { item: item.id, kind: 'choose', option });
    }
  }
  readline.createInterface({ input: child.stderr }).on('line', (line) => {
    if (line.startsWith('desk: ')) {
      const url = line.slice(6).trim();
      onDesk(url);
      if (person) play(url);
    } else onLog(line);
  });
  return new Promise((done) =>
    child.on('close', (code) => {
      over = true;
      done({ code, dir, ms: Date.now() - started, result: existsSync(resultFile) ? JSON.parse(readFileSync(resultFile, 'utf8')) : null });
    }),
  );
}

/**
 * The tree node is installed in, which a confined program may read (rust-engine/README.md,
 * Confinement): the parent of the bin directory `node` is found in on PATH, so /opt/homebrew for
 * Homebrew, /usr/local for the installer, ~/.nvm/versions/node/<v> for nvm. GAUNTLET_TOOLS overrides it.
 */
export function toolsTree() {
  if (process.env.GAUNTLET_TOOLS) return resolve(process.env.GAUNTLET_TOOLS);
  const bin = (process.env.PATH || '').split(delimiter).find((d) => d && existsSync(join(d, 'node')));
  return resolve(bin ?? dirname(process.execPath), '..');
}

/** Each project's outcome (learn's answer) in a result, by project. */
export function outcomes(result) {
  const out = {};
  for (const t of result?.traces ?? []) for (const a of t.answers) out[a.payload.project] = a.payload;
  return out;
}

export function readGoal(file) {
  return JSON.parse(readFileSync(resolve(file), 'utf8'));
}

export function writeJson(file, v) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, JSON.stringify(v, null, 2));
  renameSync(`${file}.tmp`, file);
}
