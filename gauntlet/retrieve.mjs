// Retrieval: lexical and semantic search over the library, joined by a
// comparison adapter into ranked snippets.
//
// - lexical: SQLite FTS5 (node:sqlite, built into Node), ranked by bm25. Real.
// - semantic: a STAND-IN for embeddings plus a vector store (the diagram's
//   FSE 2.0 + Zvec): hashed character trigrams and cosine similarity. It has
//   the shape of the real thing (a vector per entry, a nearest-neighbour
//   ranking) so the real one replaces this file's `semantic` and nothing else.
// - zvmem: the comparison adapter. Reciprocal rank fusion of the two rankings,
//   keeping what both searches agree on and at most two hits only one found,
//   because every snippet kept is paid for in every prompt it goes into.
import { DatabaseSync } from 'node:sqlite';
import { all, text } from './library.mjs';

const words = (s) => (String(s).toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => w.length > 2);

/** [{ id, kind, score }] best first, at most k. */
export function lexical(project, query, k = 8) {
  const entries = all(project);
  const terms = [...new Set(words(query))];
  if (!entries.length || !terms.length) return [];
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE VIRTUAL TABLE lib USING fts5(key UNINDEXED, body)');
  const add = db.prepare('INSERT INTO lib (key, body) VALUES (?, ?)');
  entries.forEach((e, i) => add.run(String(i), text(e)));
  const rows = db
    .prepare('SELECT key, bm25(lib) AS score FROM lib WHERE lib MATCH ? ORDER BY score LIMIT ?')
    .all(terms.map((t) => `"${t}"`).join(' OR '), k);
  db.close();
  return rows.map((r) => ({ ...ref(entries[Number(r.key)]), score: -r.score }));
}

function vector(s) {
  const v = new Map();
  for (const w of words(s)) {
    const p = ` ${w} `;
    for (let i = 0; i + 3 <= p.length; i++) {
      let h = 0;
      for (const ch of p.slice(i, i + 3)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
      v.set(h % 512, (v.get(h % 512) ?? 0) + 1);
    }
  }
  return v;
}

function cosine(a, b) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (const [k, x] of a) {
    na += x * x;
    dot += x * (b.get(k) ?? 0);
  }
  for (const x of b.values()) nb += x * x;
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/** [{ id, kind, score }] best first, at most k, above a floor. */
export function semantic(project, query, k = 8) {
  const q = vector(query);
  return all(project)
    .map((e) => ({ ...ref(e), score: cosine(q, vector(text(e))) }))
    .filter((r) => r.score > 0.15)
    .sort((a, b) => b.score - a.score)
    .slice(0, k);
}

/** Reciprocal rank fusion of rankings: [{ id, kind, score, via }] best first, at most k. */
export function zvmem(rankings, k = 5) {
  const fused = new Map();
  for (const [via, list] of Object.entries(rankings)) {
    list.forEach((r, i) => {
      const key = `${r.scope}:${r.kind}:${r.id}`;
      const f = fused.get(key) ?? { ...r, score: 0, via: [] };
      f.score += 1 / (60 + i + 1);
      f.via.push(via);
      fused.set(key, f);
    });
  }
  // Attention first: what every search agrees on, and at most two hits only one search found.
  const ranked = [...fused.values()].sort((a, b) => b.score - a.score);
  const n = Object.keys(rankings).length;
  const agreed = ranked.filter((r) => r.via.length === n);
  const single = ranked.filter((r) => r.via.length < n).slice(0, 2);
  return [...agreed, ...single].sort((a, b) => b.score - a.score).slice(0, k);
}

const ref = (e) => ({ id: e.id, kind: e.kind, scope: e.scope });

/** The snippets themselves, for the working context: short, and with where they came from. */
export function snippets(project, ranked) {
  const byKey = new Map(all(project).map((e) => [`${e.scope}:${e.kind}:${e.id}`, e]));
  return ranked
    .map((r) => byKey.get(`${r.scope}:${r.kind}:${r.id}`))
    .filter(Boolean)
    .map((e) => ({ kind: e.kind, id: e.id, scope: e.scope, text: text(e).slice(0, 240), ...(e.kind === 'lessons' && { lesson: e.lesson, tool: e.tool }) }));
}
