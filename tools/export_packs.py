#!/usr/bin/env python3
"""Export Bibla Lingua SQLite corpora as distributed JSON files.

The desktop app fetches only the view it needs:

  data/index.json                              66-book corpus index
  data/books/<CODE>/overview.json              book metadata/profiles/metrics
  data/books/<CODE>/chapters/<NNN>.json        one chapter: tokens + syntax
  data/books/<CODE>/lexicon/index.json         searchable lexeme summaries
  data/books/<CODE>/lexicon/<NNN>.json         lexeme shards (forms,
                                               examples, STEPBible definitions)
  data/books/<CODE>/lessons.json               ordered lesson path
  data/lessons/<grc|heb>/<NNN>.json            shared lesson-blueprint shards
  data/definitions/<grc|heb>/<G00|H00>.json    shared definition shards,
                                               fetched for token detail

Databases are opened read-only. Usage:
  export_packs.py --index
  export_packs.py JHN GEN
  export_packs.py --all
"""
import argparse
import json
import shutil
import sqlite3
import statistics
import sys
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
DBS = [
    ("Greek New Testament", "grc", "grc", False,
     Path.home() / "workspace/repos/bibla_web/data/bibla_lingua.sqlite"),
    ("Hebrew Bible", "heb", "he", True,
     Path.home() / "workspace/repos/bibla_web/data/bibla_lingua_semitic.sqlite"),
]
TOKEN_FIELDS = ["surface", "after_text", "lemma", "strong", "pos", "morph",
                "gloss", "semantic_role", "semantic_domain", "person", "number",
                "gender", "word_case", "tense", "voice", "mood", "degree",
                "word_type", "louw_nida", "sense_number", "token_language",
                "transliteration", "stem", "state", "ref", "word_num", "id",
                "parent_id", "definition_ids", "definition_join_tiers"]
SYNTAX_FIELDS = ["id", "parent_id", "start_chapter", "start_verse",
                 "end_chapter", "end_verse", "depth", "node_class", "node_type",
                 "semantic_role", "rule", "clause_type", "articular",
                 "discontinuous", "languages"]
LEX_SUMMARY_FIELDS = ["lemma", "strong", "pos", "language", "head_gloss",
                      "token_count", "form_count", "first_ref", "last_ref",
                      "shard", "definition_ids"]
LESSON_PATH_FIELDS = ["sequence", "lesson_id", "stage", "reason",
                      "occurrence_count", "first_ref", "title", "domain",
                      "status", "blueprint_shard"]
SHARD_TARGET_BYTES = 320_000
EXAMPLE_LIMIT = 50
STATS = []  # (relative path, bytes)


def connect(path):
    con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    return con


def cols(con, table):
    return {r[1] for r in con.execute(f"PRAGMA table_info({table})")}


def rows(con, sql, params=()):
    return [dict(r) for r in con.execute(sql, params)]


def write_json(obj, rel):
    out = DATA / rel
    out.parent.mkdir(parents=True, exist_ok=True)
    raw = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode()
    out.write_bytes(raw)
    STATS.append((rel, len(raw)))
    return len(raw)


