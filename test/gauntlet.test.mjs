// The gauntlet, run on the real engine with the stand-in reasoning engine, and
// the operator on the desk played by the test. Each test has a library of its
// own (library/test-<n>), removed when it ends.
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { check, NETWORKS, outcomes, readGoal, ROOT, runGauntlet } from '../lib/engine.mjs';

const made = [];
const library = (name) => {
  const n = `test-${process.pid}-${name}`;
  made.push(join(ROOT, 'library', n));
  return n;
};
after(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));
const dir = () => mkdtempSync(join(tmpdir(), 'gauntlet-'));
const goal = (name) => readGoal(join(ROOT, 'projects', `${name}.json`));
const libDir = (n) => join(ROOT, 'library', n);
const json = (f) => JSON.parse(readFileSync(f, 'utf8'));

async function run(goals, opts) {
  const r = await runGauntlet(goals, { dir: dir(), ...opts });
  assert.equal(r.code, 0, `engine exit ${r.code}: ${JSON.stringify(r.result?.totals)}`);
  return { ...r, out: outcomes(r.result) };
}

test('every network file passes the engine check', () => {
  for (const f of NETWORKS) {
    const r = check(f);
    assert.ok(r.ok, r.out);
  }
});

test('a project: the plan, the repair loop, registered tools, evidence, lessons, promotion', async () => {
  const lib = library('text-kit');
  const { out, result } = await run([goal('text-kit')], { library: lib });
  const o = out['text-kit'];
  assert.equal(o.outcome, 'met');
  assert.deepEqual(o.tasks, {
    A: { status: 'done', outcome: 'built', tool: 'slugify@1.0.1', attempts: 2 },
    B: { status: 'done', outcome: 'built', tool: 'wordCount@1.0.0', attempts: 1 },
    C: { status: 'done', outcome: 'built', tool: 'titleCase@1.0.1', attempts: 2 },
  });
  // One inference to plan, one per draft, one per repair.
  assert.equal(o.spent.inferences, 6);
  assert.equal(result.totals.errors, 0);
  assert.deepEqual(o.promoted.sort(), [
    'capabilities/slugify@1.0.1',
    'capabilities/titleCase@1.0.1',
    'capabilities/wordCount@1.0.0',
    'lessons/slugify-repair',
    'lessons/titleCase-repair',
    'strategies/plan-text-kit',
  ]);
  const project = join(libDir(lib), 'projects', 'text-kit');
  assert.ok(existsSync(join(project, 'knowledge', 'goal-text-kit.json')));
  assert.equal(readdirSync(join(project, 'evidence')).length, 3);
  // A tool is registered once it passes: the failed first draft of slugify never was.
  assert.deepEqual(readdirSync(join(project, 'capabilities')).sort(), ['slugify@1.0.1.json', 'titlecase@1.0.1.json', 'wordcount@1.0.0.json']);
  assert.match(json(join(project, 'lessons', 'slugify-repair.json')).lesson, /Hello, World!/);
});

test('attention: every inference keeps the full state in the archive and reasons over a smaller working context', async () => {
  const lib = library('attention');
  await run([goal('text-kit')], { library: lib });
  const arch = join(libDir(lib), 'archive', 'text-kit');
  const attention = readdirSync(arch).filter((f) => f.startsWith('attention-'));
  // plan, three drafts, two repairs
  assert.equal(attention.length, 6);
  for (const t of ['a', 'b', 'c']) assert.ok(readdirSync(arch).includes(`transition-${t}-round1.json`));
  // What the model saw, against what the harness kept, for every attempt (the evidence records both).
  const ev = join(libDir(lib), 'projects', 'text-kit', 'evidence');
  const attempts = readdirSync(ev).flatMap((f) => json(join(ev, f)).history);
  assert.equal(attempts.length, 5);
  for (const a of attempts) assert.ok(a.attention.workingChars < a.attention.fullChars, JSON.stringify(a.attention));
});

test('learn across projects: a transferred library reuses tested tools by id and needs fewer inferences', async () => {
  const fresh = library('fresh');
  const source = library('source');
  const transfer = library('transfer');
  const a = (await run([goal('blog-index')], { library: fresh })).out['blog-index'];
  await run([goal('text-kit')], { library: source });
  cpSync(join(libDir(source), 'shared'), join(libDir(transfer), 'shared'), { recursive: true });
  const b = (await run([goal('blog-index')], { library: transfer })).out['blog-index'];
  assert.equal(a.outcome, 'met');
  assert.equal(b.outcome, 'met');
  assert.equal(a.tasks.A.outcome, 'built');
  assert.equal(b.tasks.A.outcome, 'reused');
  assert.equal(b.tasks.A.tool, 'slugify@1.0.1');
  assert.equal(b.tasks.B.outcome, 'reused');
  assert.equal(a.spent.inferences, 8);
  assert.equal(b.spent.inferences, 5);
});

test('a task that fails goes to the operator; skip leaves its dependants blocked and the outcome not met', async () => {
  const lib = library('skip');
  const asked = [];
  const { out } = await run([goal('needs-operator')], {
    library: lib,
    person: (item) => {
      asked.push(item.neuron);
      return 'skip';
    },
  });
  const o = out['needs-operator'];
  assert.deepEqual(asked, ['ask-operator']);
  assert.equal(o.outcome, 'not met');
  assert.equal(o.tasks.A.status, 'done');
  assert.equal(o.tasks.B.status, 'skipped');
  assert.equal(o.tasks.B.outcome, 'failed');
  assert.equal(o.tasks.C.status, 'blocked');
  // Nothing is promoted from a project that missed its bar.
  assert.deepEqual(o.promoted, []);
});

test('the operator retries a failed task once, then stops the project', async () => {
  const lib = library('retry');
  const choices = ['retry', 'stop'];
  const { out } = await run([goal('needs-operator')], { library: lib, person: () => choices.shift() });
  const o = out['needs-operator'];
  assert.equal(choices.length, 0);
  assert.equal(o.tasks.B.status, 'skipped');
  assert.equal(o.tasks.C.status, 'skipped');
  assert.ok(existsSync(join(libDir(lib), 'projects', 'needs-operator', 'evidence', 'b-rot13-round2.json')));
});

test('the kernel: a gate refuses work whose goal or quality bar changed after it was fixed', async () => {
  process.env.GAUNTLET_LIBRARY = library('kernel');
  const { step } = await import('../gauntlet/steps.mjs');
  const { payload } = await step('kernel', goal('text-kit'));
  const work = { ...payload, task: payload.kernel.tasks[0], attempt: 1, run: { passed: true, failures: [] }, history: [] };
  assert.deepEqual((await step('verify', work)).to, ['close']);
  const loosened = { ...work, kernel: { ...work.kernel, criteria: { ...work.kernel.criteria, maxAttempts: 99 } } };
  await assert.rejects(step('verify', loosened), /kernel: the goal or the quality bar of text-kit changed/);
});

test('confined: every program held to its neuron\'s `may` gets the same outcome (macOS)', { skip: process.platform !== 'darwin' }, async () => {
  const lib = library('confined');
  const { out } = await run([goal('text-kit')], { library: lib, confine: true });
  assert.equal(out['text-kit'].outcome, 'met');
  assert.equal(out['text-kit'].promoted.length, 6);
});
