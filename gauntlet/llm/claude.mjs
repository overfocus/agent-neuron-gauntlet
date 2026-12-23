// A real reasoning engine: one Claude Code call (`claude -p`) per inference,
// chosen with GAUNTLET_LLM=claude. It gets the same working context the
// stand-in gets and must answer the same shape, enforced by a JSON schema, so
// nothing else in the gauntlet changes when the model does. No tools: the
// harness does the work, the model only reasons. GAUNTLET_MODEL picks the
// model (default claude-haiku-5-5).
import { spawn } from 'node:child_process';

const SCHEMAS = {
  plan: {
    type: 'object',
    properties: { order: { type: 'array', items: { type: 'string' } }, notes: { type: 'string' } },
    required: ['order', 'notes'],
  },
  code: {
    type: 'object',
    properties: { code: { type: ['string', 'null'] }, notes: { type: 'string' } },
    required: ['code', 'notes'],
  },
};

function prompt(working) {
  const head = `You are the reasoning engine inside a harness. Goal: ${working.goal}\n\nRelevant evidence from the library:\n${
    working.evidence.map((e) => `- [${e.kind}] ${e.lesson ?? e.text}`).join('\n') || '- none'
  }\n\n`;
  if (working.objective.kind === 'plan') {
    return `${head}Order these tasks so every task comes after the tasks it depends on. Answer their ids in order.\n${JSON.stringify(working.objective.tasks)}`;
  }
  const { task, failure } = working.objective;
  return `${head}Write the tool \`${task.tool}\`: ${task.description}\nAnswer one JavaScript function expression, such as (s) => s.trim(), using no imports and no globals but the language's own.\nIt must pass these examples: ${JSON.stringify(task.examples)}${
    failure ? `\nThe last version failed: ${failure}. Fix it.` : ''
  }\nIf you cannot, answer code null.`;
}

export function think(working) {
  const kind = working.objective.kind === 'plan' ? 'plan' : 'code';
  const args = ['-p', prompt(working), '--model', process.env.GAUNTLET_MODEL || 'claude-haiku-5-5', '--output-format', 'json', '--json-schema', JSON.stringify(SCHEMAS[kind]), '--tools', '', '--max-budget-usd', '0.25'];
  return new Promise((done, fail) => {
    const child = spawn('claude', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', fail);
    child.on('close', (status) => {
      let j;
      try {
        j = JSON.parse(out);
      } catch {
        return fail(new Error(`claude exited ${status} with no JSON: ${err.slice(0, 300)}`));
      }
      if (j.is_error || !j.structured_output) return fail(new Error(`claude: ${j.subtype ?? 'error'}: ${String(j.result ?? err).slice(0, 300)}`));
      const u = j.usage ?? {};
      done({ ...j.structured_output, usage: { tokens: (u.input_tokens ?? 0) + (u.output_tokens ?? 0), usd: j.total_cost_usd ?? 0 } });
    });
  });
}
