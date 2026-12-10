# Bibla Lingua — desktop port (de-PHP'd)

A single-file HTML/TypeScript reader for the Bibla Lingua corpora, in the
pattern of the Lesson JSON Learning App: no server, no account, no install.
Open `index.html`, load data packs, read. Progress (lessons marked done,
last verse per book) is saved in the browser's localStorage, keyed by the
stable book code and lesson id, so reopening resumes where you left off.

Built 2026-12-10 as a port of the PHP app in `elcafe7/bibla_web`
(`public/index.php`, `public/api.php`, `src/CorpusRepository.php`,
`bin/bibla.php`). Nothing here modifies that repo or its databases.

## Run it

1. Open `index.html` in a browser (double-click it — `file://` works).
2. Load packs: file picker (multiple files at once), drag-and-drop onto
   the page, or paste JSON. Start with `data/bibla-index.json`, then any
   `data/bibla-<CODE>.json` book packs. Sample packs for John and Genesis
   are included.
3. Or serve the folder (`python3 -m http.server`) — over http(s) the app
   fetches `data/bibla-index.json` and the routed book pack by itself.

## Data-route decision: per-book JSON packs (not SQLite-WASM)

**Chosen: (a) per-book JSON packs**, exported read-only from the SQLite
corpora by `tools/export_packs.py`, loaded exactly like lesson JSONs.
SQLite-WASM was rejected on size and fit:

| | JSON packs (measured) | SQLite-WASM |
|---|---|---|
| First load | index pack 26 KB | ~1 MB WASM + a whole corpus DB |
| One book | John 6.25 MB raw / 0.77 MB gz; Genesis 11.76 / 1.45 MB; largest books (Jeremiah, Psalms) ≈12.4 / 1.65 MB; smallest (Philemon, Obadiah) ≈0.55 / 0.05 MB | Greek DB 94 MB, Hebrew DB 327 MB, loaded into browser memory whole |
| Whole corpus on disk | ≈230 MB raw estimated from samples (≈55 MB Greek + ≈173 MB Hebrew; estimate, not yet exported), ≈28 MB gzipped at the same ratio | 421 MB of DB files |
| `file://` use | file picker / drag-drop / paste, same as the learning app | still needs a file picker for the DB (fetch is blocked on `file://`), so no UX gain |
| Queries | every PHP view is book-scoped (see inventory below), so in-memory filtering of one pack covers the whole surface: lexicon search, lexeme examples derived from tokens, syntax nodes filtered by verse span | arbitrary SQL, which no current view needs |

The one real cost of packs: lesson blueprints are duplicated into every
book pack that references them (John's pack is 1.72 MB of lessons out of
6.25 MB). That buys self-contained packs — a book file alone is a complete
book, like a lesson file alone is a complete lesson. If pack size ever
matters more than that, split blueprints into a corpus-level pack; the
format has room (`lessons.blueprints` is already a separate object).

Token and syntax rows are stored as tuples with a field header
(`tokenFields` / `syntaxFields`) rather than objects; that is most of why
a 32k-token book fits in 12 MB of JSON. `JSON.parse` of the largest pack
is well under a second on desktop hardware.

**Definition layer:** the exporter already joins a `lexicon_definitions`
table into lexicon entries as `definition` if that table exists, and the
lexeme view renders it. Sample packs were exported before that layer
landed, so they carry glosses only; re-export after it lands (below).

## Feature parity vs the PHP app

PHP surface inventoried from source: home (corpus stats, 66 book cards,
coverage table); book tabs — Overview (authorial profiles, corpus
metrics), Lexicon (search lemma/gloss/Strong's, 100/page), Lexeme (forms,
examples), Mastery path (stages 1–6), Lesson (objective, explanation
scaffold, exercise, source note), Reader (one verse: text + token cards);
JSON API (`summary, books, book, lexicon, lessons, lesson, verse,
coverage`); CLI (`books, lexicon, verse, coverage`). Note: the PHP
`verse()` query returns syntax nodes and the API exposes them, but the
PHP reader never renders them.

