/* Bibla Lingua — desktop port. Single-file build; data arrives as JSON packs
   (bibla-index.json + bibla-<CODE>.json) via file picker, drag-and-drop,
   paste, or fetch from a sibling data/ folder when served over http(s). */

type Row = Record<string, any>;
interface Pack {
  format: string; version: number; id: string; code?: string;
  corpus?: string; language?: string; rtl?: boolean;
  book?: Row; metrics?: Row[]; profiles?: Row[];
  tokenFields?: string[]; chapters?: Record<string, Record<string, Verse>>;
  syntaxFields?: string[]; syntax?: any[][]; lexicon?: LexEntry[];
  lessons?: { path: Row[]; blueprints: Record<string, Row> };
  summary?: Row; books?: Row[]; coverage?: Row[];
}
interface Verse { text: string; tokens: any[][] }
interface LexEntry extends Row { forms: any[][] }

const $ = (s: string, el: ParentNode = document) => el.querySelector(s) as HTMLElement;
const esc = (v: any) => String(v ?? "—").replace(/[&<>"']/g,
  c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const num = (v: any) => Number(v ?? 0).toLocaleString("en-US");

const state = {
  index: null as Pack | null,
  packs: new Map<string, Pack>(),
  errors: [] as string[],
};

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

/* ---------- pack loading --------------------------------------------------- */
function ingest(obj: any, name: string): string | null {
  if (!obj || typeof obj !== "object") return `${name}: not a JSON object`;
  if (obj.format === "bibla-index") { state.index = obj as Pack; return null; }
  if (obj.format === "bibla-book-pack" && obj.code) {
    state.packs.set(obj.code, obj as Pack); return null;
  }
  return `${name}: not a Bibla pack (expected bibla-index.json or bibla-<CODE>.json)`;
}
async function loadFiles(files: FileList | File[]) {
  state.errors = [];
  for (const f of Array.from(files)) {
    try {
      const err = ingest(JSON.parse(await f.text()), f.name);
      if (err) state.errors.push(err);
    } catch (e) { state.errors.push(`${f.name}: ${(e as Error).message}`); }
  }
  render();
}
async function tryFetch(path: string): Promise<boolean> {
  try {
    const r = await fetch(path);
    if (!r.ok) return false;
    return ingest(await r.json(), path) === null;
  } catch { return false; }
}

/* ---------- token helpers -------------------------------------------------- */
function tok(pack: Pack, tuple: any[]): Row {
  const out: Row = {};
  pack.tokenFields!.forEach((f, i) => { out[f] = tuple[i]; });
  return out;
}
function verseOf(pack: Pack, ch: number, vs: number): Verse | null {
  return pack.chapters?.[String(ch)]?.[String(vs)] ?? null;
}
function verseList(pack: Pack): [number, number][] {
  const out: [number, number][] = [];
  for (const ch of Object.keys(pack.chapters ?? {}).map(Number).sort((a, b) => a - b))
    for (const vs of Object.keys(pack.chapters![String(ch)]).map(Number).sort((a, b) => a - b))
      out.push([ch, vs]);
  return out;
}
function syntaxFor(pack: Pack, ch: number, vs: number): Row[] {
  if (!pack.syntax || !pack.syntaxFields) return [];
  const f = pack.syntaxFields, ix = (n: string) => f.indexOf(n);
  return pack.syntax
    .filter(n => n[ix("start_chapter")] <= ch && n[ix("end_chapter")] >= ch &&
                 n[ix("start_verse")] <= vs && n[ix("end_verse")] >= vs)
    .map(n => Object.fromEntries(f.map((k, i) => [k, n[i]])));
}
function examples(pack: Pack, e: LexEntry, limit = 100): Row[] {
  const out: Row[] = [];
  for (const [ch, vs] of verseList(pack)) {
    for (const t of verseOf(pack, ch, vs)!.tokens) {
      const d = tok(pack, t);
      if (d.lemma === e.lemma && String(d.strong) === String(e.strong) &&
          d.pos === e.pos &&
          (!e.language || !d.token_language || d.token_language === e.language)) {
        out.push(d);
        if (out.length >= limit) return out;
      }
    }
  }
  return out;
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

/* ---------- views ---------------------------------------------------------- */
function loaderHtml(): string {
  const loaded = [...state.packs.keys()].sort();
  return `<section class="loader">
    <div>
      <strong>Data packs</strong>
      <span>${state.index ? "index loaded" : "no index yet"}${
        loaded.length ? ` · books loaded: ${loaded.join(", ")}` : ""}</span>
    </div>
    <div class="loader-actions">
      <label class="button" for="fileInput">Open pack files…</label>
      <button class="button ghost" id="pasteBtn" type="button">Paste JSON</button>
    </div>
    <input type="file" id="fileInput" accept=".json,application/json" multiple hidden>
    <p class="hint">Drop <code>bibla-index.json</code> and <code>bibla-&lt;CODE&gt;.json</code>
    book packs anywhere on this page. Nothing is uploaded; packs stay on this machine.</p>
    ${state.errors.length ? `<ul class="errors">${state.errors.map(e =>
      `<li>${esc(e)}</li>`).join("")}</ul>` : ""}
    <div id="pasteBox" hidden>
      <textarea id="pasteText" rows="6" spellcheck="false"
        placeholder='{"format":"bibla-book-pack",…}'></textarea>
      <button class="button" id="pasteLoad" type="button">Load pasted pack</button>
    </div>
  </section>`;
}

function homeHtml(): string {
  if (!state.index && !state.packs.size) {
    return `<section class="hero">
      <p class="eyebrow">Greek · Hebrew · Aramaic</p>
      <h1>A lexicon and learning path for every biblical book.</h1>
      <p class="lede">Open the corpus index pack to see all sixty-six books,
      then open a book pack to read it. Every Macula token is preserved,
      morphologically parsed, connected to syntax, placed in a per-book
      lexicon, and mapped to an instructional blueprint.</p></section>`;
  }
  const s = state.index?.summary;
  const books: Row[] = state.index?.books ??
    [...state.packs.values()].map(p => ({ ...p.book, _corpus: p.corpus }));
  return `
  <section class="hero">
    <p class="eyebrow">Complete Greek, Hebrew, and Aramaic biblical corpora</p>
    <h1>A lexicon and learning path for every biblical book.</h1>
    ${s ? `<div class="stats">
      <div><strong>${num(s.tokens)}</strong><span>tagged tokens</span></div>
      <div><strong>${num(s.lexemes)}</strong><span>book-lexeme entries</span></div>
      <div><strong>${num(s.syntax_nodes)}</strong><span>syntax nodes</span></div>
      <div><strong>${num(s.lessons)}</strong><span>lesson blueprints</span></div>
    </div>` : ""}
  </section>
  <section>
    <div class="section-heading"><h2>Sixty-six corpus books</h2>
      <p class="eyebrow">Greek New Testament · Hebrew Bible</p></div>
    <div class="book-grid">${books.map(b => {
      const have = state.packs.has(b.code);
      return `<a class="book-card${have ? " loaded" : ""}"
        href="${link({ book: b.code })}">
        <span class="book-code">${esc(b.code)} · ${esc(b._corpus ?? "")}${
          have ? " · pack loaded" : ""}</span>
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
      ${state.index.coverage.map(c => `<tr><td>${esc(c.domain)}</td>
        <td>${num(c.item_count)}</td><td>${num(c.covered_count)}</td>
        <td>${esc(c.coverage_percent)}%</td></tr>`).join("")}
    </tbody></table></section>` : ""}`;
}

function bookShell(pack: Pack, r: Route, inner: string): string {
  const b = pack.book!;
  const tabs = [["overview", "Overview"], ["lexicon", "Lexicon"],
                ["lessons", "Mastery path"], ["reader", "Reader"]] as const;
  const active = r.view === "lexeme" ? "lexicon"
    : r.view === "lesson" ? "lessons" : r.view;
  return `
  <nav class="crumb"><a href="#/">Corpus</a><span>/</span>
    <strong>${esc(b.title)}</strong></nav>
  <section class="book-hero">
    <div><p class="eyebrow">${esc(pack.corpus)} · ${esc(b.tradition)} ·
      ${esc(b.genre)}</p><h1>${esc(b.title)}</h1>
      <p>${esc(b.authorship_note)}</p></div>
    <div class="mini-stats"><strong>${num(b.token_count)}</strong><span>tokens</span>
      <strong>${num(b.lemma_count)}</strong><span>lemmas</span></div>
  </section>
  <nav class="tabs">${tabs.map(([k, label]) =>
    `<a class="${active === k ? "active" : ""}"
       href="${link({ book: pack.code!, view: k })}">${label}</a>`).join("")}
  </nav>${inner}`;
}

function overviewHtml(pack: Pack): string {
  return `<section class="overview-grid">
    <div><div class="section-heading"><h2>Authorial profile</h2>
      <p class="eyebrow">Book-level pedagogy</p></div>
      ${(pack.profiles ?? []).map(p => `<article class="profile">
        <h3>${esc(p.title)}</h3><p>${esc(p.description)}</p>
        <small>${esc(p.pedagogical_value)}</small></article>`).join("") ||
        "<p>No profiles in this pack.</p>"}
    </div>
    <aside><h2>Corpus metrics</h2><dl class="metric-list">
      ${(pack.metrics ?? []).map(m => `<div>
        <dt>${esc(String(m.metric).replace(/_/g, " "))}</dt>
        <dd>${m.unit === "ratio" ? Number(m.value).toFixed(3)
                                  : Number(m.value).toFixed(1)}</dd></div>`).join("")}
      </dl>
      <a class="button" href="${link({ book: pack.code!, view: "lessons" })}">
        Begin mastery path</a></aside></section>`;
}

function lexiconHtml(pack: Pack, r: Route): string {
  const q = r.q.trim().toLowerCase();
  const all = (pack.lexicon ?? []).filter(e => !q ||
    e.lemma.toLowerCase().includes(q) ||
    String(e.head_gloss ?? "").toLowerCase().includes(q) ||
    String(e.strong).toLowerCase().includes(q));
  const per = 100, pages = Math.max(1, Math.ceil(all.length / per));
  const page = Math.min(r.page, pages);
  const entries = all.slice((page - 1) * per, page * per);
  return `<section>
    <div class="section-heading"><h2>${esc(pack.book!.title)} lexicon</h2>
      <p class="eyebrow">Every lemma in context · ${num(all.length)} entries</p></div>
    <form class="search" id="lexSearch">
      <input name="q" value="${esc(r.q)}"
        placeholder="Lemma, gloss, or Strong number">
      <button>Search</button></form>
    <div class="table-wrap"><table><thead><tr><th>Lemma</th><th>Gloss</th>
      <th>POS</th><th>Tokens</th><th>Forms</th><th>First</th></tr></thead>
      <tbody>${entries.map(e => `<tr>
        <td><a class="orig" href="${link({ book: pack.code!, view: "lexeme",
            lemma: e.lemma, strong: e.strong, pos: e.pos,
            ...(e.language ? { lang: e.language } : {}) })}">${esc(e.lemma)}</a>
          <small>${e.language ? esc(String(e.language).toUpperCase()) + " · " : "G"}${esc(e.strong)}</small></td>
        <td>${esc(e.head_gloss)}</td><td>${esc(e.pos)}</td>
        <td>${num(e.token_count)}</td><td>${num(e.form_count)}</td>
        <td>${esc(e.first_ref)}</td></tr>`).join("")}</tbody></table></div>
    <div class="pager">
      ${page > 1 ? `<a href="${link({ book: pack.code!, view: "lexicon", q: r.q, page: page - 1 })}">← Previous</a>` : ""}
      <span>Page ${page} of ${pages}</span>
      ${page < pages ? `<a href="${link({ book: pack.code!, view: "lexicon", q: r.q, page: page + 1 })}">Next →</a>` : ""}
    </div></section>`;
}