def base(format_name, **extra):
    return {"format": format_name, "version": 2,
            "exported_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            **extra}


def definition_object(r):
    out = {k: r[k] for k in ("definition_id", "strong", "extended_strong",
                             "lemma", "transliteration", "morph", "gloss",
                             "definition", "source", "source_id")
           if r.get(k) not in (None, "")}
    if r.get("senses_json"):
        try:
            out["senses"] = json.loads(r["senses_json"])
        except json.JSONDecodeError:
            pass
    return out


def export_definitions(con, corpus_key):
    """Shared definition shards keyed by the first three ID characters."""
    groups = defaultdict(dict)
    defs = {}
    for r in rows(con, "SELECT * FROM lexicon_definitions ORDER BY definition_id"):
        d = definition_object(r)
        defs[d["definition_id"]] = d
        groups[d["definition_id"][:3]][d["definition_id"]] = d
    for prefix in sorted(groups):
        write_json(base("bibla-definition-shard", corpus_key=corpus_key,
                        prefix=prefix, definitions=groups[prefix]),
                   f"definitions/{corpus_key}/{prefix}.json")
    return defs


def export_lesson_blueprints(con, corpus_key):
    """Shared blueprint shards; returns lesson_id -> shard number."""
    blueprints = {b["lesson_id"]: b for b in rows(
        con, "SELECT * FROM lesson_blueprints ORDER BY lesson_id")}
    for f in rows(con, "SELECT m.lesson_id, g.domain, g.feature_key, g.value, "
                       "g.title, g.description, g.stage FROM lesson_feature_map m "
                       "JOIN grammar_features g USING(feature_id) "
                       "ORDER BY m.lesson_id, g.domain, g.feature_key, g.value"):
        blueprints.setdefault(f["lesson_id"], {}).setdefault("features", []).append(
            {k: f[k] for k in ("domain", "feature_key", "value", "title",
                               "description", "stage")})
    mapping, shard, size = {}, 0, 0
    current = {}

    def flush():
        nonlocal shard, size, current
        if current:
            write_json(base("bibla-lesson-shard", corpus_key=corpus_key,
                            shard=shard, blueprints=current),
                       f"lessons/{corpus_key}/{shard:03d}.json")
            shard += 1
            current, size = {}, 0

    for lesson_id in sorted(blueprints):
        b = blueprints[lesson_id]
        n = len(json.dumps(b, ensure_ascii=False).encode())
        if current and size + n > SHARD_TARGET_BYTES:
            flush()
        mapping[lesson_id] = shard
        current[lesson_id] = b
        size += n
    flush()
    return mapping, blueprints


def export_index(cons):
    books = []
    summary = {"books": 0, "tokens": 0, "lexemes": 0, "syntax_nodes": 0,
               "lessons": 0, "definitions": 0, "tokens_with_definition": 0}
    coverage = {}
    for (corpus, corpus_key, lang, rtl, _), con in zip(DBS, cons):
        for b in rows(con, "SELECT * FROM books ORDER BY position"):
            b.update({"_corpus": corpus, "_corpus_key": corpus_key,
                      "_language": lang, "_rtl": rtl})
            books.append(b)
        for key, table in [("books", "books"), ("tokens", "tokens"),
                           ("lexemes", "book_lexicon"),
                           ("syntax_nodes", "syntax_nodes"),
                           ("lessons", "lesson_blueprints"),
                           ("definitions", "lexicon_definitions")]:
            summary[key] += con.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
        summary["tokens_with_definition"] += con.execute(
            "SELECT COUNT(DISTINCT token_id) FROM token_definitions").fetchone()[0]
        for r in rows(con, "SELECT * FROM coverage_summary ORDER BY domain"):
            c = coverage.setdefault(r["domain"], {"domain": r["domain"],
                                    "item_count": 0, "covered_count": 0})
            c["item_count"] += r["item_count"]
            c["covered_count"] += r["covered_count"]
    for c in coverage.values():
        c["coverage_percent"] = round(
            100 * c["covered_count"] / c["item_count"], 2) if c["item_count"] else 0
    summary["definition_token_coverage_percent"] = round(
        100 * summary["tokens_with_definition"] / summary["tokens"], 3)
    write_json(base("bibla-index", id="bibla:index", summary=summary,
                    books=books,
                    coverage=[coverage[k] for k in sorted(coverage)]),
               "index.json")


def export_book(con, corpus, corpus_key, lang, rtl, code, defs,
                blueprint_shards, blueprints):
    found = rows(con, "SELECT * FROM books WHERE code=?", (code,))
    if not found:
        return False
    book = found[0]
    book_dir = f"books/{code}"

    # ---- tokens, grouped by chapter; examples grouped by lexeme key -------
    tok_cols = cols(con, "tokens")
    fields = [f for f in TOKEN_FIELDS
              if f in tok_cols or f in ("definition_ids", "definition_join_tiers")]
    select_fields = []
    for f in fields:
        if f == "definition_ids":
            select_fields.append(
                "(SELECT group_concat(definition_id, '|') FROM "
                "(SELECT definition_id FROM token_definitions "
                "WHERE token_id=tokens.id ORDER BY definition_id)) AS definition_ids")
        elif f == "definition_join_tiers":
            select_fields.append(
                "(SELECT group_concat(join_tier, '|') FROM "
                "(SELECT join_tier FROM token_definitions "
                "WHERE token_id=tokens.id ORDER BY definition_id)) "
                "AS definition_join_tiers")
        else:
            select_fields.append(f)
    chapters = {}
    examples = defaultdict(list)
    q = ("SELECT chapter, verse, " + ",".join(select_fields) +
         " FROM tokens WHERE book=? ORDER BY chapter, verse, word_num, id")
    ix = {f: i for i, f in enumerate(fields)}
    for row in con.execute(q, (code,)):
        ch, vs = row[0], row[1]
        tup = [row[2 + i] for i in range(len(fields))]
        chapters.setdefault(ch, {}).setdefault(vs, {"tokens": []})["tokens"].append(tup)
        key = (tup[ix["lemma"]], str(tup[ix["strong"]]), tup[ix["pos"]],
               tup[ix["token_language"]] if "token_language" in ix else None)
        if len(examples[key]) < EXAMPLE_LIMIT:
            examples[key].append([tup[ix["ref"]], tup[ix["surface"]],
                                  tup[ix["gloss"]], tup[ix["morph"]],
                                  tup[ix["semantic_role"]]])
    si, ai = ix["surface"], ix["after_text"]
    for verses in chapters.values():
        for verse in verses.values():
            verse["text"] = "".join((t[si] or "") + (t[ai] or "")
                                    for t in verse["tokens"])

    # ---- syntax, distributed to every chapter a node intersects ----------
    syn_cols = cols(con, "syntax_nodes")
    sfields = [f for f in SYNTAX_FIELDS if f in syn_cols]
    syntax_by_chapter = defaultdict(list)
    sci, eci = sfields.index("start_chapter"), sfields.index("end_chapter")
    for r in con.execute(f"SELECT {','.join(sfields)} FROM syntax_nodes "
                         "WHERE book=? ORDER BY depth, id", (code,)):
        tup = list(r)
        for ch in range(tup[sci], tup[eci] + 1):
            if ch in chapters:
                syntax_by_chapter[ch].append(tup)

    chapter_meta = []
    for ch in sorted(chapters):
        verses = chapters[ch]
        chapter_meta.append({
            "chapter": ch, "verses": sorted(verses),
            "verse_count": len(verses),
            "token_count": sum(len(v["tokens"]) for v in verses.values()),
        })
        write_json(base("bibla-chapter", code=code, corpus=corpus,
                        corpus_key=corpus_key, language=lang, rtl=rtl,
                        chapter=ch, tokenFields=fields,
                        verses={str(v): verses[v] for v in sorted(verses)},
                        syntaxFields=sfields,
                        syntax=syntax_by_chapter.get(ch, [])),
                   f"{book_dir}/chapters/{ch:03d}.json")

    # ---- overview ----------------------------------------------------------
    write_json(base("bibla-book-overview", code=code, corpus=corpus,
                    corpus_key=corpus_key, language=lang, rtl=rtl, book=book,
                    chapters=chapter_meta,
                    metrics=rows(con, "SELECT metric,value,unit FROM book_metrics "
                                      "WHERE book=? ORDER BY metric", (code,)),
                    profiles=rows(con, "SELECT * FROM authorial_profiles "
                                       "WHERE book=? ORDER BY profile_id", (code,))),
               f"{book_dir}/overview.json")

    # ---- lexicon: summaries + size-bounded shards with definitions --------
    lex_cols = cols(con, "book_lexicon")
    domain_labels = {r["code"]: r["label"] for r in rows(
        con, "SELECT code,label FROM semantic_domains")}
    forms = defaultdict(list)
    for f in rows(con, "SELECT * FROM lexeme_forms WHERE book=? "
                       "ORDER BY token_count DESC, surface", (code,)):
        key = (f["lemma"], str(f["strong"]), f["pos"], f.get("language"))
        forms[key].append([f["surface"], f["morph"], f["token_count"],
                           f["first_ref"]])
    joined = defaultdict(list)
    if "language" in cols(con, "book_lexicon_definitions"):
        dq = ("SELECT language,lemma,strong,pos,definition_id,join_tier "
              "FROM book_lexicon_definitions WHERE book=? ORDER BY definition_id")
    else:
        dq = ("SELECT NULL AS language,lemma,strong,pos,definition_id,join_tier "
              "FROM book_lexicon_definitions WHERE book=? ORDER BY definition_id")
    for d in rows(con, dq, (code,)):
        joined[(d["lemma"], str(d["strong"]), d["pos"], d["language"])].append(d)

    entries, summaries = [], []
    shard, shard_size = 0, 0
    lexicon = rows(con, "SELECT * FROM book_lexicon WHERE book=? "
                        "ORDER BY token_count DESC, lemma", (code,))
    for e in lexicon:
        language = e.get("language") if "language" in lex_cols else None
        key = (e["lemma"], str(e["strong"]), e["pos"], language)
        joins = joined.get(key, [])
        entry = {
            "lemma": e["lemma"], "strong": str(e["strong"]), "pos": e["pos"],
            "language": language, "head_gloss": e["head_gloss"],
            "glosses": json.loads(e["glosses_json"] or "[]"),
            "domains": [[d, domain_labels.get(d)] for d in
                        json.loads(e["domains_json"] or "[]")],
            "token_count": e["token_count"], "form_count": e["form_count"],
            "first_ref": e["first_ref"], "last_ref": e["last_ref"],
            "forms": forms.get(key, []),
            "examples": examples.get(key, []),
            "definition_ids": [j["definition_id"] for j in joins],
            "definition_join_tiers": [j["join_tier"] for j in joins],
            "definitions": [defs[j["definition_id"]] for j in joins
                            if j["definition_id"] in defs],
        }
        if "transliterations_json" in lex_cols:
            entry["transliterations"] = json.loads(
                e.get("transliterations_json") or "[]")
        n = len(json.dumps(entry, ensure_ascii=False).encode())
        if entries and shard_size + n > SHARD_TARGET_BYTES:
            write_json(base("bibla-lexicon-shard", code=code,
                            corpus_key=corpus_key, rtl=rtl, shard=shard,
                            entries=entries),
                       f"{book_dir}/lexicon/{shard:03d}.json")
            shard += 1
            entries, shard_size = [], 0
        entry["shard"] = shard
        entries.append(entry)
        shard_size += n
        summaries.append([e["lemma"], str(e["strong"]), e["pos"], language,
                          e["head_gloss"], e["token_count"], e["form_count"],
                          e["first_ref"], e["last_ref"], shard,
                          entry["definition_ids"]])
    if entries:
        write_json(base("bibla-lexicon-shard", code=code, corpus_key=corpus_key,
                        rtl=rtl, shard=shard, entries=entries),
                   f"{book_dir}/lexicon/{shard:03d}.json")
    write_json(base("bibla-lexicon-index", code=code, corpus=corpus,
                    corpus_key=corpus_key, language=lang, rtl=rtl,
                    total=len(summaries), shard_count=shard + 1 if summaries else 0,
                    entryFields=LEX_SUMMARY_FIELDS, entries=summaries),
               f"{book_dir}/lexicon/index.json")

    # ---- lesson path (blueprints live in shared shards) -------------------
    path = []
    for p in rows(con, "SELECT sequence,lesson_id,stage,reason,"
                       "occurrence_count,first_ref FROM book_lesson_path "
                       "WHERE book=? ORDER BY sequence", (code,)):
        b = blueprints.get(p["lesson_id"], {})
        path.append([p["sequence"], p["lesson_id"], p["stage"], p["reason"],
                     p["occurrence_count"], p["first_ref"], b.get("title"),
                     b.get("domain"), b.get("status"),
                     blueprint_shards.get(p["lesson_id"])])
    write_json(base("bibla-lessons", code=code, corpus=corpus,
                    corpus_key=corpus_key, language=lang, rtl=rtl,
                    pathFields=LESSON_PATH_FIELDS, path=path),
               f"{book_dir}/lessons.json")
    return True


def clean(codes, all_books):
    DATA.mkdir(parents=True, exist_ok=True)
    if all_books:
        shutil.rmtree(DATA)
        DATA.mkdir(parents=True)
        return
    for old in DATA.glob("bibla-*.json"):
        old.unlink()
    for name in ("definitions", "lessons"):
        shutil.rmtree(DATA / name, ignore_errors=True)
    for code in codes:
        shutil.rmtree(DATA / "books" / code, ignore_errors=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("books", nargs="*", help="book codes, e.g. JHN GEN")
    ap.add_argument("--index", action="store_true")
    ap.add_argument("--all", action="store_true")
    a = ap.parse_args()
    cons = [connect(p) for *_, p in DBS]
    codes = [c.upper() for c in a.books]
    if a.all:
        codes = [r[0] for con in cons for r in
                 con.execute("SELECT code FROM books ORDER BY position")]
    clean(codes, a.all)
    export_index(cons)
    if codes:
        shared = {}
        for (corpus, corpus_key, lang, rtl, _), con in zip(DBS, cons):
            defs = export_definitions(con, corpus_key)
            shards, blueprints = export_lesson_blueprints(con, corpus_key)
            shared[corpus_key] = (defs, shards, blueprints)
        for code in codes:
            for (corpus, corpus_key, lang, rtl, _), con in zip(DBS, cons):
                defs, shards, blueprints = shared[corpus_key]
                if export_book(con, corpus, corpus_key, lang, rtl, code,
                               defs, shards, blueprints):
                    break
            else:
                print(f"{code}: not found", file=sys.stderr)
    if STATS:
        sizes = [n for _, n in STATS]
        chapters = [n for p, n in STATS if "/chapters/" in p]
        largest = max(STATS, key=lambda x: x[1])
        print(f"{len(STATS)} files, {sum(sizes)/1e6:.1f} MB total; "
              f"largest {largest[0]} {largest[1]/1024:.0f} KB"
              + (f"; median chapter {statistics.median(chapters)/1024:.0f} KB"
                 if chapters else ""))


if __name__ == "__main__":
    main()
