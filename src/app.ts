/* Bibla Lingua — desktop port. Single-file build; data is distributed JSON:
   index, per-book overview, per-chapter tokens/syntax, per-book lexicon
   index + shards, per-book lesson path, shared lesson/definition shards.
   Over http(s) each view fetches only its file. On file:// the same files
   (or the whole exported data folder) load by picker, drag-and-drop, paste. */

type Row = Record<string, any>;
interface Verse { text: string; tokens: any[][] }

const $ = (s: string, el: ParentNode = document) => el.querySelector(s) as HTMLElement;
const esc = (v: any) => String(v ?? "—").replace(/[&<>"']/g,
  c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const num = (v: any) => Number(v ?? 0).toLocaleString("en-US");
const pad3 = (n: number) => String(n).padStart(3, "0");

const state = {
  index: null as Row | null,
  overviews: new Map<string, Row>(),
  chapters: new Map<string, Row>(),          // CODE:chapter
  lexiconIndexes: new Map<string, Row>(),    // CODE
  lexiconShards: new Map<string, Row>(),     // CODE:shard
  lessonPaths: new Map<string, Row>(),       // CODE
  lessonShards: new Map<string, Row>(),      // corpus:shard
  definitionShards: new Map<string, Row>(),  // corpus:prefix
  errors: [] as string[],
};
const failedFetches = new Set<string>();

/* ---------- progress (localStorage, keyed by stable book/lesson ids) ------ */
interface Progress { done: Record<string, boolean>; chapter: number; verse: number }
const progressKey = (code: string) => `bibla-progress:${code}`;
function getProgress(code: string): Progress {
  try {
    const raw = localStorage.getItem(progressKey(code));
    if (raw) return { done: {}, chapter: 1, verse: 1, ...JSON.parse(raw) };
  } catch { /* private mode etc. */ }
  return { done: {}, chapter: 1, verse: 1 };
}
function setProgress(code: string, p: Progress) {
  try { localStorage.setItem(progressKey(code), JSON.stringify(p)); } catch { }
}

/* ---------- data ingestion ------------------------------------------------- */
function tuplesToObjects(fields: string[], rows: any[][]): Row[] {
  return (rows ?? []).map(t => Object.fromEntries(fields.map((f, i) => [f, t[i]])));
}

function ingestLegacyPack(obj: Row): null {
  const code = obj.code;
  const corpusKey = obj.language === "grc" ? "grc" : "heb";
  const chaptersMeta: Row[] = [];
  for (const [ch, verses] of Object.entries(obj.chapters ?? {})) {
    const v = verses as Record<string, Verse>;
    chaptersMeta.push({ chapter: +ch, verses: Object.keys(v).map(Number).sort((a, b) => a - b),
      verse_count: Object.keys(v).length,
      token_count: Object.values(v).reduce((n, x) => n + x.tokens.length, 0) });
    state.chapters.set(`${code}:${ch}`, {
      format: "bibla-chapter", code, corpus: obj.corpus, corpus_key: corpusKey,
      language: obj.language, rtl: obj.rtl, chapter: +ch,
      tokenFields: obj.tokenFields, verses: v,
      syntaxFields: obj.syntaxFields,
      syntax: (obj.syntax ?? []).filter((n: any[]) => {
        const f = obj.syntaxFields as string[];
        return n[f.indexOf("start_chapter")] <= +ch && n[f.indexOf("end_chapter")] >= +ch;
      }),
    });
  }
  state.overviews.set(code, {
    format: "bibla-book-overview", code, corpus: obj.corpus,
    corpus_key: corpusKey, language: obj.language, rtl: obj.rtl,
    book: obj.book, chapters: chaptersMeta.sort((a, b) => a.chapter - b.chapter),
    metrics: obj.metrics ?? [], profiles: obj.profiles ?? [],
  });
  const entries = (obj.lexicon ?? []).map((e: Row) => ({ ...e, shard: 0,
    definitions: e.definition ? [e.definition] : [],
    definition_ids: [], examples: [] }));
  state.lexiconShards.set(`${code}:0`, { format: "bibla-lexicon-shard",
    code, corpus_key: corpusKey, rtl: obj.rtl, shard: 0, entries });
  state.lexiconIndexes.set(code, { format: "bibla-lexicon-index", code,
    corpus: obj.corpus, corpus_key: corpusKey, language: obj.language,
    rtl: obj.rtl, total: entries.length, shard_count: 1,
    entries: entries.map((e: Row) => ({ ...e })) });
  const blueprints = obj.lessons?.blueprints ?? {};
  state.lessonShards.set(`${corpusKey}:0`, { format: "bibla-lesson-shard",
    corpus_key: corpusKey, shard: 0, blueprints });
  state.lessonPaths.set(code, { format: "bibla-lessons", code,
    corpus: obj.corpus, corpus_key: corpusKey, language: obj.language,
    rtl: obj.rtl, path: (obj.lessons?.path ?? []).map((p: Row) => ({
      ...p, title: blueprints[p.lesson_id]?.title,
      domain: blueprints[p.lesson_id]?.domain,
      status: blueprints[p.lesson_id]?.status, blueprint_shard: 0 })) });
  return null;
}

function ingest(obj: any, name: string): string | null {
  if (!obj || typeof obj !== "object" || Array.isArray(obj))
    return `${name}: not a JSON object`;
  switch (obj.format) {
    case "bibla-index":
      if (!Array.isArray(obj.books)) return `${name}: index without books`;
      state.index = obj; return null;
    case "bibla-book-overview":
      if (!obj.code || !obj.book) return `${name}: overview without book`;
      state.overviews.set(obj.code, obj); return null;
    case "bibla-chapter":
      if (!obj.code || !obj.chapter || !obj.verses)
        return `${name}: chapter file missing code/chapter/verses`;
      state.chapters.set(`${obj.code}:${obj.chapter}`, obj); return null;
    case "bibla-lexicon-index":
      if (!obj.code || !Array.isArray(obj.entries))
        return `${name}: lexicon index missing entries`;
      if (obj.entryFields && Array.isArray(obj.entries[0]))
        obj.entries = tuplesToObjects(obj.entryFields, obj.entries);
      state.lexiconIndexes.set(obj.code, obj); return null;
    case "bibla-lexicon-shard":
      if (!obj.code || !Array.isArray(obj.entries))
        return `${name}: lexicon shard missing entries`;
      state.lexiconShards.set(`${obj.code}:${obj.shard ?? 0}`, obj); return null;
    case "bibla-lessons":
      if (!obj.code || !Array.isArray(obj.path))
        return `${name}: lessons file missing path`;
      if (obj.pathFields && Array.isArray(obj.path[0]))
        obj.path = tuplesToObjects(obj.pathFields, obj.path);
      state.lessonPaths.set(obj.code, obj); return null;
    case "bibla-lesson-shard":
      if (!obj.corpus_key || !obj.blueprints)
        return `${name}: lesson shard missing blueprints`;
      state.lessonShards.set(`${obj.corpus_key}:${obj.shard ?? 0}`, obj);
      return null;
    case "bibla-definition-shard":
      if (!obj.corpus_key || !obj.definitions)
        return `${name}: definition shard missing definitions`;
      state.definitionShards.set(`${obj.corpus_key}:${obj.prefix}`, obj);
      return null;
    case "bibla-book-pack":
      if (!obj.code) return `${name}: legacy pack without code`;
      return ingestLegacyPack(obj);
    default:
      return `${name}: not a Bibla data file (format ${obj.format ?? "missing"})`;
  }
}

async function loadFiles(files: FileList | File[]) {
  state.errors = [];
  let loaded = 0;
  for (const f of Array.from(files)) {
    if (!/\.json$/i.test(f.name)) continue;
    try {
      const err = ingest(JSON.parse(await f.text()), f.name);
      if (err) state.errors.push(err); else loaded++;
    } catch (e) { state.errors.push(`${f.name}: ${(e as Error).message}`); }
  }
  if (!loaded && !state.errors.length)
    state.errors.push("No JSON data files were found in that selection.");
  failedFetches.clear();
  if (isHttp() && typeof navigator !== "undefined" &&
    "serviceWorker" in navigator) {
  void navigator.serviceWorker.register("sw.js").catch(() => { });
}

void render();
}

const isHttp = () => location.protocol.startsWith("http");
async function fetchIngest(path: string): Promise<boolean> {
  if (!isHttp() || failedFetches.has(path)) return false;
  try {
    const r = await fetch(path);
    if (!r.ok) { failedFetches.add(path); return false; }
    const ok = ingest(await r.json(), path) === null;
    if (!ok) failedFetches.add(path);
    return ok;
  } catch { failedFetches.add(path); return false; }
}

const ensureIndex = async () =>
  !!state.index || fetchIngest("data/index.json");
const ensureOverview = async (code: string) =>
  state.overviews.has(code) ||
  fetchIngest(`data/books/${code}/overview.json`);
const ensureChapter = async (code: string, ch: number) =>
  state.chapters.has(`${code}:${ch}`) ||
  fetchIngest(`data/books/${code}/chapters/${pad3(ch)}.json`);
const ensureLexiconIndex = async (code: string) =>
  state.lexiconIndexes.has(code) ||
  fetchIngest(`data/books/${code}/lexicon/index.json`);
const ensureLexiconShard = async (code: string, shard: number) =>
  state.lexiconShards.has(`${code}:${shard}`) ||
  fetchIngest(`data/books/${code}/lexicon/${pad3(shard)}.json`);
const ensureLessons = async (code: string) =>
  state.lessonPaths.has(code) ||
  fetchIngest(`data/books/${code}/lessons.json`);
const ensureLessonShard = async (corpusKey: string, shard: number) =>
  state.lessonShards.has(`${corpusKey}:${shard}`) ||
  fetchIngest(`data/lessons/${corpusKey}/${pad3(shard)}.json`);

async function ensureDefinition(corpusKey: string, id: string): Promise<Row | null> {
  const prefix = id.slice(0, 3);
  const key = `${corpusKey}:${prefix}`;
  if (!state.definitionShards.has(key))
    await fetchIngest(`data/definitions/${corpusKey}/${prefix}.json`);
  return state.definitionShards.get(key)?.definitions?.[id] ?? null;
}

function lexemeSummary(code: string, r: Route): Row | undefined {
  return state.lexiconIndexes.get(code)?.entries.find((x: Row) =>
    x.lemma === r.lemma && String(x.strong) === r.strong && x.pos === r.pos &&
    (!r.lang || x.language === r.lang));
}

async function ensureRoute(r: Route): Promise<void> {
  if (!r.book) { await ensureIndex(); return; }
  await ensureOverview(r.book);
  const overview = state.overviews.get(r.book);
  if (r.view === "reader") await ensureChapter(r.book, r.chapter);
  else if (r.view === "lexicon") await ensureLexiconIndex(r.book);
  else if (r.view === "lexeme") {
    await ensureLexiconIndex(r.book);
    const s = lexemeSummary(r.book, r);
    if (s) await ensureLexiconShard(r.book, s.shard ?? 0);
  } else if (r.view === "lessons") await ensureLessons(r.book);
  else if (r.view === "lesson") {
    await ensureLessons(r.book);
    const p = state.lessonPaths.get(r.book)?.path
      .find((x: Row) => x.lesson_id === r.lesson);
    if (p && overview)
      await ensureLessonShard(overview.corpus_key, p.blueprint_shard ?? 0);
  }
}

function missingForRoute(r: Route): boolean {
  if (!r.book) return !state.index;
  const overview = state.overviews.get(r.book);
  if (!overview) return true;
  if (r.view === "reader") return !state.chapters.has(`${r.book}:${r.chapter}`);
  if (r.view === "lexicon") return !state.lexiconIndexes.has(r.book);
  if (r.view === "lexeme") {
    const s = lexemeSummary(r.book, r);
    return !s || !state.lexiconShards.has(`${r.book}:${s.shard ?? 0}`);
  }
  if (r.view === "lessons") return !state.lessonPaths.has(r.book);
  if (r.view === "lesson") {
    const p = state.lessonPaths.get(r.book)?.path
      .find((x: Row) => x.lesson_id === r.lesson);
    return !p || !state.lessonShards.has(
      `${overview.corpus_key}:${p.blueprint_shard ?? 0}`);
  }
  return false;
}

/* ---------- token / syntax helpers ----------------------------------------- */
function tok(chapter: Row, tuple: any[]): Row {
  const out: Row = {};
  chapter.tokenFields.forEach((f: string, i: number) => { out[f] = tuple[i]; });
  return out;
}
function verseOf(chapter: Row, vs: number): Verse | null {
  return chapter.verses?.[String(vs)] ?? null;
}
function verseList(overview: Row): [number, number][] {
  const out: [number, number][] = [];
  for (const c of overview.chapters ?? [])
    for (const v of c.verses ?? []) out.push([c.chapter, v]);
  return out;
}
function syntaxFor(chapter: Row, vs: number): Row[] {
  if (!chapter.syntax || !chapter.syntaxFields) return [];
  const f = chapter.syntaxFields as string[], ix = (n: string) => f.indexOf(n);
  return chapter.syntax
    .filter((n: any[]) => n[ix("start_chapter")] <= chapter.chapter &&
      n[ix("end_chapter")] >= chapter.chapter &&
      !(n[ix("start_chapter")] === chapter.chapter && n[ix("start_verse")] > vs) &&
      !(n[ix("end_chapter")] === chapter.chapter && n[ix("end_verse")] < vs))
    .map((n: any[]) => Object.fromEntries(f.map((k, i) => [k, n[i]])));
}

/* ---------- definitions ----------------------------------------------------- */
function formatArticle(text: string): string {
  let s = String(text ?? "")
    .replace(/<ref[^>]*>(.*?)<\/ref>/gi, "$1")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<(?!\/?(b|i|em|strong)\b)[^>]*>/gi, "");
  s = s.split(/(<\/?(?:b|i|em|strong)>)/gi)
    .map(part => /^<\/?(b|i|em|strong)>$/i.test(part)
      ? part.toLowerCase() : esc(part)).join("");
  return s.replace(/\n/g, "<br>");
}
function definitionHtml(def: Row, joinTier?: string): string {
  const meta = [def.strong, def.lemma, def.transliteration, def.morph,
                def.gloss, def.source, joinTier ? `join: ${joinTier}` : ""]
    .filter(Boolean).join(" · ");
  return `<article class="definition">
    <p class="definition-meta">${esc(meta)}</p>
    ${def.definition ? `<div class="definition-article">${
      formatArticle(def.definition)}</div>` : ""}
    ${def.senses?.length ? `<ol class="senses">${def.senses.map((s: Row) =>
      `<li><strong>${esc(s.marker)}</strong> ${esc(s.text)}</li>`).join("")}</ol>` : ""}
  </article>`;
}

/* ---------- routing -------------------------------------------------------- */
interface Route { book?: string; view: string; q: string; page: number;
  stage: number; chapter: number; verse: number; lemma: string;
  strong: string; pos: string; lang: string; lesson: string }
function route(): Route {
  const p = new URLSearchParams(location.hash.replace(/^#\/?/, ""));
  return {
    book: p.get("book")?.toUpperCase() || undefined,
    view: p.get("view") || "overview",
    q: p.get("q") || "", page: Math.max(1, +(p.get("page") || 1)),
    stage: Math.min(6, Math.max(1, +(p.get("stage") || 1))),
    chapter: Math.max(1, +(p.get("chapter") || 1)),
    verse: Math.max(1, +(p.get("verse") || 1)),
    lemma: p.get("lemma") || "", strong: p.get("strong") || "",
    pos: p.get("pos") || "", lang: p.get("lang") || "",
    lesson: p.get("lesson") || "",
  };
}
const link = (params: Record<string, string | number>) =>
  "#?" + new URLSearchParams(
    Object.entries(params).map(([k, v]) => [k, String(v)])).toString();
const strongLabel = (corpusKey: string, strong: any) =>
  `${corpusKey === "grc" ? "G" : "H"}${strong}`;

/* ---------- views ---------------------------------------------------------- */
function loaderHtml(): string {
  if (isHttp()) {
    return state.errors.length ? `<section class="loader">
      <ul class="errors">${state.errors.map(() =>
        `<li>Something could not be loaded. Check your connection and try again.</li>`).join("")}</ul>
    </section>` : "";
  }
  const loaded = [...state.overviews.keys()].sort();
  return `<details class="loader" ${state.errors.length ? "open" : ""}>
    <summary>Open local data</summary>
    <div>
      <span>${state.index ? "index loaded" : "no index yet"}${
        loaded.length ? ` · books opened: ${loaded.join(", ")}` : ""}${
        state.chapters.size ? ` · ${state.chapters.size} chapter file(s)` : ""}</span>
    </div>
    <div class="loader-actions">
      <label class="button" for="fileInput">Open data files…</label>
      <label class="button ghost" for="folderInput">Open data folder…</label>
      <button class="button ghost" id="pasteBtn" type="button">Paste JSON</button>
    </div>
    <input type="file" id="fileInput" accept=".json,application/json" multiple hidden>
    <input type="file" id="folderInput" webkitdirectory hidden>
    <p class="hint">Local fallback only: open the exported <code>data</code>
    folder, or drop individual JSON files (index, overview, chapter, lexicon,
    lessons) anywhere on this page. Nothing is uploaded.</p>
    ${state.errors.length ? `<ul class="errors">${state.errors.map(e =>
      `<li>${esc(e)}</li>`).join("")}</ul>` : ""}
    <div id="pasteBox" hidden>
      <textarea id="pasteText" rows="6" spellcheck="false"
        placeholder='{"format":"bibla-chapter",…}'></textarea>
      <button class="button" id="pasteLoad" type="button">Load pasted file</button>
    </div>
  </details>`;
}

function homeHtml(): string {
  if (!state.index && !state.overviews.size) {
    return `<section class="hero">
      <p class="eyebrow">Greek · Hebrew · Aramaic</p>
      <h1>A lexicon and learning path for every biblical book.</h1>
      <p class="lede">Open the corpus index to see all sixty-six books.
      Every Macula token is preserved, morphologically parsed, connected to
      syntax, placed in a per-book lexicon with STEPBible definitions, and
      mapped to an instructional blueprint.</p></section>`;
  }
  const s = state.index?.summary;
  const books: Row[] = state.index?.books ??
    [...state.overviews.values()].map(o => ({ ...o.book, _corpus: o.corpus }));
  return `
  <section class="hero">
    <p class="eyebrow">Complete Greek, Hebrew, and Aramaic biblical corpora</p>
    <h1>A lexicon and learning path for every biblical book.</h1>
    ${s ? `<div class="stats">
      <div><strong>${num(s.tokens)}</strong><span>tagged tokens</span></div>
      <div><strong>${num(s.lexemes)}</strong><span>book-lexeme entries</span></div>
      <div><strong>${num(s.syntax_nodes)}</strong><span>syntax nodes</span></div>
      <div><strong>${num(s.lessons)}</strong><span>lesson blueprints</span></div>
    </div>
    <p class="hint">${num(s.definitions)} STEPBible definitions joined to
      ${num(s.tokens_with_definition)} tokens
      (${esc(s.definition_token_coverage_percent)}%).</p>` : ""}
  </section>
  <section>
    <div class="section-heading"><h2>Sixty-six corpus books</h2>
      <p class="eyebrow">Greek New Testament · Hebrew Bible</p></div>
    <div class="book-grid">${books.map(b => {
      const have = state.overviews.has(b.code);
      return `<a class="book-card${have ? " loaded" : ""}"
        href="${link({ book: b.code })}">
        <span class="book-code">${esc(b.code)} · ${esc(b._corpus ?? "")}${
          have ? " · opened" : ""}</span>
        <h3>${esc(b.title)}</h3><p>${esc(b.genre)}</p>
        <dl><div><dt>Tokens</dt><dd>${num(b.token_count)}</dd></div>
        <div><dt>Lemmas</dt><dd>${num(b.lemma_count)}</dd></div></dl></a>`;
    }).join("")}</div>
  </section>
  ${state.index?.coverage ? `<section>
    <div class="section-heading"><h2>No linguistic domain left orphaned</h2>
      <p class="eyebrow">Coverage contract</p></div>
    <table><thead><tr><th>Domain</th><th>Items</th><th>Covered</th>
      <th>Coverage</th></tr></thead><tbody>
      ${state.index.coverage.map((c: Row) => `<tr><td>${esc(c.domain)}</td>
        <td>${num(c.item_count)}</td><td>${num(c.covered_count)}</td>
        <td>${esc(c.coverage_percent)}%</td></tr>`).join("")}
    </tbody></table></section>` : ""}`;
}

function bookShell(overview: Row, r: Route, inner: string): string {
  const b = overview.book;
  const tabs = [["overview", "Overview"], ["lexicon", "Lexicon"],
                ["lessons", "Mastery path"], ["reader", "Reader"]] as const;
  const active = r.view === "lexeme" ? "lexicon"
    : r.view === "lesson" ? "lessons" : r.view;
  return `
  <nav class="crumb"><a href="#/">Corpus</a><span>/</span>
    <strong>${esc(b.title)}</strong></nav>
  <section class="book-hero">
    <div><p class="eyebrow">${esc(overview.corpus)} · ${esc(b.tradition)} ·
      ${esc(b.genre)}</p><h1>${esc(b.title)}</h1>
      <p>${esc(b.authorship_note)}</p></div>
    <div class="mini-stats"><strong>${num(b.token_count)}</strong><span>tokens</span>
      <strong>${num(b.lemma_count)}</strong><span>lemmas</span></div>
  </section>
  <nav class="tabs">${tabs.map(([k, label]) =>
    `<a class="${active === k ? "active" : ""}"
       href="${link({ book: overview.code, view: k })}">${label}</a>`).join("")}
  </nav>${inner}`;
}

function overviewHtml(overview: Row): string {
  return `<section class="overview-grid">
    <div><div class="section-heading"><h2>Authorial profile</h2>
      <p class="eyebrow">Book-level pedagogy</p></div>
      ${(overview.profiles ?? []).map((p: Row) => `<article class="profile">
        <h3>${esc(p.title)}</h3><p>${esc(p.description)}</p>
        <small>${esc(p.pedagogical_value)}</small></article>`).join("") ||
        "<p>No profiles for this book.</p>"}
    </div>
    <aside><h2>Corpus metrics</h2><dl class="metric-list">
      ${(overview.metrics ?? []).map((m: Row) => `<div>
        <dt>${esc(String(m.metric).replace(/_/g, " "))}</dt>
        <dd>${m.unit === "ratio" ? Number(m.value).toFixed(3)
                                  : Number(m.value).toFixed(1)}</dd></div>`).join("")}
      </dl>
      <a class="button" href="${link({ book: overview.code, view: "lessons" })}">
        Begin mastery path</a></aside></section>`;
}

function lexiconHtml(overview: Row, lexIndex: Row, r: Route): string {
  const q = r.q.trim().toLowerCase();
  const all = (lexIndex.entries as Row[]).filter(e => !q ||
    e.lemma.toLowerCase().includes(q) ||
    String(e.head_gloss ?? "").toLowerCase().includes(q) ||
    String(e.strong).toLowerCase().includes(q) ||
    (e.definition_ids ?? []).join(" ").toLowerCase().includes(q));
  const per = 100, pages = Math.max(1, Math.ceil(all.length / per));
  const page = Math.min(r.page, pages);
  const entries = all.slice((page - 1) * per, page * per);
  return `<section>
    <div class="section-heading"><h2>${esc(overview.book.title)} lexicon</h2>
      <p class="eyebrow">Every lemma in context · ${num(all.length)} entries</p></div>
    <form class="search" id="lexSearch">
      <input name="q" value="${esc(r.q)}"
        placeholder="Lemma, gloss, or Strong number">
      <button>Search</button></form>
    <div class="table-wrap"><table><thead><tr><th>Lemma</th><th>Gloss</th>
      <th>POS</th><th>Tokens</th><th>Forms</th><th>First</th></tr></thead>
      <tbody>${entries.map(e => `<tr>
        <td><a class="orig" href="${link({ book: overview.code, view: "lexeme",
            lemma: e.lemma, strong: e.strong, pos: e.pos,
            ...(e.language ? { lang: e.language } : {}) })}">${esc(e.lemma)}</a>
          <small>${esc(strongLabel(overview.corpus_key, e.strong))}${
            e.language ? " · " + esc(e.language) : ""}</small></td>
        <td>${esc(e.head_gloss)}</td><td>${esc(e.pos)}</td>
        <td>${num(e.token_count)}</td><td>${num(e.form_count)}</td>
        <td>${esc(e.first_ref)}</td></tr>`).join("")}</tbody></table></div>
    <div class="pager">
      ${page > 1 ? `<a href="${link({ book: overview.code, view: "lexicon", q: r.q, page: page - 1 })}">← Previous</a>` : ""}
      <span>Page ${page} of ${pages}</span>
      ${page < pages ? `<a href="${link({ book: overview.code, view: "lexicon", q: r.q, page: page + 1 })}">Next →</a>` : ""}
    </div></section>`;
}

