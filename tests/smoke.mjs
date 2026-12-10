/* Smoke test: run the built index.html script in Node with a DOM stub,
   ingest the sample packs, and render every view. */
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
  location: { hash: "#/", protocol: "file:" },
  localStorage: {
    getItem: k => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
  },
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);

const test = `
;(function () {
  const packs = ${JSON.stringify(["bibla-index.json", "bibla-JHN.json", "bibla-GEN.json"])};
  const fs = globalThis.__fs;
  for (const name of packs) {
    const err = ingest(JSON.parse(fs.readFileSync(${JSON.stringify(root)} + "data/" + name, "utf8")), name);
    if (err) throw new Error(err);
  }
  const out = {};
  const go = hash => { location.hash = hash; render(); return document.querySelector("#app").innerHTML; };

  out.home = go("#/");
  out.jhnOverview = go("#?book=JHN&view=overview");
  out.jhnReader = go("#?book=JHN&view=reader&chapter=1&verse=1");
  out.jhnLexicon = go("#?book=JHN&view=lexicon&q=" + encodeURIComponent("λόγος"));
  out.jhnLexeme = go("#?book=JHN&view=lexeme&lemma=" + encodeURIComponent("λόγος") + "&strong=3056&pos=noun");
  out.jhnLessons = go("#?book=JHN&view=lessons&stage=1");
  const firstLesson = state.packs.get("JHN").lessons.path[0].lesson_id;
  out.jhnLesson = go("#?book=JHN&view=lesson&lesson=" + encodeURIComponent(firstLesson));
  // progress persistence, learning-app style
  const p = getProgress("JHN"); p.done[firstLesson] = true; setProgress("JHN", p);
  out.progressSaved = getProgress("JHN").done[firstLesson] === true;
  out.lessonsAfterDone = go("#?book=JHN&view=lessons&stage=1");
  out.genReader = go("#?book=GEN&view=reader&chapter=1&verse=1");
  out.genLexicon = go("#?book=GEN&view=lexicon");
  const gen = state.packs.get("GEN");
  out.genSyntax = syntaxFor(gen, 1, 1).length;
  const jhn = state.packs.get("JHN");
  out.jhnSyntax = syntaxFor(jhn, 1, 1).length;
  const v = verseOf(jhn, 1, 1);
  out.tokenDetail = tokenDetailHtml(jhn, tok(jhn, v.tokens[3]));
  out.badPack = ingest({ hello: 1 }, "x.json");
  globalThis.__out = out;
})();`;

sandbox.__fs = await import("node:fs");
vm.runInContext(js + test, sandbox);
const o = sandbox.__out;

assert.match(o.home, /Sixty-six corpus books/);
assert.equal((o.home.match(/book-card/g) || []).length, 66, "66 book cards");
assert.match(o.home, /613,690|tagged tokens/);
assert.match(o.jhnOverview, /Authorial profile/);
assert.match(o.jhnReader, /Ἐν ἀρχῇ ἦν ὁ Λόγος/);
assert.match(o.jhnReader, /Syntax nodes covering/);
assert.ok(o.jhnSyntax > 0, "John syntax nodes");
assert.match(o.jhnLexicon, /λόγος/);
assert.match(o.jhnLexeme, /Inflected forms/);
assert.match(o.jhnLexeme, /Examples/);
assert.match(o.jhnLessons, /Stage 1 learning path/);
assert.match(o.jhnLesson, /Objective/);
assert.equal(o.progressSaved, true);
assert.match(o.lessonsAfterDone, /1 of\s+[\d,]+ marked done/);
assert.match(o.genReader, /רֵאשׁ/);
assert.match(o.genReader, /רֵאשׁ/);
assert.ok(o.genSyntax > 0, "Genesis syntax nodes");
assert.match(o.genLexicon, /Genesis lexicon/);
assert.match(o.tokenDetail, /lemma/);
assert.match(o.badPack, /not a Bibla pack/);
console.log("smoke OK: home(66 books), overview, reader JHN+GEN(RTL),",
  "lexicon, lexeme, lessons, lesson, progress, syntax",
  `(JHN ${o.jhnSyntax} nodes, GEN ${o.genSyntax} nodes at 1:1)`);