| PHP feature | Desktop | Notes |
|---|---|---|
| Home: stats, book grid, coverage | ✅ ported | from `bibla-index.json` |
| Book overview: profiles, metrics | ✅ ported | |
| Lexicon search + paging | ✅ ported | same match fields, same 100/page, frequency order |
| Lexeme: forms, examples | ✅ ported | examples derived client-side from pack tokens (same 100 cap); glosses + semantic domains also shown |
| Mastery path stages 1–6 | ✅ ported | plus mark-done progress in localStorage (new; PHP had no user state) |
| Lesson detail | ✅ ported | plus grammar features (API had them; PHP page didn't render them) |
| Reader: verse text, token cards | ✅ ported | Hebrew RTL; prev/next verse added |
| Token detail | ✅ added | click a token: every decomposed field + link to its lexeme (data was in the API payload, unrendered in PHP) |
| Syntax nodes for a verse | ✅ added | collapsible list, depth-indented (API-only in PHP) |
| JSON API | ⛔ dropped | no server; the packs are the API now |
| CLI (`bin/bibla.php`) | ⛔ dropped | `tools/export_packs.py` covers data extraction; a query CLI can come back if wanted |
| Passkey gate / Poeta deploy | ⛔ dropped | local files, nothing to gate |
| Cross-book search | — | never existed in PHP; packs are book-scoped, so it would need an index pack extension |

## Layout

```text
index.html              built single-file app (33 KB) — open this
src/app.ts              TypeScript source (strict; no imports)
src/styles.css          styles (adapted from the PHP reader, no cream)
tools/build.py          tsc + inline CSS/JS -> index.html
tools/export_packs.py   read-only SQLite -> JSON pack exporter
data/                   sample packs: bibla-index.json, bibla-JHN.json, bibla-GEN.json
tests/smoke.mjs         Node smoke test over the built file + sample packs
package.json            build/export/test scripts; typescript devDependency
```

## Rebuild / re-export

```sh
npm install            # once, for typescript (or have tsc on PATH)
npm run build          # src -> index.html
npm test               # smoke test
python3 tools/export_packs.py --index JHN GEN   # sample packs
python3 tools/export_packs.py --all             # full export, all 66 books
```

The exporter opens both corpora read-only (`mode=ro`) at their
`~/workspace/repos/bibla_web/data/` paths and writes only into `data/`.

## What remains

- **Full data export** — deliberately not run yet. Run `--all` after the
  STEPBible definition layer lands in both DBs, so packs carry
  definitions from the first full export. Sample John/Genesis packs will
  be overwritten by that run.
- **Repo placement** — this folder is standalone (`~/workspace/bibla-desktop/`)
  pending Nate's word: its own repo (learning-app style), a folder in
  `bibla_web`, or elsewhere. Packs are large; if they go in git, consider
  gzipped packs or release assets rather than 66 raw JSONs.
- **Definition rendering polish** — the lexeme view renders definition
  fields generically until the real `lexicon_definitions` shape is known;
  tighten once it lands.
- Optional later: cross-book lexicon search via an index extension,
  syntax tree drawn as a tree (currently an indented list), POS glossary
  tooltips from `config/pos_glossary.json` in bibla_web.

## Verification

No headless browser on the build VM, so verification is Node-based:
`tests/smoke.mjs` extracts the script from the built `index.html`, runs it
against a DOM stub, ingests the real index + John + Genesis packs, and
renders every view, asserting on content: 66 book cards, John 1:1 Greek
text and token cards, λόγος lexicon search and lexeme page, stage-1
lesson path, lesson detail, mark-done progress round-trip through
localStorage, Genesis 1:1 with `dir="rtl"` and pointed Hebrew, syntax
nodes at both verses (13 in John 1:1, 8 in Genesis 1:1), token detail,
and rejection of a non-Bibla JSON. All passing. A real-browser visual
check is still owed before calling it done.

## Attribution

Data packs derive from the MACULA Greek and MACULA Hebrew Linguistic
Datasets (Clear-Bible / Biblica, CC BY 4.0), STEPBible TBESG/TBESH
lexicons (CC BY 4.0), and UBS SDBH domain labels (CC BY-SA 4.0).
See [ATTRIBUTION.md](ATTRIBUTION.md) for the full notices.
