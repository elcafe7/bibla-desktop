#!/usr/bin/env python3
"""Export Bibla Lingua SQLite corpora to per-book JSON packs for the desktop app.

Read-only against the databases. Usage:
  export_packs.py --index                 # corpus index pack (all 66 books + coverage)
  export_packs.py JHN GEN                 # named book packs
  export_packs.py --all                   # every book (run after definition layer lands)

Packs land in ../data/ as bibla-<CODE>.json and bibla-index.json.
If a lexicon_definitions table exists (STEPBible layer), definitions are joined
into lexicon entries automatically; otherwise the field is simply absent.
"""
import argparse, gzip, json, sqlite3, sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DBS = [
    ("Greek New Testament", "grc", False,
     Path.home() / "workspace/repos/bibla_web/data/bibla_lingua.sqlite"),
    ("Hebrew Bible", "he", True,
     Path.home() / "workspace/repos/bibla_web/data/bibla_lingua_semitic.sqlite"),
]
# Token tuple fields, in order. Client reads pack["tokenFields"].
TOKEN_FIELDS = ["surface", "after_text", "lemma", "strong", "pos", "morph",
                "gloss", "semantic_role", "semantic_domain", "person", "number",
                "gender", "word_case", "tense", "voice", "mood", "degree",
                "word_type", "louw_nida", "sense_number", "token_language",
                "transliteration", "stem", "state", "ref", "word_num", "id",
                "parent_id"]
SYNTAX_FIELDS = ["id", "parent_id", "start_chapter", "start_verse",
                 "end_chapter", "end_verse", "depth", "node_class", "node_type",
                 "semantic_role", "rule", "clause_type", "articular",
                 "discontinuous"]


def connect(path: Path) -> sqlite3.Connection:
    con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    return con


def cols(con, table):
    return {r[1] for r in con.execute(f"PRAGMA table_info({table})")}


def rows(con, sql, params=()):
    return [dict(r) for r in con.execute(sql, params)]


def definitions(con):
    """STEPBible definition layer, if present. Returns {(strong,lemma): {...}}."""
    if "lexicon_definitions" not in {r[0] for r in con.execute(
            "SELECT name FROM sqlite_master WHERE type='table'")}:
        return {}
    out = {}
    for r in rows(con, "SELECT * FROM lexicon_definitions"):
        key = (str(r.get("strong", "")), r.get("lemma", ""))
        out[key] = {k: v for k, v in r.items()
                    if k not in ("strong", "lemma") and v not in (None, "")}
        out.setdefault((str(r.get("strong", "")), ""), out[key])
    return out


def export_book(con, corpus, lang, rtl, code):
    book = rows(con, "SELECT * FROM books WHERE code=?", (code,))
    if not book:
        return None
    book = book[0]
    defs = definitions(con)
    lex_cols = cols(con, "book_lexicon")
    lexicon = rows(con, "SELECT * FROM book_lexicon WHERE book=? "
                        "ORDER BY token_count DESC, lemma", (code,))
    forms = {}
    for f in rows(con, "SELECT * FROM lexeme_forms WHERE book=? "
                       "ORDER BY token_count DESC, surface", (code,)):
        key = (f["lemma"], f["strong"], f["pos"], f.get("language", ""))
        forms.setdefault(key, []).append(
            [f["surface"], f["morph"], f["token_count"], f["first_ref"]])
    lex_out = []
    for e in lexicon:
        entry = {
            "lemma": e["lemma"], "strong": e["strong"], "pos": e["pos"],
            "head_gloss": e["head_gloss"],
            "glosses": json.loads(e["glosses_json"] or "[]"),
            "domains": json.loads(e["domains_json"] or "[]"),
            "token_count": e["token_count"], "form_count": e["form_count"],
            "first_ref": e["first_ref"], "last_ref": e["last_ref"],
            "forms": forms.get((e["lemma"], e["strong"], e["pos"],
                                e.get("language", "")), []),
        }
        if "language" in lex_cols:
            entry["language"] = e.get("language")
        if "transliterations_json" in lex_cols:
            entry["transliterations"] = json.loads(
                e.get("transliterations_json") or "[]")
        d = defs.get((str(e["strong"]), e["lemma"])) or defs.get((str(e["strong"]), ""))
        if d:
            entry["definition"] = d
        lex_out.append(entry)

    tok_cols = cols(con, "tokens")
    fields = [f for f in TOKEN_FIELDS if f in tok_cols]
    chapters = {}
    q = ("SELECT chapter, verse, " + ",".join(fields) +
         " FROM tokens WHERE book=? ORDER BY chapter, verse, word_num, id")
    for row in con.execute(q, (code,)):
        ch, vs = str(row[0]), str(row[1])
        tup = [row[2 + i] for i in range(len(fields))]
        verse = chapters.setdefault(ch, {}).setdefault(vs, {"tokens": []})
        verse["tokens"].append(tup)
    si = fields.index("surface"); ai = fields.index("after_text")
    for ch in chapters.values():
        for verse in ch.values():
            verse["text"] = "".join((t[si] or "") + (t[ai] or "")
                                    for t in verse["tokens"])

    syn_cols = cols(con, "syntax_nodes")
    sfields = [f for f in SYNTAX_FIELDS if f in syn_cols]
    syntax = [list(r) for r in con.execute(
        f"SELECT {','.join(sfields)} FROM syntax_nodes WHERE book=? "
        "ORDER BY depth, id", (code,))]

    path = rows(con, "SELECT sequence, lesson_id, stage, reason, "
                     "occurrence_count, first_ref FROM book_lesson_path "
                     "WHERE book=? ORDER BY sequence", (code,))
    lesson_ids = sorted({p["lesson_id"] for p in path})
    blueprints = {}
    if lesson_ids:
        marks = ",".join("?" * len(lesson_ids))
        for b in rows(con, f"SELECT * FROM lesson_blueprints "
                           f"WHERE lesson_id IN ({marks})", lesson_ids):
            blueprints[b["lesson_id"]] = b
        for f in rows(con, "SELECT m.lesson_id, g.domain, g.feature_key, "
                           "g.value, g.title, g.description, g.stage "
                           "FROM lesson_feature_map m JOIN grammar_features g "
                           f"USING(feature_id) WHERE m.lesson_id IN ({marks})",
                      lesson_ids):
            blueprints.setdefault(f["lesson_id"], {}).setdefault(
                "features", []).append(
                {k: f[k] for k in ("domain", "feature_key", "value",
                                   "title", "description", "stage")})

    return {
        "format": "bibla-book-pack", "version": 1,
        "id": f"bibla:{code}", "code": code, "corpus": corpus,
        "language": lang, "rtl": rtl,
        "exported_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "source": "MACULA Greek/Hebrew Linguistic Datasets (CC BY 4.0) via Bibla Lingua corpora",
        "book": book,
        "metrics": rows(con, "SELECT metric,value,unit FROM book_metrics "
                             "WHERE book=? ORDER BY metric", (code,)),
        "profiles": rows(con, "SELECT * FROM authorial_profiles "
                              "WHERE book=? ORDER BY profile_id", (code,)),
        "tokenFields": fields,
        "chapters": chapters,
        "syntaxFields": sfields,
        "syntax": syntax,
        "lexicon": lex_out,
        "lessons": {"path": path, "blueprints": blueprints},
    }