function lexemeHtml(pack: Pack, r: Route): string {
  const e = (pack.lexicon ?? []).find(x => x.lemma === r.lemma &&
    String(x.strong) === r.strong && x.pos === r.pos &&
    (!r.lang || x.language === r.lang));
  if (!e) return `<section class="empty"><h2>Lexeme not found</h2></section>`;
  const ex = examples(pack, e);
  const def = e.definition as Row | undefined;
  return `<section>
    <p class="eyebrow">Book lexeme</p>
    <h2 class="orig display-orig" ${pack.rtl ? 'dir="rtl"' : ""}>${esc(e.lemma)}</h2>
    <p class="lede">${esc(e.head_gloss ?? "No supplied gloss")} ·
      ${e.language ? esc(String(e.language).toUpperCase()) : "G"}${esc(e.strong)} ·
      ${esc(e.pos)}${e.transliterations?.length
        ? " · " + esc(e.transliterations.join(", ")) : ""}</p>
    <div class="stats compact">
      <div><strong>${num(e.token_count)}</strong><span>tokens</span></div>
      <div><strong>${num(e.form_count)}</strong><span>forms</span></div>
      <div><strong>${esc(e.first_ref)}</strong><span>first occurrence</span></div>
    </div>
    ${def ? `<h3>Definition</h3><article class="definition">${
      Object.entries(def).map(([k, v]) =>
        `<p><strong>${esc(k.replace(/_/g, " "))}:</strong> ${esc(
          typeof v === "object" ? JSON.stringify(v) : v)}</p>`).join("")}
      </article>` : ""}
    ${e.glosses?.length ? `<h3>Glosses in this book</h3>
      <p>${e.glosses.map((g: string) => esc(g)).join(" · ")}</p>` : ""}
    ${e.domains?.length ? `<h3>Semantic domains</h3>
      <p>${e.domains.map((d: string) => esc(d)).join(" · ")}</p>` : ""}
    <h3>Inflected forms</h3><div class="chip-list">
      ${e.forms.map(f => `<span class="chip"><b class="orig">${esc(f[0])}</b>
        ${esc(f[1])} ×${num(f[2])}</span>`).join("")}</div>
    <h3>Examples</h3><div class="table-wrap"><table><thead><tr>
      <th>Reference</th><th>Form</th><th>Gloss</th><th>Morphology</th>
      <th>Role</th></tr></thead><tbody>
      ${ex.map(x => `<tr><td>${esc(x.ref)}</td>
        <td class="orig">${esc(x.surface)}</td><td>${esc(x.gloss)}</td>
        <td><code>${esc(x.morph)}</code></td>
        <td>${esc(x.semantic_role)}</td></tr>`).join("")}
      </tbody></table></div></section>`;
}

