#!/usr/bin/env node
// One neuron of the gauntlet as a level 1 program (agent-neuron SPEC 3.2):
// `node neuron.mjs <step>`. It speaks the engine's protocol and nothing else;
// what the step does is steps.mjs's.
import readline from 'node:readline';
import { step } from './steps.mjs';

const name = process.argv[2];
const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);

readline
  .createInterface({ input: process.stdin })
  .on('line', (line) => {
    if (!line.trim()) return;
    const m = JSON.parse(line);
    if (m.type === 'hello') return send({ v: 1, type: 'ready', maxInflight: 8 });
    if (m.type === 'ping') return send({ type: 'pong', n: m.n });
    if (m.type === 'cancel') return send({ type: 'quiet', re: m.re });
    if (m.type !== 'signal') return;
    Promise.resolve()
      .then(() => step(name, m.payload, m.inputs))
      .then((out) =>
        send(
          out
            ? { type: 'answer', re: m.re, payload: out.payload, ...(out.to && { to: out.to }), ...(out.itemsTo && { itemsTo: out.itemsTo }) }
            : { type: 'quiet', re: m.re },
        ),
      )
      .catch((e) => send({ type: 'error', re: m.re, message: String(e?.message ?? e) }));
  })
  .on('close', () => process.exit(0));