function lexemeHtml(overview: Row, e: Row | undefined): string {
  if (!e) return `<section class="empty"><h2>Lexeme not found</h2></section>`;
  const definitions = (e.definitions ?? []) as Row[];
  return `<section>
    <p class="eyebrow">Book lexeme</p>
    <h2 class="orig display-orig" ${overview.rtl ? 'dir="rtl"' : ""}>${esc(e.lemma)}</h2>
    <p class="lede">${esc(e.head_gloss ?? "No supplied gloss")} ·
      ${esc(strongLabel(overview.corpus_key, e.strong))} ·
      ${esc(e.pos)}${e.language ? " · " + esc(e.language) : ""}${
      e.transliterations?.length
        ? " · " + esc(e.transliterations.join(", ")) : ""}</p>
    <div class="stats compact">
      <div><strong>${num(e.token_count)}</strong><span>tokens</span></div>
      <div><strong>${num(e.form_count)}</strong><span>forms</span></div>
      <div><strong>${esc(e.first_ref)}</strong><span>first occurrence</span></div>
    </div>
    ${definitions.length ? `<h3>Definition</h3>${definitions.map((d, i) =>
      definitionHtml(d, e.definition_join_tiers?.[i])).join("")}`
      : `<h3>Definition</h3><p>No STEPBible definition is joined to this
         entry (named exception or unmatched segment); the book glosses
         below are the evidence carried.</p>`}
    ${e.glosses?.length ? `<h3>Glosses in this book</h3>
      <p>${e.glosses.map((g: string) => esc(g)).join(" · ")}</p>` : ""}
    ${e.domains?.length ? `<h3>Semantic domains</h3>
      <p>${e.domains.map((d: any) => esc(Array.isArray(d)
        ? (d[1] ? `${d[1]} (${d[0]})` : d[0]) : d)).join(" · ")}</p>` : ""}
    <h3>Inflected forms</h3><div class="chip-list">
      ${(e.forms ?? []).map((f: any[]) => `<span class="chip"><b class="orig">${esc(f[0])}</b>
        ${esc(f[1])} ×${num(f[2])}</span>`).join("")}</div>
    <h3>Examples</h3><div class="table-wrap"><table><thead><tr>
      <th>Reference</th><th>Form</th><th>Gloss</th><th>Morphology</th>
      <th>Role</th></tr></thead><tbody>
      ${(e.examples ?? []).map((x: any[]) => `<tr><td>${esc(x[0])}</td>
        <td class="orig">${esc(x[1])}</td><td>${esc(x[2])}</td>
        <td><code>${esc(x[3])}</code></td>
        <td>${esc(x[4])}</td></tr>`).join("")}
      </tbody></table></div></section>`;
}

