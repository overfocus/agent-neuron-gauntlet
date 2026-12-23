# agent-neuron-gauntlet

Gauntlet, an attention-first agent architecture, as agent-neuron network
files. Read [README.md](README.md) for the mapping and the layout.

- Run `npm run check` before you finish. It needs `neuron-engine` (see README).
- The three network files in `gauntlet/` are the architecture. A change to a
  route changes the file, `steps.mjs` and the test that pins the route,
  together.
- This repo holds no engine. An engine change goes to agent-neuron first.
  After it merges, reinstall the binary, run `npm run check`, then `npm run pin`.
- Keep stand-ins labelled as stand-ins: in the code, the README and any numbers.
- Use made-up data in goals, tests and examples: no real names, emails or paths.
