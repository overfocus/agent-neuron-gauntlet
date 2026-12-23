# agent-neuron-gauntlet

**Gauntlet**, an attention-first agent architecture, built as
[agent-neuron](https://github.com/overfocus/agent-neuron) network files.

Gauntlet's own summary is: *the LLM reasons; the harness directs attention,
preserves state, enforces quality and accumulates validated capabilities.*
This repo is a skeleton of that harness. The three nested gauntlets, the
kernel and quality gates, retrieval, deterministic tools, the persistent
intelligence library and learning across projects are all here. Each one is a
neuron or a network file, and the engine holds the rules between them.

It follows the one-page Gauntlet diagram (Gauntlet Seed v0.2, research
bootstrap v0.2, 24 Nov 2026), section by section. Gauntlet is its author's;
any mistakes in reading it are this repo's.

```
goal ─▶ kernel ─▶ plan* ─▶ dispatch ─┬─▶ task ─▶ transition ─┬─▶ dispatch          (the PROJECT gauntlet,
           (seals the goal)          │   (sealed)             └─▶ operator ─▶ gate ─▶ dispatch   after task transitions)
                                     └─▶ assess ─▶ learn ─▶ result
task   = search ─┬─▶ close                                          (the TASK gauntlet:
                 └─▶ reason* ─▶ execute ─▶ verify ─┬─▶ close          reason, execute, verify, improve)
                                  ▲                └─▶ improve* ─┐
                                  └──────────────────────────────┘
*      = focus ─┬─▶ lexical ──┬─▶ zvmem ─▶ llm                        (the ATTENTION gauntlet:
                └─▶ semantic ─┘  (waits for both)                     every inference)
```

Three nested loops, one architecture: [`attend.network.json`](gauntlet/attend.network.json)
runs inside [`task.network.json`](gauntlet/task.network.json), which runs inside
[`gauntlet.network.json`](gauntlet/gauntlet.network.json). A composed neuron
is a whole network file used as one neuron, and the engine seals it: from
outside, one call goes in and one reply comes out. The task loop cannot see
how attention was paid, and the project cannot see how a task was repaired.
Each level has its own budget.

## Run it

You need Node 22.13 or later (for `node:sqlite`) and `neuron-engine` (from
agent-neuron: `cargo install --path rust-engine --locked`). There are no npm
dependencies.

```sh
npm run check                                    # the tests: every path below, on the real engine
npm run gauntlet -- projects/text-kit.json       # one project; the library is kept in library/default
npm run compare                                  # learn across projects: fresh vs. transferred library
npm run gauntlet -- projects/needs-operator.json # a task fails; open the printed desk address to decide
```

Every run writes its trace, its live stream and its result to `runs/`.
Everything it learned goes to `library/<name>/`, as plain JSON you can read.

## The diagram, section by section

| Gauntlet | Here |
|---|---|
| **1. Optimise attention.** Goal and next objective, relevant evidence, a small working context, retrieve on demand, archive the full history | The attention gauntlet runs around every inference. `focus` archives the whole state as an attention artefact (`library/<name>/archive/`). Then `zvmem` builds the `working` context: the goal, the next objective and a few ranked snippets. `llm` is given `working` and nothing else. The evidence for each attempt records both sizes: the model saw 579 to 1,680 characters, while the harness held 1,433 to 3,033 and growing. |
| **2. Project loop.** Preserve the original goal, a fixed quality bar, plan dependencies, assess the overall outcome | `kernel` → `plan` → `dispatch` ⟲ `task` → `transition` → `assess`. `dispatch` hands out each task whose dependencies are done, one signal per task (`each`), so independent tasks run at the same time. When nothing is left running, it hands the project to `assess`. |
| **3. Task loop.** Execute → test → repair, repeat or pause, evidence required to close | `task.network.json`: `reason` → `execute` → `verify` ⟲ `improve`. `verify` is the gate. It passes the task, sends it to repair, or closes it as failed once the attempts the kernel allows are spent. `close` always writes evidence. A failed task pauses for the operator (section 7). |
| **4. Deterministic tools.** Search before creating, register tested functions, version + regression tests, reuse by ID | `search` is the task's entry point. A tool from the library that passes its own tests and this task's examples is reused by id, and no inference is spent. A new tool is registered only after it passes. Each repair is a patch version (`slugify@1.0.1`). [`tools.mjs`](gauntlet/tools.mjs) |
| **5. Persistent intelligence.** Knowledge, strategies, lessons, evidence, library of capabilities; project-scoped by default; promote validated reusable knowledge | [`library.mjs`](gauntlet/library.mjs): one JSON file per entry, kept under `projects/<project>/` by default. `learn` promotes tools that pass their tests, lessons and the plan to `shared/`, and only from a project that met its bar. |
| **6. Retrieval.** SQLite FTS5 (lexical), FSE 2.0 + Zvec (semantic), ZVMem comparison adapter, ranked snippets and evidence | `lexical` is real SQLite FTS5 ranked by bm25 (Node's built-in `node:sqlite`). `semantic` is a **stand-in** that uses hashed trigrams and cosine similarity in place of embeddings and a vector store. Swapping in the real ones changes one function. `zvmem` has `threshold: 2`, so the engine holds it until both searches have answered. It fuses the two rankings and keeps what both agree on, plus at most two hits that only one found. [`retrieve.mjs`](gauntlet/retrieve.mjs) |
| **7. Kernel and quality gates.** Immutable goal, fixed criteria, machine checks vs. observations, budget limits (time, tokens, steps), operator-approved changes, stop / pause / resume | `kernel` seals the goal, the tasks and the criteria with a hash, and every gate (`dispatch`, `verify`, `transition`, `assess`) refuses work whose hash no longer matches. Budgets are engine rules, not a convention: `budget` and `cost` count inferences and tool runs per goal, `timeout` limits time and `maxHops` limits steps. A failed task goes to `ask-operator`, a `human` neuron on the engine's desk page. The operator's retry, skip or stop is joined with the held task by `gate-operator` and handed back to `dispatch`. |
| **8. Learn across projects.** Project A → tested reusable function → Project B; compare fresh vs. transferred; measure quality, time, tokens, reuse | `npm run compare`, below. |
| **The LLM: an interchangeable reasoning engine** | One neuron, `llm`, and one function, `think(working)`. The default, [`llm/standin.mjs`](gauntlet/llm/standin.mjs), is a set of deterministic rules, so everything runs and is tested with no model and no key. `--claude` makes every inference a Claude Code call ([`llm/claude.mjs`](gauntlet/llm/claude.mjs), Haiku by default), and the answer must fit the same JSON schema. Nothing else changes. |
| **Attention, project and task artefacts** | Attention artefacts go to `archive/<project>/attention-*` on every inference. Project artefacts go to `archive/<project>/transition-*` after every task transition. Task artefacts are the `evidence`, `lessons` and `capabilities` entries. The engine adds one more: the trace of every run, with each call, its cost and its outcome. |

## Learn across projects: what `npm run compare` shows

It runs project B (`blog-index`: slugify, wordCount, readingTime, excerpt)
twice. The first run starts from an empty library. The second starts from only
what project A (`text-kit`) promoted.

```
run          outcome  quality         inferences  tokens  reused
fresh        met      4/4 tasks pass  8           2273    0
transferred  met      4/4 tasks pass  5           2544    2
```

The transferred run reused `slugify@1.0.1` and `wordCount@1.0.0` by id, and
needed 3 fewer inferences. Its token total still **rose 12%**: every
remaining prompt carried more of the library as evidence, and a fresh library
has almost nothing to retrieve. That is the trade-off section 1 is about, and
the harness makes it measurable: `zvmem`'s rule for which snippets to keep is
the dial. The tokens here are the stand-in's own estimate (characters ÷ 4).
With `--claude` they are the model's counts.

## What agent-neuron adds, and what it does not

What the engine gives this architecture, without any code in this repo:

- **The loops are drawn, not coded.** Each loop is a link in a JSON file, and
  `neuron-engine check` validates the file before anything runs. A neuron can
  only hand work along a link the file declares.
- **Sealed levels.** A composed neuron's inside never shows in the outer
  trace. Its own budget caps what one task, or one inference, may spend.
- **Budgets are not advisory.** The engine reserves each call's cost before
  the call starts and refuses the call when the pool cannot cover it. A
  program cannot skip that.
- **Writes are effects.** Every neuron that writes the library is
  `effect: true`. If one crashes after it starts, the engine records `unknown`
  rather than a false failure. Writes are named by id, so they are safe to
  repeat.
- **Confinement.** Every neuron declares what it may touch in `may`. On macOS,
  `npm run gauntlet -- <goal> --confine` holds each program to that, and the
  tests run one confined project.
- **A person on the loop.** The operator's checkpoint is a `human` neuron on
  the engine's desk page, with a day to answer.
- **A record of every run.** `runs/` holds each run's trace (`trace.json`) and its live stream (`stream.jsonl`).

What it does not do here (yet):

- **The engine counts declared costs, not tokens.** `budget` limits
  inferences and tool runs. Tokens are measured and reported by the reasoning
  engine, not enforced by the engine.
- **The project's state lives in one process.** `dispatch` keeps it in memory
  for the run, so a stopped run does not resume where it left off. The library
  persists; the run's state does not.
- **Some parts are stand-ins.** The semantic search and the default reasoning
  engine are stand-ins, and so is the planner: it orders the goal's own tasks
  rather than decomposing a goal into them.
- **`vm` is not a sandbox.** Tools run in a fresh `vm` context with a time
  limit. That is not protection against code you do not trust: run real model
  output under `--confine`, or something stronger.

## Layout

```
gauntlet/gauntlet.network.json   the project gauntlet, the kernel, the operator
gauntlet/task.network.json       the task gauntlet (composed)
gauntlet/attend.network.json     the attention gauntlet (composed, around every inference)
gauntlet/neuron.mjs              the engine's level 1 protocol, for every neuron
gauntlet/steps.mjs               what each neuron does
gauntlet/library.mjs             the persistent intelligence library
gauntlet/retrieve.mjs            lexical, semantic, zvmem
gauntlet/tools.mjs               deterministic tools: find, regression, versions
gauntlet/llm/                    the reasoning engines: standin.mjs, claude.mjs
projects/                        example goals (made-up)
lib/engine.mjs, bin/gauntlet.mjs how this repo calls neuron-engine
```

## License

MIT