function lessonsHtml(overview: Row, lessons: Row, r: Route): string {
  const prog = getProgress(overview.code);
  const path = (lessons.path as Row[]).filter(p => p.stage === r.stage);
  const doneCount = (lessons.path as Row[])
    .filter(p => prog.done[p.lesson_id]).length;
  return `<section>
    <div class="section-heading"><h2>Stage ${r.stage} learning path</h2>
      <p class="eyebrow">Novice to mastery · ${num(doneCount)} of
        ${num(lessons.path.length)} marked done in this book</p></div>
    <nav class="stage-nav">${[1, 2, 3, 4, 5, 6].map(i =>
      `<a class="${r.stage === i ? "active" : ""}"
         href="${link({ book: overview.code, view: "lessons", stage: i })}">${i}</a>`).join("")}
    </nav>
    <ol class="lesson-list">${path.map(p => `
      <li class="${prog.done[p.lesson_id] ? "done" : ""}">
        <a href="${link({ book: overview.code, view: "lesson", lesson: p.lesson_id })}">
          <span>${esc(p.domain ?? "")}</span>
          <strong>${esc(p.title ?? p.lesson_id)}</strong>
          <small>${num(p.occurrence_count)} occurrence${p.occurrence_count === 1 ? "" : "s"}${
            p.first_ref ? " · first at " + esc(p.first_ref) : ""}${
            prog.done[p.lesson_id] ? " · done" : ""}</small></a></li>`).join("")}
    </ol></section>`;
}