function lessonsHtml(pack: Pack, r: Route): string {
  const prog = getProgress(pack.code!);
  const path = (pack.lessons?.path ?? []).filter(p => p.stage === r.stage);
  const doneCount = (pack.lessons?.path ?? [])
    .filter(p => prog.done[p.lesson_id]).length;
  return `<section>
    <div class="section-heading"><h2>Stage ${r.stage} learning path</h2>
      <p class="eyebrow">Novice to mastery · ${num(doneCount)} of
        ${num(pack.lessons?.path.length)} marked done in this book</p></div>
    <nav class="stage-nav">${[1, 2, 3, 4, 5, 6].map(i =>
      `<a class="${r.stage === i ? "active" : ""}"
         href="${link({ book: pack.code!, view: "lessons", stage: i })}">${i}</a>`).join("")}
    </nav>
    <ol class="lesson-list">${path.map(p => {
      const b = pack.lessons!.blueprints[p.lesson_id] ?? {};
      return `<li class="${prog.done[p.lesson_id] ? "done" : ""}">
        <a href="${link({ book: pack.code!, view: "lesson", lesson: p.lesson_id })}">
          <span>${esc(b.domain ?? "")}</span>
          <strong>${esc(b.title ?? p.lesson_id)}</strong>
          <small>${num(p.occurrence_count)} occurrence${p.occurrence_count === 1 ? "" : "s"}${
            p.first_ref ? " · first at " + esc(p.first_ref) : ""}${
            prog.done[p.lesson_id] ? " · done" : ""}</small></a></li>`;
    }).join("")}</ol></section>`;
}

