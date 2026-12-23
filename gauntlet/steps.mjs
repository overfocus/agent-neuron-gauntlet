// What each neuron of the three gauntlets does. neuron.mjs speaks the engine's
// protocol; everything decided is here. Each step takes the payload (or, for a
// join, { payload, inputs }) and returns { payload, to?, itemsTo? }, or null for quiet.
//
// What rides from neuron to neuron is the state of the work:
//   { project, kernel, objective, task?, attempt, history: [...], spent: { inferences, tokens } }
// The harness keeps all of it. The model sees only the `working` context the
// attention gauntlet builds for it on each inference.
import { createHash } from 'node:crypto';
import { all, archive, promote, put } from './library.mjs';
import { lexical, semantic, snippets, zvmem } from './retrieve.mjs';
import { bump, find, regression } from './tools.mjs';

const MODEL = process.env.GAUNTLET_LLM === 'claude' ? './llm/claude.mjs' : './llm/standin.mjs';
const { think } = await import(MODEL);

const add = (a = {}, b = {}) => ({ inferences: (a.inferences ?? 0) + (b.inferences ?? 0), tokens: (a.tokens ?? 0) + (b.tokens ?? 0) });

// ---------------------------------------------------------------- the kernel

const seal = (k) => createHash('sha256').update(JSON.stringify([k.project, k.goal, k.criteria, k.tasks])).digest('hex');

/** Every gate calls this first: the goal and the quality bar are what the kernel fixed, or the work stops. */
function holdsKernel(p) {
  if (!p.kernel || seal(p.kernel) !== p.kernel.hash) throw new Error(`kernel: the goal or the quality bar of ${p.project} changed after it was fixed`);
}

// ------------------------------------------------------ the project gauntlet

const projects = new Map(); // dispatch's state, per project: this process lives for the run