function lessonHtml(overview: Row, blueprint: Row | undefined, r: Route): string {
  if (!blueprint) return `<section class="empty"><h2>Lesson not found</h2>
    <p>${isHttp() ? "This lesson could not be loaded. Check your connection and try again."
      : "Its blueprint shard is not loaded yet."}</p></section>`;
  const prog = getProgress(overview.code);
  const done = !!prog.done[r.lesson];
  return `<article class="lesson">
    <p class="eyebrow">Stage ${esc(blueprint.stage)} · ${esc(blueprint.domain)} · ${esc(blueprint.status)}</p>
    <h2>${esc(blueprint.title)}</h2>
    <h3>Objective</h3><p>${esc(blueprint.objective)}</p>
    <h3>Explanation scaffold</h3><p>${esc(blueprint.explanation)}</p>
    <h3>Exercise</h3><p>${esc(blueprint.exercise_template)}</p>
    ${blueprint.features?.length ? `<h3>Features</h3><ul>${
      blueprint.features.map((f: Row) =>
      `<li><strong>${esc(f.title)}</strong> — ${esc(f.description)}</li>`).join("")}
      </ul>` : ""}
    <p><button class="button" id="toggleDone" type="button">
      ${done ? "Mark not done" : "Mark done"}</button></p>
    <footer>${esc(blueprint.source_note)}</footer></article>`;
}

