// Deterministic tools: reliable, versioned functions, kept in the library as
// `capabilities` entries and found there before anything new is written.
//
//   { kind: 'capabilities', id: 'slugify@1.0.1', name: 'slugify', version: '1.0.1',
//     input: 'string', output: 'string', code: '(s) => ...', tests: [{ input, expect }] }
//
// `code` is one JavaScript function expression. It runs in a fresh `vm`
// context with a time limit: enough to keep a stand-in honest, and NOT a
// sandbox for code you do not trust. A real model's code belongs under the
// engine's confinement (`neuron-engine run --confine`) or a stronger one.
import vm from 'node:vm';
import { all } from './library.mjs';

export function call(code, input) {
  return vm.runInNewContext(`(${code})(input)`, { input: structuredClone(input) }, { timeout: 200 });
}

/** Runs a tool's own tests: { passed, failures: [{ input, expect, got | error }] }. */
export function regression(tool) {
  const failures = [];
  for (const t of tool.tests ?? []) {
    try {
      const got = call(tool.code, t.input);
      if (JSON.stringify(got) !== JSON.stringify(t.expect)) failures.push({ input: t.input, expect: t.expect, got });
    } catch (e) {
      failures.push({ input: t.input, expect: t.expect, error: String(e?.message ?? e) });
    }
  }
  return { passed: failures.length === 0 && (tool.tests ?? []).length > 0, failures };
}

const parts = (v) => v.split('.').map(Number);
const newer = (a, b) => {
  const [x, y] = [parts(a.version), parts(b.version)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
};

/** Search before creating: the newest tool of that name a project can see, or null. */
export function find(project, name) {
  let best = null;
  for (const c of all(project, ['capabilities'])) if (c.name === name && (!best || newer(c, best))) best = c;
  return best;
}

/** The next version after `prev` (a repair is a patch), or 1.0.0. */
export function bump(prev) {
  if (!prev) return '1.0.0';
  const [a, b, c] = parts(prev);
  return `${a}.${b}.${c + 1}`;
}
