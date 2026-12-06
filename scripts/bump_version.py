#!/usr/bin/env python3
"""Bump the board's version after changing anything in docs/.

Updates the service worker cache name and the ?v= on style.css / app.js / config.js in index.html together,
so phones always load a matching page, styles and code. Run from the repo root: python3 scripts/bump_version.py
"""
import re, pathlib

root = pathlib.Path(__file__).resolve().parent.parent / 'docs'
sw = (root / 'sw.js').read_text()
v = int(re.search(r"wilma-shell-v(\d+)", sw).group(1)) + 1
sw = re.sub(r"wilma-shell-v\d+", f"wilma-shell-v{v}", sw)
sw = re.sub(r"const V = '\d+';", f"const V = '{v}';", sw)
(root / 'sw.js').write_text(sw)
html = (root / 'index.html').read_text()
for name in ('style.css', 'app.js', 'config.js'):
    html = re.sub(re.escape(name) + r'(\?v=\d+)?"', f'{name}?v={v}"', html)
(root / 'index.html').write_text(html)
print('Board version', v)