function readerHtml(overview: Row, chapter: Row | undefined, r: Route): string {
  const list = verseList(overview);
  const idx = list.findIndex(([c, v]) => c === r.chapter && v === r.verse);
  const verse = chapter ? verseOf(chapter, r.verse) : null;
  const prev = idx > 0 ? list[idx - 1] : null;
  const next = idx >= 0 && idx < list.length - 1 ? list[idx + 1] : null;
  const refLink = (cv: [number, number] | null, label: string) => cv
    ? `<a class="button ghost" href="${link({ book: overview.code, view: "reader",
        chapter: cv[0], verse: cv[1] })}">${label}</a>` : "";
  if (!chapter || !verse) return `<section class="empty"><h2>Verse not found</h2>
    <p>${chapter ? `${esc(overview.book.title)} ${r.chapter} has no verse ${r.verse}.`
      : isHttp() ? "This chapter could not be loaded. Check your connection and try again."
      : `Chapter file <code>data/books/${esc(overview.code)}/chapters/${pad3(r.chapter)}.json</code> is not loaded yet.`}</p>
    ${refLink(list[0] ?? null, "Open first verse")}</section>`;
  const nodes = syntaxFor(chapter, r.verse);
  return `<section>
    <div class="section-heading">
      <h2>${esc(overview.code)} ${r.chapter}:${r.verse}</h2>
      <p class="eyebrow">Text-linked analysis</p></div>
    <form class="reference-form" id="refForm">
      <label>Chapter <input type="number" min="1" name="chapter" value="${r.chapter}"></label>
      <label>Verse <input type="number" min="1" name="verse" value="${r.verse}"></label>
      <button>Open</button>
      ${refLink(prev, "← Prev")}${refLink(next, "Next →")}
    </form>
    <p class="verse orig" lang="${overview.rtl ? "he" : "grc"}"
       ${overview.rtl ? 'dir="rtl"' : ""}>${esc(verse.text)}</p>
    <div class="token-grid">${verse.tokens.map((t, i) => {
      const d = tok(chapter, t);
      const rtl = overview.rtl || d.token_language;
      return `<article class="token" data-token="${i}" tabindex="0"
          ${rtl ? 'dir="rtl"' : ""}>
        <strong class="orig">${esc(d.surface)}</strong>
        <span>${esc(d.lemma)} · ${esc(d.gloss)}</span>
        <code>${esc(d.morph)}</code>
        <small>${esc(d.semantic_role ?? "")}${d.stem ? " · " + esc(d.stem) : ""}${
          d.state ? " · " + esc(d.state) : ""}${
          d.semantic_domain ? " · " + esc(d.semantic_domain) : ""}</small>
      </article>`;
    }).join("")}</div>
    <div id="tokenDetail"></div>
    ${nodes.length ? `<details class="syntax"><summary>Syntax nodes covering
      this verse (${nodes.length})</summary><ul>${nodes.map(n =>
      `<li style="margin-inline-start:${Number(n.depth ?? 0) * 1.2}em">
        <strong>${esc(n.node_class)}</strong>${n.node_type ? " · " + esc(n.node_type) : ""}
        ${n.semantic_role ? " · " + esc(n.semantic_role) : ""}
        ${n.clause_type ? " · " + esc(n.clause_type) : ""}
        <small>${esc(n.start_chapter)}:${esc(n.start_verse)}–${esc(n.end_chapter)}:${esc(n.end_verse)}${n.rule ? " · " + esc(n.rule) : ""}</small>
      </li>`).join("")}</ul></details>` : ""}
  </section>`;
}

