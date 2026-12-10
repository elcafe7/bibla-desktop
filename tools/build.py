#!/usr/bin/env python3
"""Build the single-file index.html from src/app.ts + src/styles.css.

Needs a TypeScript compiler: uses `tsc` on PATH, else `npx -y typescript`.
The output index.html is fully self-contained (inline CSS+JS) and runs from
file:// with no server and no install.
"""
import shutil, subprocess, sys, tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

TEMPLATE = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Bibla Lingua</title>
<style>
__CSS__
</style>
</head>
<body>
<header class="site-header">
  <a class="brand" href="#/"><span>Bibla</span> Lingua</a>
  <p>Greek · Hebrew · Aramaic. Read first. Master the book.</p>
</header>
<main id="app"></main>
<footer class="site-footer">
  <p>MACULA Greek and Hebrew Linguistic Datasets · CC BY 4.0 ·
  Corpus evidence remains distinct from editorial claims.</p>
  <p>Desktop port — no server, packs stay on this machine.</p>
</footer>
<script>
"use strict";
__JS__
</script>
</body>
</html>
"""


def main():
    with tempfile.TemporaryDirectory() as td:
        out = Path(td) / "app.js"
        cmd = (["tsc"] if shutil.which("tsc")
               else ["npx", "-y", "-p", "typescript", "tsc"])
        r = subprocess.run(cmd + [str(ROOT / "src/app.ts"),
                                  "--target", "ES2020",
                                  "--lib", "ES2020,DOM,DOM.Iterable",
                                  "--strict", "--outFile", str(out)],
                           capture_output=True, text=True)
        if r.returncode:
            print(r.stdout, r.stderr, file=sys.stderr)
            sys.exit("TypeScript compile failed")
        js = out.read_text()
    css = (ROOT / "src/styles.css").read_text()
    html = TEMPLATE.replace("__CSS__", css).replace("__JS__", js)
    (ROOT / "index.html").write_text(html)
    print(f"index.html: {len(html)/1024:.0f} KB single file")


if __name__ == "__main__":
    main()