def export_index(cons):
    books, summary, coverage = [], {"books": 0, "tokens": 0, "lexemes": 0,
                                    "syntax_nodes": 0, "lessons": 0}, {}
    for (corpus, lang, rtl, _), con in zip(DBS, cons):
        for b in rows(con, "SELECT * FROM books ORDER BY position"):
            b["_corpus"] = corpus
            books.append(b)
        for key, table in [("books", "books"), ("tokens", "tokens"),
                           ("lexemes", "book_lexicon"),
                           ("syntax_nodes", "syntax_nodes"),
                           ("lessons", "lesson_blueprints")]:
            summary[key] += con.execute(
                f"SELECT COUNT(*) FROM {table}").fetchone()[0]
        for r in rows(con, "SELECT * FROM coverage_summary ORDER BY domain"):
            c = coverage.setdefault(r["domain"], {"domain": r["domain"],
                                    "item_count": 0, "covered_count": 0})
            c["item_count"] += r["item_count"]
            c["covered_count"] += r["covered_count"]
    for c in coverage.values():
        c["coverage_percent"] = round(
            100 * c["covered_count"] / c["item_count"], 2) if c["item_count"] else 0
    return {"format": "bibla-index", "version": 1, "id": "bibla:index",
            "exported_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "summary": summary, "books": books,
            "coverage": [coverage[k] for k in sorted(coverage)]}


def write(pack, name):
    out = ROOT / "data" / name
    raw = json.dumps(pack, ensure_ascii=False, separators=(",", ":")).encode()
    out.write_bytes(raw)
    gz = len(gzip.compress(raw, 9))
    print(f"{name}: {len(raw)/1e6:.2f} MB raw, {gz/1e6:.2f} MB gzipped")
    return len(raw), gz


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("books", nargs="*", help="book codes, e.g. JHN GEN")
    ap.add_argument("--index", action="store_true")
    ap.add_argument("--all", action="store_true")
    a = ap.parse_args()
    cons = [connect(p) for _, _, _, p in DBS]
    if a.index or a.all:
        write(export_index(cons), "bibla-index.json")
    codes = [c.upper() for c in a.books]
    if a.all:
        codes = [r[0] for con in cons for r in
                 con.execute("SELECT code FROM books ORDER BY position")]
    total = [0, 0]
    for code in codes:
        for (corpus, lang, rtl, _), con in zip(DBS, cons):
            pack = export_book(con, corpus, lang, rtl, code)
            if pack:
                r, g = write(pack, f"bibla-{code}.json")
                total[0] += r; total[1] += g
                break
        else:
            print(f"{code}: not found", file=sys.stderr)
    if len(codes) > 1:
        print(f"TOTAL {len(codes)} packs: {total[0]/1e6:.1f} MB raw, "
              f"{total[1]/1e6:.1f} MB gzipped")


if __name__ == "__main__":
    main()
