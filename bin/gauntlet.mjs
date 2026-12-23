#!/usr/bin/env node
// npm run gauntlet -- <goal.json> [--library <name>] [--claude] [--confine]
//     runs one goal through the gauntlet, with the library library/<name>
//     (default "default", kept between runs). A failed task asks the operator
//     on the desk, whose address is printed. --claude makes every inference a
//     Claude Code call (GAUNTLET_MODEL, default claude-haiku-5-5) instead of the stand-in.
//     --confine holds every program to its neuron's `may` (macOS only).
// npm run compare -- [--from projects/text-kit.json] [--to projects/blog-index.json] [--claude]
//     Learn across projects: runs --to with an empty library (fresh), then
//     --from, then --to again with only what --from promoted (transferred),
//     and prints quality, time, tokens and reuse for the two runs of --to.
// npm run pin
//     writes the engine's commit to ENGINE
import { cpSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, outcomes, pin, readGoal, runGauntlet, warnOnMismatch, writeJson } from '../lib/engine.mjs';

const [cmd, ...rest] = process.argv.slice(2);
const flag = (name) => {
  const at = rest.indexOf(name);
  return at >= 0 ? rest.splice(at, 2)[1] : undefined;
};
const bool = (name) => {
  const at = rest.indexOf(name);
  if (at >= 0) rest.splice(at, 1);
  return at >= 0;
};
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');
const lib = (name) => join(ROOT, 'library', name);

async function one(goal, library, llm, label, confine = false) {
  const dir = join(ROOT, 'runs', `${stamp()}-${goal.project}-${label ?? library}`);
  const r = await runGauntlet([goal], {
    dir,
    library,
    llm,
    confine,
    onDesk: (url) => console.error(`desk: ${url} (a failed task asks the operator here)`),
    onLog: (line) => console.error(line),
  });
  const o = outcomes(r.result)[goal.project];
  if (!o) {
    console.error(`no outcome for ${goal.project}: exit ${r.code}; the trace is in ${dir}`);
    process.exit(1);
  }
  writeJson(join(dir, 'outcome.json'), o);
  return { ...o, ms: r.ms, dir };
}

if (cmd === 'pin') {
  console.error(`ENGINE = ${pin()}`);
} else if (cmd === 'run') {
  const llm = bool('--claude') ? 'claude' : 'standin';
  const confine = bool('--confine');
  const library = flag('--library') ?? 'default';
  const file = rest[0];
  if (!file) {
    console.error('usage: npm run gauntlet -- <goal.json> [--library <name>] [--claude] [--confine]');
    process.exit(2);
  }
  warnOnMismatch();
  const o = await one(readGoal(file), library, llm, undefined, confine);
  console.log(JSON.stringify(o, null, 2));
} else if (cmd === 'compare') {
  const llm = bool('--claude') ? 'claude' : 'standin';
  const from = readGoal(flag('--from') ?? join(ROOT, 'projects', 'text-kit.json'));
  const to = readGoal(flag('--to') ?? join(ROOT, 'projects', 'blog-index.json'));
  warnOnMismatch();
  for (const n of ['compare-fresh', 'compare-source', 'compare-transfer']) rmSync(lib(n), { recursive: true, force: true });
  const fresh = await one(to, 'compare-fresh', llm, 'fresh');
  const source = await one(from, 'compare-source', llm, 'source');
  if (existsSync(join(lib('compare-source'), 'shared'))) cpSync(join(lib('compare-source'), 'shared'), join(lib('compare-transfer'), 'shared'), { recursive: true });
  const transferred = await one(to, 'compare-transfer', llm, 'transferred');
  const row = (name, o) => {
    const t = Object.values(o.tasks);
    return {
      run: name,
      outcome: o.outcome,
      quality: `${t.filter((x) => x.status === 'done').length}/${t.length} tasks pass`,
      ms: o.ms,
      inferences: o.spent.inferences,
      tokens: o.spent.tokens,
      reused: t.filter((x) => x.outcome === 'reused').length,
    };
  };
  console.log(`${from.project} promoted ${source.promoted.length} entries: ${source.promoted.join(', ')}\n`);
  console.log(`${to.project}, fresh library vs. what ${from.project} promoted:`);
  console.table([row('fresh', fresh), row('transferred', transferred)]);
  console.log('(ms is wall time for the whole engine run, start-up included; tokens are the reasoning engine\'s own count, an estimate for the stand-in)');
} else {
  console.error('usage: npm run gauntlet -- <goal.json> | npm run compare | npm run pin');
  process.exit(2);
}