const STEPS = {
  /** Fixes the goal, the tasks and the quality bar, and seals them with a hash. */
  kernel(goal) {
    const k = {
      project: goal.project,
      goal: goal.goal,
      tasks: goal.tasks,
      criteria: { examplesPass: true, maxAttempts: goal.maxAttempts ?? 3 },
    };
    k.hash = seal(k);
    put({ kind: 'knowledge', id: `goal-${k.project}`, title: k.goal, summary: k.tasks.map((t) => `${t.tool}: ${t.description}`).join('; ') }, { project: k.project });
    return { payload: { project: k.project, kernel: k, objective: { kind: 'plan', tasks: k.tasks }, history: [], spent: add() } };
  },

  /** Hands out the tasks whose dependencies are done; after the last, hands the project to assess. */
  dispatch(p) {
    holdsKernel(p);
    let s = projects.get(p.project);
    if (p.objective?.kind === 'plan') {
      const order = p.thought.order.filter((id) => p.kernel.tasks.some((t) => t.id === id));
      for (const t of p.kernel.tasks) if (!order.includes(t.id)) order.push(t.id);
      s = { kernel: p.kernel, order, status: Object.fromEntries(order.map((id) => [id, 'pending'])), results: {}, spent: add(p.spent), rounds: {} };
      projects.set(p.project, s);
    } else if (!s) {
      throw new Error(`dispatch has no plan for ${p.project}`);
    } else if (p.resume) {
      // The operator's choice on a failed task (gate-operator).
      const { id, choice } = p.resume;
      s.results[id] = p.result;
      s.spent = add(s.spent, p.result.spent);
      s.status[id] = choice === 'retry' ? 'pending' : 'skipped';
      if (choice === 'stop') for (const k of Object.keys(s.status)) if (s.status[k] === 'pending') s.status[k] = 'skipped';
    } else if (p.result) {
      s.status[p.result.id] = 'done';
      s.results[p.result.id] = p.result;
      s.spent = add(s.spent, p.result.spent);
    }
    const tasks = Object.fromEntries(s.kernel.tasks.map((t) => [t.id, t]));
    const ready = s.order.filter((id) => s.status[id] === 'pending' && (tasks[id].deps ?? []).every((d) => s.status[d] === 'done'));
    const items = ready.map((id) => {
      s.status[id] = 'running';
      s.rounds[id] = (s.rounds[id] ?? 0) + 1;
      return { project: p.project, kernel: s.kernel, task: tasks[id], round: s.rounds[id], attempt: 0, history: [], spent: add() };
    });
    const open = Object.values(s.status).includes('running');
    if (!items.length && !open) {
      for (const id of s.order) if (s.status[id] === 'pending') s.status[id] = 'blocked';
      return { payload: [{ project: p.project, kernel: s.kernel, order: s.order, status: s.status, results: s.results, spent: s.spent }], itemsTo: [['assess']] };
    }
    return { payload: items, itemsTo: items.map(() => ['task']) };
  },

  /** After each task transition: keep a project artefact, and send a failure to the operator. */
  transition(p) {
    holdsKernel(p);
    const r = p.result;
    archive(p.project, `transition-${r.id}-round${r.round}`, { at: new Date().toISOString(), result: r });
    if (r.outcome !== 'failed') return { payload: p, to: ['dispatch'] };
    const held = {
      ...p,
      title: `${p.project}: task ${r.id} (${r.tool}) failed after ${r.attempts} attempt(s)`,
      notes: [r.why ?? 'no reason given', 'Retry starts it again with a fresh attempt budget; skip leaves it and its dependants undone; stop ends the project.'],
      options: [
        { id: 'retry', label: 'Retry the task', text: 'retry' },
        { id: 'skip', label: 'Skip it', text: 'skip' },
        { id: 'stop', label: 'Stop the project', text: 'stop' },
      ],
      proposal: 'skip',
    };
    return { payload: held, to: ['ask-operator', 'gate-operator'] };
  },

  /** Joins the held failure with the operator's choice. */
  'gate-operator'({ inputs }) {
    const p = inputs.find((v) => v && typeof v === 'object');
    const said = String(inputs.find((v) => typeof v === 'string') ?? '').trim();
    const choice = ['retry', 'skip', 'stop'].includes(said) ? said : 'skip';
    const { title, notes, options, proposal, ...rest } = p;
    return { payload: { ...rest, resume: { id: p.result.id, choice } } };
  },

  /** The overall outcome, against the bar the kernel fixed. */
  assess(p) {
    holdsKernel(p);
    const ids = Object.keys(p.status);
    const met = ids.every((id) => p.status[id] === 'done');
    if (met) put({ kind: 'strategies', id: `plan-${p.project}`, title: `Order for ${p.project}`, summary: `dependencies first: ${p.order.join(' → ')}`, tags: ['plan'] }, { project: p.project });
    return { payload: { ...p, outcome: met ? 'met' : 'not met' } };
  },

  /** Promotes what this project validated, so the next project starts with it. */
  learn(p) {
    const promoted = [];
    if (p.outcome === 'met') {
      for (const e of all(p.project)) {
        if (e.scope !== 'project') continue;
        const valid = e.kind === 'capabilities' ? regression(e).passed : e.kind === 'lessons' || e.kind === 'strategies';
        if (valid) {
          promote(e);
          promoted.push(`${e.kind}/${e.id}`);
        }
      }
    }
    const tasks = Object.fromEntries(Object.entries(p.status).map(([id, status]) => [id, { status, ...(p.results[id] && { outcome: p.results[id].outcome, tool: p.results[id].version && `${p.results[id].tool}@${p.results[id].version}`, attempts: p.results[id].attempts }) }]));
    return { payload: { project: p.project, outcome: p.outcome, tasks, spent: p.spent, promoted } };
  },

  // ---------------------------------------------------- the task gauntlet

  /** Search before creating: a tool the library already has, that passes this task's examples, is reused by id. */
  search(p) {
    const tool = find(p.project, p.task.tool);
    if (tool && regression({ ...tool, tests: p.task.examples }).passed && regression(tool).passed) {
      return { payload: { ...p, reused: tool }, to: ['close'] };
    }
    return { payload: { ...p, objective: { kind: 'code', task: p.task } }, to: ['reason'] };
  },

  /** Runs the model's draft against the task's examples: the machine check. */
  execute(p) {
    const code = p.thought?.code;
    const prev = p.candidate?.version ?? find(p.project, p.task.tool)?.version;
    const candidate = code && { kind: 'capabilities', id: `${p.task.tool}@${bump(prev)}`, name: p.task.tool, version: bump(prev), description: p.task.description, input: p.task.input ?? 'string', output: p.task.output ?? 'any', code, tests: p.task.examples };
    const run = candidate ? regression(candidate) : { passed: false, failures: [{ error: p.thought?.notes ?? 'the model wrote no code' }] };
    const attempt = p.attempt + 1;
    const { thought, ...rest } = p;
    return { payload: { ...rest, candidate, run, attempt, history: [...p.history, { attempt, notes: thought?.notes, code, run, attention: p.attention && { fullChars: p.attention.fullChars, workingChars: p.attention.workingChars } }] } };
  },

  /** The quality gate: kernel, criteria, budget, observations. Pass, repair, or close as failed. */
  verify(p) {
    holdsKernel(p);
    const f = p.run.failures[0];
    const observation = f && (f.error ? `${f.error}` : `on ${JSON.stringify(f.input)} it gave ${JSON.stringify(f.got)}, not ${JSON.stringify(f.expect)}`);
    const gate = {
      criteria: p.run.passed,
      budget: p.attempt < p.kernel.criteria.maxAttempts,
      observation: observation ?? 'every example passed',
    };
    if (gate.criteria) return { payload: { ...p, gate }, to: ['close'] };
    if (gate.budget && p.candidate) return { payload: { ...p, gate, objective: { kind: 'code', task: p.task, failure: observation } }, to: ['improve'] };
    return { payload: { ...p, gate }, to: ['close'] };
  },

  /** Closes the task: registers a tested tool, keeps the evidence, and a lesson when a repair worked. */
  close(p) {
    const { project, task } = p;
    const outcome = p.reused ? 'reused' : p.gate?.criteria ? 'built' : 'failed';
    const tool = p.reused ?? (outcome === 'built' ? p.candidate : null);
    if (outcome === 'built') put(tool, { project });
    put({ kind: 'evidence', id: `${task.id}-${task.tool}-round${p.round}`, title: `${task.tool} ${outcome}`, summary: `${task.tool} ${outcome} after ${p.attempt} attempt(s)`, tool: task.tool, outcome, history: p.history }, { project });
    const firstFail = p.history.find((h) => !h.run.passed);
    if (outcome === 'built' && firstFail) {
      const f = firstFail.run.failures[0];
      put(
        { kind: 'lessons', id: `${task.tool}-repair`, tool: task.tool, title: `Writing ${task.tool}`, lesson: `${task.tool}: a first draft failed (${f.error ?? `on ${JSON.stringify(f.input)} it gave ${JSON.stringify(f.got)}`}); version ${tool.version} passes. Check the examples' edge cases before the first run.`, tags: [task.tool] },
        { project },
      );
    }
    const result = { id: task.id, tool: task.tool, outcome, version: tool?.version, attempts: p.attempt, round: p.round, spent: p.spent, why: outcome === 'failed' ? p.gate?.observation : undefined };
    return { payload: { project, kernel: p.kernel, result } };
  },

  // -------------------------------------------------- the attention gauntlet

  /** Compresses: keeps the full history in the archive, and builds the query for what is needed now. */
  focus(p) {
    const o = p.objective;
    const name = o.kind === 'plan' ? 'plan' : `${o.task.id}-${o.task.tool}-attempt${p.attempt + 1}`;
    const full = JSON.stringify(p);
    archive(p.project, `attention-${name}`, p);
    const query = o.kind === 'plan' ? `plan order ${p.kernel.goal}` : `${o.task.tool} ${o.task.description} ${o.failure ?? ''}`;
    return { payload: { ...p, attention: { name, query, fullChars: full.length } } };
  },

  lexical(p) {
    return { payload: { ...p, lexical: lexical(p.project, p.attention.query) } };
  },

  semantic(p) {
    return { payload: { ...p, semantic: semantic(p.project, p.attention.query) } };
  },

  /** Joins both rankings into the small working context: goal, next objective, a few snippets. */
  zvmem({ inputs }) {
    const lex = inputs.find((v) => v.lexical)?.lexical ?? [];
    const sem = inputs.find((v) => v.semantic)?.semantic ?? [];
    const { lexical: _l, semantic: _s, ...p } = inputs[0];
    const o = p.objective;
    const working = {
      goal: p.kernel.goal,
      objective: o.kind === 'plan' ? o : { kind: 'code', task: { tool: o.task.tool, description: o.task.description, examples: o.task.examples }, ...(o.failure && { failure: o.failure }) },
      evidence: snippets(p.project, zvmem({ lexical: lex, semantic: sem })),
    };
    return { payload: { ...p, working, attention: { ...p.attention, workingChars: JSON.stringify(working).length, hits: { lexical: lex.length, semantic: sem.length } } } };
  },

  /** One inference: the model sees `working` and nothing else. */
  async llm(p) {
    const thought = await think(p.working);
    const { working, ...rest } = p;
    return { payload: { ...rest, thought, spent: add(p.spent, { inferences: 1, tokens: thought.usage.tokens }) } };
  },
};

export async function step(name, payload, inputs) {
  const fn = STEPS[name];
  if (!fn) throw new Error(`no step named ${name}`);
  return fn(inputs ? { payload, inputs } : payload);
}
