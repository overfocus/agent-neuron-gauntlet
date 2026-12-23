// The stand-in reasoning engine: deterministic rules in place of a model, so
// the architecture runs, and is tested, with no model, no key and no cost.
//
// It sees only the working context the attention gauntlet built for it
// (goal, objective, a few ranked snippets), never the task's full history.
// It knows how to write a handful of small text tools. For some of them its
// first draft has a bug, the way a model's often does; it writes the fixed
// version when the working context carries a failure to repair, or a lesson
// about that tool from the library. That last rule is what makes a library
// worth carrying from one project to the next, and `npm run compare` measures it.

const DRAFTS = {
  slugify: {
    first: "(s) => s.toLowerCase().trim().split(/\\s+/).join('-')",
    fixed: "(s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')",
  },
  wordCount: {
    fixed: '(s) => (s.trim().match(/\\S+/g) ?? []).length',
  },
  titleCase: {
    first: '(s) => s.replace(/\\b\\w/g, (c) => c.toUpperCase())',
    fixed:
      "(s) => s.toLowerCase().split(' ').map((w, i) => (i > 0 && ['a', 'an', 'and', 'of', 'the', 'to', 'in', 'on'].includes(w) ? w : w.charAt(0).toUpperCase() + w.slice(1))).join(' ')",
  },
  readingTime: {
    first: '(s) => Math.round((s.trim().match(/\\S+/g) ?? []).length / 200)',
    fixed: '(s) => Math.max(1, Math.ceil((s.trim().match(/\\S+/g) ?? []).length / 200))',
  },
  excerpt: {
    first: "(s) => (s.length <= 20 ? s : s.slice(0, 20) + '…')",
    fixed: "(s) => { if (s.length <= 20) return s; const cut = s.slice(0, 21); const at = cut.lastIndexOf(' '); return (at > 0 ? cut.slice(0, at) : s.slice(0, 20)) + '…'; }",
  },
};

const tokens = (v) => Math.ceil(JSON.stringify(v).length / 4);

function plan(working) {
  // Dependencies first, otherwise in the order the goal lists them.
  const tasks = working.objective.tasks;
  const done = new Set();
  const order = [];
  while (order.length < tasks.length) {
    const next = tasks.find((t) => !done.has(t.id) && (t.deps ?? []).every((d) => done.has(d)));
    if (!next) throw new Error('the goal\'s tasks have a dependency cycle');
    done.add(next.id);
    order.push(next.id);
  }
  return { order, notes: 'dependencies first' };
}

function code(working) {
  const { task, failure } = working.objective;
  const d = DRAFTS[task.tool];
  if (!d) return { code: null, notes: `I do not know how to write ${task.tool}` };
  const learned = working.evidence.some((e) => e.kind === 'lessons' && e.tool === task.tool);
  if (d.first && !failure && !learned) return { code: d.first, notes: 'first draft' };
  return { code: d.fixed, notes: failure ? `repaired after: ${failure}` : learned ? 'written with a lesson from the library' : 'first draft' };
}

export async function think(working) {
  const out = working.objective.kind === 'plan' ? plan(working) : code(working);
  return { ...out, usage: { tokens: tokens(working) + tokens(out) } };
}
