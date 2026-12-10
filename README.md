# Bibla Lingua — desktop / GitHub Pages app (de-PHP'd)

A single-file HTML/TypeScript reader for the Bibla Lingua corpora. Live at
<https://elcafe7.github.io/bibla-desktop/>. No server code, no account, no
install: the app is `index.html`, and the corpus is distributed JSON under
`data/`, fetched one small file per view.

Progress (lessons marked done, last verse per book) is saved in the
browser's localStorage, keyed by stable book code and lesson id.

## Run it

- **GitHub Pages / any static host:** open the page and it is simply the
  website — no load step, no file picker, no JSON language in the
  interface. The home view opens straight into the sixty-six book cards;
  each view quietly fetches only its own small file (overview, one chapter,
  lexicon index/shard, lesson path/blueprint, definition shard) with a
  brief loading state. Fetched files are cached in memory, and `sw.js`
  (service worker, same-origin root scope) adds Cache Storage for repeat
  visits: app shell network-first, data files stale-while-revalidate so
  re-exports still arrive. Routes are deep-linkable and back-button
  friendly, e.g. `#?book=JHN&view=reader&chapter=1&verse=1`,
  `#?book=GEN&view=lexeme&lemma=…&strong=…&pos=…`,
  `#?book=JHN&view=lesson&lesson=…`.
- **`file://` fallback:** open `index.html`, expand the small **Open local
  data** affordance, and select the exported `data` folder, or open/drop
  individual JSON files, or paste one JSON file. Legacy per-book packs are
  still accepted and split in memory, but the distributed layout is the
  supported export.

## Distributed data layout

```text
data/index.json                              66 books, corpus totals, coverage
data/books/<CODE>/overview.json              book metadata, profiles, metrics,
                                             chapter/verse map
data/books/<CODE>/chapters/<NNN>.json        one chapter: verse text, token
                                             tuples, intersecting syntax nodes
data/books/<CODE>/lexicon/index.json         searchable lexeme summaries
data/books/<CODE>/lexicon/<NNN>.json         size-bounded lexeme shards:
                                             forms, examples (first 50),
                                             glosses, labelled domains, and
                                             joined STEPBible definition
                                             article(s) + senses
data/books/<CODE>/lessons.json               ordered per-book lesson path
data/lessons/<grc|heb>/<NNN>.json            shared lesson-blueprint shards
data/definitions/<grc|heb>/<G00|H00>.json    shared definition shards,
                                             fetched for token detail
```

Full export measured 2026-12-10 from the definition-carrying databases:

| Files | Count | Size |
|---|---:|---:|
| Index | 1 | 29 KB |
| Book overviews | 66 | 0.3 MB |
| Chapter files | 1,189 | 192.3 MB |
| Lexicon indexes | 66 | 5.8 MB |
| Lexicon shards | 409 | 114.6 MB |
| Lesson paths | 66 | 9.1 MB |
| Lesson-blueprint shards | 19 | 5.7 MB |
| Definition shards | 145 | 8.7 MB |
| **Total** | **1,961** | **336.5 MB** |

Largest single fetch: `data/books/PSA/chapters/119.json`, 576 KB raw.
Median chapter file: 149 KB raw. GitHub Pages gzips JSON in transit, so
wire sizes are much smaller. Token and syntax rows are tuples with field
headers; lexicon/lesson summaries are tuples too. Lexicon and blueprint
shards are packed to a ~320 KB target.

Definitions: 13,730 STEPBible TBESG/TBESH articles are joined in the
databases to 610,484 of 613,690 tokens (99.478% overall; Greek 99.999%,
Hebrew 99.33%). Lexeme shards embed the joined article(s) and senses;
chapter tokens carry `definition_ids` + join tiers, and token detail
fetches the shared definition shard. Entries/tokens with no joined
definition say so rather than showing a wrong article.

## Features

Ported from the PHP reader: home (corpus stats, 66 book cards, coverage),
book overview (authorial profiles, metrics), lexicon search/paging,
lexeme forms/examples, mastery path stages 1–6, lesson detail, and the
one-verse reader with token cards. Added from data the PHP API already
exposed: click-a-token detail with every decomposed field plus its
STEPBible definition, syntax nodes per verse, and mark-done progress.
Hebrew renders RTL; routing is hash-based, so static hosting needs no
rewrites. Dropped: JSON API, CLI, and passkey gate — a static desktop app
needs none of them; the distributed files are the API now.

## Rebuild / re-export

```sh
npm run build                          # src/app.ts + styles -> index.html
npm test                               # Node smoke test
python3 tools/export_packs.py JHN GEN  # sample books + shared shards
python3 tools/export_packs.py --all    # full distributed export, 66 books
```

The exporter opens both corpora read-only (`mode=ro`) at
`~/workspace/repos/bibla_web/data/bibla_lingua.sqlite` and
`bibla_lingua_semitic.sqlite`, and writes only into `data/`. A full export
clears `data/` first, so stale layouts (including the old
`bibla-<CODE>.json` packs) do not survive.

## Verification

`tests/smoke.mjs` runs the built `index.html` script in Node against a DOM
stub with a fetch stub over the real distributed files, and renders: a
hosted deep link straight into John 1:1 with no load UI or JSON/pack
language, home with 66 book
cards, John overview, John 1:1 reader + syntax, λόγος lexicon search,
lexeme with STEPBible definition article, lesson path/detail, mark-done
progress round-trip, Genesis 1:1 RTL reader + lexicon, token detail with
definition, and rejection of non-Bibla / malformed legacy JSON. A
real-browser visual check is still worthwhile after each Pages deploy.

## Attribution

Data derives from the MACULA Greek and MACULA Hebrew Linguistic Datasets
(Clear-Bible / Biblica, CC BY 4.0), STEPBible TBESG/TBESH lexicons
(CC BY 4.0), and UBS SDBH domain labels (CC BY-SA 4.0). See
[ATTRIBUTION.md](ATTRIBUTION.md) for the full notices.