function lessonHtml(pack: Pack, r: Route): string {
  const b = pack.lessons?.blueprints[r.lesson];
  if (!b) return `<section class="empty"><h2>Lesson not found</h2></section>`;
  const prog = getProgress(pack.code!);
  const done = !!prog.done[r.lesson];
  return `<article class="lesson">
    <p class="eyebrow">Stage ${esc(b.stage)} · ${esc(b.domain)} · ${esc(b.status)}</p>
    <h2>${esc(b.title)}</h2>
    <h3>Objective</h3><p>${esc(b.objective)}</p>
    <h3>Explanation scaffold</h3><p>${esc(b.explanation)}</p>
    <h3>Exercise</h3><p>${esc(b.exercise_template)}</p>
    ${b.features?.length ? `<h3>Features</h3><ul>${b.features.map((f: Row) =>
      `<li><strong>${esc(f.title)}</strong> — ${esc(f.description)}</li>`).join("")}
      </ul>` : ""}
    <p><button class="button" id="toggleDone" type="button">
      ${done ? "Mark not done" : "Mark done"}</button></p>
    <footer>${esc(b.source_note)}</footer></article>`;
}

function readerHtml(pack: Pack, r: Route): string {
  const list = verseList(pack);
  const idx = list.findIndex(([c, v]) => c === r.chapter && v === r.verse);
  const verse = verseOf(pack, r.chapter, r.verse);
  const prev = idx > 0 ? list[idx - 1] : null;
  const next = idx >= 0 && idx < list.length - 1 ? list[idx + 1] : null;
  const refLink = (cv: [number, number] | null, label: string) => cv
    ? `<a class="button ghost" href="${link({ book: pack.code!, view: "reader",
        chapter: cv[0], verse: cv[1] })}">${label}</a>` : "";
  if (!verse) return `<section class="empty"><h2>Verse not found</h2>
    <p>${esc(pack.book!.title)} has chapters 1–${esc(pack.book!.chapter_count)}.</p>
    ${refLink(list[0] ?? null, "Open first verse")}</section>`;
  const nodes = syntaxFor(pack, r.chapter, r.verse);
  return `<section>
    <div class="section-heading">
      <h2>${esc(pack.code)} ${r.chapter}:${r.verse}</h2>
      <p class="eyebrow">Text-linked analysis</p></div>
    <form class="reference-form" id="refForm">
      <label>Chapter <input type="number" min="1" name="chapter" value="${r.chapter}"></label>
      <label>Verse <input type="number" min="1" name="verse" value="${r.verse}"></label>
      <button>Open</button>
      ${refLink(prev, "← Prev")}${refLink(next, "Next →")}
    </form>
    <p class="verse orig" lang="${pack.rtl ? "he" : "grc"}"
       ${pack.rtl ? 'dir="rtl"' : ""}>${esc(verse.text)}</p>
    <div class="token-grid">${verse.tokens.map((t, i) => {
      const d = tok(pack, t);
      const rtl = pack.rtl || d.token_language;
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

function tokenDetailHtml(pack: Pack, d: Row): string {
  const skip = new Set(["surface", "after_text", "id", "parent_id"]);
  const fields = Object.entries(d).filter(([k, v]) =>
    !skip.has(k) && v !== null && v !== undefined && v !== "");
  return `<article class="token-detail">
    <h3 class="orig" ${pack.rtl ? 'dir="rtl"' : ""}>${esc(d.surface)}</h3>
    <dl class="metric-list">${fields.map(([k, v]) =>
      `<div><dt>${esc(k.replace(/_/g, " "))}</dt><dd>${esc(v)}</dd></div>`).join("")}
    </dl>
    <a class="button ghost" href="${link({ book: pack.code!, view: "lexeme",
      lemma: d.lemma, strong: d.strong, pos: d.pos,
      ...(d.token_language ? { lang: d.token_language } : {}) })}">
      Open lexeme in ${esc(pack.book!.title)}</a></article>`;
}

/* ---------- render + wiring ------------------------------------------------ */
function render() {
  const r = route();
  let main: string;
  if (!r.book) {
    main = homeHtml();
    document.title = "Bibla Lingua";
  } else {
    const pack = state.packs.get(r.book);
    if (!pack) {
      const known = state.index?.books?.find(b => b.code === r.book);
      main = `<section class="empty"><h1>${known ? esc(known.title) : esc(r.book)}</h1>
        <p>The <code>bibla-${esc(r.book)}.json</code> pack is not loaded yet.
        Open it above, or drop it on this page.</p>
        <p><a href="#/">Return to the corpus</a></p></section>`;
      document.title = `${r.book} · Bibla Lingua`;
    } else {
      document.title = `${pack.book!.title} · Bibla Lingua`;
      const inner =
        r.view === "lexicon" ? lexiconHtml(pack, r) :
        r.view === "lexeme" ? lexemeHtml(pack, r) :
        r.view === "lessons" ? lessonsHtml(pack, r) :
        r.view === "lesson" ? lessonHtml(pack, r) :
        r.view === "reader" ? readerHtml(pack, r) :
        overviewHtml(pack);
      main = bookShell(pack, r, inner);
      if (r.view === "reader") {
        const p = getProgress(r.book);
        if (p.chapter !== r.chapter || p.verse !== r.verse) {
          p.chapter = r.chapter; p.verse = r.verse; setProgress(r.book, p);
        }
      }
    }
  }
  $("#app").innerHTML = loaderHtml() + main;
  wire(r);
  window.scrollTo(0, 0);
}

function wire(r: Route) {
  const input = $("#fileInput") as HTMLInputElement;
  input.addEventListener("change", () => {
    if (input.files) void loadFiles(input.files);
  });
  $("#pasteBtn").addEventListener("click", () => {
    const box = $("#pasteBox"); box.hidden = !box.hidden;
  });
  $("#pasteLoad")?.addEventListener("click", () => {
    state.errors = [];
    try {
      const err = ingest(JSON.parse(
        ($("#pasteText") as HTMLTextAreaElement).value), "pasted JSON");
      if (err) state.errors.push(err);
    } catch (e) { state.errors.push(`pasted JSON: ${(e as Error).message}`); }
    render();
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
    render();
  });
  const pack = r.book ? state.packs.get(r.book) : undefined;
  if (pack && r.view === "reader") {
    document.querySelectorAll(".token").forEach(el => {
      const show = () => {
        const verse = verseOf(pack, r.chapter, r.verse)!;
        const d = tok(pack, verse.tokens[Number((el as HTMLElement).dataset.token)]);
        $("#tokenDetail").innerHTML = tokenDetailHtml(pack, d);
        $("#tokenDetail").scrollIntoView({ behavior: "smooth", block: "nearest" });
      };
      el.addEventListener("click", show);
      el.addEventListener("keydown", e => {
        if ((e as KeyboardEvent).key === "Enter") show();
      });
    });
  }
}

document.addEventListener("dragover", e => e.preventDefault());
document.addEventListener("drop", e => {
  e.preventDefault();
  if (e.dataTransfer?.files.length) void loadFiles(e.dataTransfer.files);
});
window.addEventListener("hashchange", render);

void (async () => {
  render();
  // When served over http(s), pick up sibling packs automatically.
  if (location.protocol.startsWith("http")) {
    if (await tryFetch("data/bibla-index.json")) render();
    const r = route();
    if (r.book && !state.packs.has(r.book) &&
        await tryFetch(`data/bibla-${r.book}.json`)) render();
  }
})();