function tokenDetailHtml(overview: Row, d: Row, definitions: Row[] = []): string {
  const skip = new Set(["surface", "after_text", "id", "parent_id"]);
  const fields = Object.entries(d).filter(([k, v]) =>
    !skip.has(k) && v !== null && v !== undefined && v !== "");
  const tiers = String(d.definition_join_tiers ?? "").split("|").filter(Boolean);
  return `<article class="token-detail">
    <h3 class="orig" ${overview.rtl ? 'dir="rtl"' : ""}>${esc(d.surface)}</h3>
    <dl class="metric-list">${fields.map(([k, v]) =>
      `<div><dt>${esc(k.replace(/_/g, " "))}</dt><dd>${esc(v)}</dd></div>`).join("")}
    </dl>
    ${definitions.length ? `<h3>Definition</h3>${definitions.map((def, i) =>
      definitionHtml(def, tiers[i])).join("")}`
      : d.definition_ids
        ? `<p class="hint">${isHttp()
            ? "The definition could not be loaded. Check your connection and try again."
            : "Definition shard not loaded yet; open the data folder to load it."}</p>`
        : `<p class="hint">No STEPBible definition is joined to this token.</p>`}
    <a class="button ghost" href="${link({ book: overview.code, view: "lexeme",
      lemma: d.lemma, strong: d.strong, pos: d.pos,
      ...(d.token_language ? { lang: d.token_language } : {}) })}">
      Open lexeme in ${esc(overview.book.title)}</a></article>`;
}

