/* Smoke test: run the built index.html script in Node with a DOM stub,
   ingest distributed data files, and render every view. */
import { readFileSync } from "node:fs";
import vm from "node:vm";
import assert from "node:assert";

const root = new URL("..", import.meta.url).pathname;
const html = readFileSync(root + "index.html", "utf8");
const js = html.match(/<script>\n"use strict";\n([\s\S]*)\n<\/script>/)[1];

const els = new Map();
function el() {
  return { innerHTML: "", hidden: true, files: null, value: "",
           addEventListener() {}, querySelector: () => el(),
           scrollIntoView() {} };
}
const store = new Map();
const sandbox = {
  console, URLSearchParams, FormData: class {},
  document: {
    title: "",
    querySelector: s => { if (!els.has(s)) els.set(s, el()); return els.get(s); },
    querySelectorAll: () => [],
    addEventListener() {},
  },
  window: { addEventListener() {}, scrollTo() {} },
  location: { hash: "#/", protocol: "https:" },
  fetch: async path => {
    try {
      const body = readFileSync(root + path, "utf8");
      return { ok: true, json: async () => JSON.parse(body) };
    } catch { return { ok: false, json: async () => ({}) }; }
  },
  localStorage: {
    getItem: k => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
  },
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);

const test = `
globalThis.__promise = (async function () {
  const fs = globalThis.__fs;
  const load = rel => {
    const err = ingest(JSON.parse(fs.readFileSync(
      ${JSON.stringify(root)} + "data/" + rel, "utf8")), rel);
    if (err) throw new Error(err);
  };
  for (const rel of [
    "index.json",
    "books/JHN/overview.json", "books/JHN/chapters/001.json",
    "books/JHN/lexicon/index.json", "books/JHN/lessons.json",
    "books/GEN/overview.json", "books/GEN/chapters/001.json",
    "books/GEN/lexicon/index.json",
    "definitions/grc/G30.json",
  ]) load(rel);

  const logos = state.lexiconIndexes.get("JHN").entries
    .find(e => e.lemma === "λόγος" && String(e.strong) === "3056");
  if (!logos) throw new Error("λόγος summary missing");
  load("books/JHN/lexicon/" + String(logos.shard).padStart(3, "0") + ".json");

  const firstPath = state.lessonPaths.get("JHN").path[0];
  load("lessons/grc/" + String(firstPath.blueprint_shard).padStart(3, "0") + ".json");

  const out = {};
  const go = async hash => {
    location.hash = hash;
    await render();
    return document.querySelector("#app").innerHTML;
  };

  out.home = await go("#/");
  out.jhnOverview = await go("#?book=JHN&view=overview");
  out.jhnReader = await go("#?book=JHN&view=reader&chapter=1&verse=1");
  out.jhnLexicon = await go("#?book=JHN&view=lexicon&q=" + encodeURIComponent("λόγος"));
  out.jhnLexeme = await go("#?book=JHN&view=lexeme&lemma=" +
    encodeURIComponent("λόγος") + "&strong=3056&pos=noun");
  out.jhnLessons = await go("#?book=JHN&view=lessons&stage=1");
  const firstLesson = firstPath.lesson_id;
  out.jhnLesson = await go("#?book=JHN&view=lesson&lesson=" +
    encodeURIComponent(firstLesson));
  const p = getProgress("JHN"); p.done[firstLesson] = true; setProgress("JHN", p);
  out.progressSaved = getProgress("JHN").done[firstLesson] === true;
  out.lessonsAfterDone = await go("#?book=JHN&view=lessons&stage=1");
  out.genReader = await go("#?book=GEN&view=reader&chapter=1&verse=1");
  out.genLexicon = await go("#?book=GEN&view=lexicon");
  out.genSyntax = syntaxFor(state.chapters.get("GEN:1"), 1).length;
  const jhnChapter = state.chapters.get("JHN:1");
  out.jhnSyntax = syntaxFor(jhnChapter, 1).length;
  const verse = verseOf(jhnChapter, 1);
  const logosToken = verse.tokens.map(t => tok(jhnChapter, t))
    .find(d => d.lemma === "λόγος");
  const def = await ensureDefinition("grc", "G3056");
  out.tokenDetail = tokenDetailHtml(
    state.overviews.get("JHN"), logosToken, def ? [def] : []);
  // Hosted deep link: drop cached John files, render straight into the
  // chapter route; the app must fetch overview + chapter transparently.
  state.overviews.delete("JHN");
  state.chapters.delete("JHN:1");
  out.deepLink = await go("#?book=JHN&view=reader&chapter=1&verse=1");
  out.badFile = ingest({ hello: 1 }, "x.json");
  out.legacyRejectedShape = ingest({ format: "bibla-book-pack" }, "old.json");
  return out;
})();`;

sandbox.__fs = await import("node:fs");
vm.runInContext(js + test, sandbox);
const o = await sandbox.__promise;

assert.match(o.home, /Sixty-six corpus books/);
assert.equal((o.home.match(/book-card/g) || []).length, 66, "66 book cards");
assert.match(o.home, /613,690|tagged tokens/);
assert.match(o.home, /STEPBible definitions/);
assert.match(o.jhnOverview, /Authorial profile/);
assert.match(o.jhnReader, /Ἐν ἀρχῇ ἦν ὁ Λόγος/);
assert.match(o.jhnReader, /Syntax nodes covering/);
assert.ok(o.jhnSyntax > 0, "John syntax nodes");
assert.match(o.jhnLexicon, /λόγος/);
assert.match(o.jhnLexeme, /Definition/);
assert.match(o.jhnLexeme, /inward thought is expressed|word/);
assert.match(o.jhnLexeme, /Inflected forms/);
assert.match(o.jhnLexeme, /Examples/);
assert.match(o.jhnLessons, /Stage 1 learning path/);
assert.match(o.jhnLesson, /Objective/);
assert.equal(o.progressSaved, true);
assert.match(o.lessonsAfterDone, /1 of\s+[\d,]+ marked done/);
assert.match(o.genReader, /dir="rtl"/);
assert.match(o.genReader, /רֵאשׁ/);
assert.ok(o.genSyntax > 0, "Genesis syntax nodes");
assert.match(o.genLexicon, /Genesis lexicon/);
assert.match(o.tokenDetail, /lemma/);
assert.match(o.tokenDetail, /Definition/);
assert.match(o.tokenDetail, /G3056/);
assert.match(o.deepLink, /Ἐν ἀρχῇ ἦν ὁ Λόγος/);
assert.doesNotMatch(o.home, /Open data|Paste JSON|load.*pack/i);
assert.doesNotMatch(o.deepLink, /Open data|Paste JSON|\.json|pack/i);
assert.match(o.badFile, /not a Bibla data file/);
assert.match(o.legacyRejectedShape, /legacy pack without code/);
assert.ok(readFileSync(root + "sw.js", "utf8").includes("bibla-desktop-v2"),
  "service worker present");
console.log("smoke OK: hosted deep link + no load UI, distributed views,",
  "definition in lexeme + token detail, GEN RTL, progress, syntax",
  `(JHN ${o.jhnSyntax} nodes, GEN ${o.genSyntax} nodes at 1:1)`);