/* ---------- render + wiring ------------------------------------------------ */
function missingHtml(r: Route): string {
  const known = state.index?.books?.find((b: Row) => b.code === r.book);
  const path = !r.book ? "data/index.json"
    : `data/books/${r.book}/overview.json`;
  return `<section class="empty"><h1>${known ? esc(known.title) : esc(r.book ?? "Bibla Lingua")}</h1>
    <p>${isHttp()
      ? "This could not be loaded. Check your connection and try again."
      : `<code>${esc(path)}</code> is not loaded yet. Open the exported
         <code>data</code> folder above, or drop the file on this page.`}</p>
    <p><a href="#/">Return to the corpus</a></p></section>`;
}

function paint(r: Route) {
  let main: string;
  if (!r.book) {
    main = homeHtml();
    document.title = "Bibla Lingua";
  } else {
    const overview = state.overviews.get(r.book);
    if (!overview) {
      main = missingHtml(r);
      document.title = `${r.book} · Bibla Lingua`;
    } else {
      document.title = `${overview.book.title} · Bibla Lingua`;
      let inner: string;
      if (r.view === "lexicon") {
        const ix = state.lexiconIndexes.get(r.book);
        inner = ix ? lexiconHtml(overview, ix, r) : missingHtml(r);
      } else if (r.view === "lexeme") {
        const s = lexemeSummary(r.book, r);
        const shard = s ? state.lexiconShards.get(`${r.book}:${s.shard ?? 0}`) : undefined;
        const entry = shard?.entries.find((x: Row) => x.lemma === r.lemma &&
          String(x.strong) === r.strong && x.pos === r.pos &&
          (!r.lang || x.language === r.lang));
        inner = entry ? lexemeHtml(overview, entry)
          : s ? missingHtml(r) : lexemeHtml(overview, undefined);
      } else if (r.view === "lessons") {
        const lessons = state.lessonPaths.get(r.book);
        inner = lessons ? lessonsHtml(overview, lessons, r) : missingHtml(r);
      } else if (r.view === "lesson") {
        const p = state.lessonPaths.get(r.book)?.path
          .find((x: Row) => x.lesson_id === r.lesson);
        const shard = p ? state.lessonShards.get(
          `${overview.corpus_key}:${p.blueprint_shard ?? 0}`) : undefined;
        inner = lessonHtml(overview, shard?.blueprints?.[r.lesson], r);
      } else if (r.view === "reader") {
        inner = readerHtml(overview,
          state.chapters.get(`${r.book}:${r.chapter}`), r);
        const p = getProgress(r.book);
        if (p.chapter !== r.chapter || p.verse !== r.verse) {
          p.chapter = r.chapter; p.verse = r.verse; setProgress(r.book, p);
        }
      } else inner = overviewHtml(overview);
      main = bookShell(overview, r, inner);
    }
  }
  $("#app").innerHTML = loaderHtml() + main;
  wire(r);
  window.scrollTo(0, 0);
}

let renderSeq = 0;
async function render(): Promise<void> {
  const seq = ++renderSeq;
  const r = route();
  if (isHttp() && missingForRoute(r)) {
    $("#app").innerHTML = loaderHtml() +
      `<section class="empty loading"><h2>Loading…</h2>
       <p>One moment.</p></section>`;
    wire(r);
    await ensureRoute(r);
    if (seq !== renderSeq) return;
  }
  paint(r);
}

function wire(r: Route) {
  const input = document.querySelector("#fileInput") as HTMLInputElement | null;
  input?.addEventListener("change", () => {
    if (input.files) void loadFiles(input.files);
  });
  const folder = document.querySelector("#folderInput") as HTMLInputElement | null;
  folder?.addEventListener("change", () => {
    if (folder.files) void loadFiles(folder.files);
  });
  document.querySelector("#pasteBtn")?.addEventListener("click", () => {
    const box = $("#pasteBox"); box.hidden = !box.hidden;
  });
  $("#pasteLoad")?.addEventListener("click", () => {
    state.errors = [];
    try {
      const err = ingest(JSON.parse(
        ($("#pasteText") as HTMLTextAreaElement).value), "pasted JSON");
      if (err) state.errors.push(err);
    } catch (e) { state.errors.push(`pasted JSON: ${(e as Error).message}`); }
    failedFetches.clear();
    if (isHttp() && typeof navigator !== "undefined" &&
    "serviceWorker" in navigator) {
  void navigator.serviceWorker.register("sw.js").catch(() => { });
}

void render();
  });
  $("#lexSearch")?.addEventListener("submit", ev => {
    ev.preventDefault();
    const q = (ev.target as HTMLFormElement).querySelector("input")!.value;
    location.hash = link({ book: r.book!, view: "lexicon", q });
  });
  $("#refForm")?.addEventListener("submit", ev => {
    ev.preventDefault();
    const fd = new FormData(ev.target as HTMLFormElement);
    location.hash = link({ book: r.book!, view: "reader",
      chapter: Number(fd.get("chapter") || 1),
      verse: Number(fd.get("verse") || 1) });
  });
  $("#toggleDone")?.addEventListener("click", () => {
    const p = getProgress(r.book!);
    p.done[r.lesson] = !p.done[r.lesson];
    if (!p.done[r.lesson]) delete p.done[r.lesson];
    setProgress(r.book!, p);
    if (isHttp() && typeof navigator !== "undefined" &&
    "serviceWorker" in navigator) {
  void navigator.serviceWorker.register("sw.js").catch(() => { });
}

void render();
  });
  const overview = r.book ? state.overviews.get(r.book) : undefined;
  const chapter = r.book ? state.chapters.get(`${r.book}:${r.chapter}`) : undefined;
  if (overview && chapter && r.view === "reader") {
    document.querySelectorAll(".token").forEach(el => {
      const show = async () => {
        const verse = verseOf(chapter, r.verse)!;
        const d = tok(chapter, verse.tokens[Number((el as HTMLElement).dataset.token)]);
        const ids = String(d.definition_ids ?? "").split("|").filter(Boolean);
        const definitions = (await Promise.all(
          ids.map(id => ensureDefinition(overview.corpus_key, id))))
          .filter(Boolean) as Row[];
        $("#tokenDetail").innerHTML = tokenDetailHtml(overview, d, definitions);
        $("#tokenDetail").scrollIntoView({ behavior: "smooth", block: "nearest" });
      };
      el.addEventListener("click", () => void show());
      el.addEventListener("keydown", e => {
        if ((e as KeyboardEvent).key === "Enter") void show();
      });
    });
  }
}

document.addEventListener("dragover", e => e.preventDefault());
document.addEventListener("drop", e => {
  e.preventDefault();
  if (e.dataTransfer?.files.length) void loadFiles(e.dataTransfer.files);
});
window.addEventListener("hashchange", () => void render());

if (isHttp() && typeof navigator !== "undefined" &&
    "serviceWorker" in navigator) {
  void navigator.serviceWorker.register("sw.js").catch(() => { });
}

void render();
