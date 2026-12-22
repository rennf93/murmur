"""mkdocs hook: the demo is the shipped dashboard/ folder with docs/demo/fake.js in front.

The copy differs from the product in index.html only: addresses become relative,
since the site is not served from the root, and fake.js loads before the page.
"""

import re
import shutil
from pathlib import Path


def on_post_build(config):
    app = Path(config["site_dir"]) / "demo" / "app"
    shutil.copytree(Path(config["config_file_path"]).parent / "dashboard", app, dirs_exist_ok=True)
    index = app / "index.html"
    page = re.sub(r'\b(href|src)="/(?!/)', r'\1="', index.read_text(encoding="utf-8"))
    page, found = re.subn(r"<script\b", '<script src="../fake.js"></script>\n<script', page, count=1)
    if not found:
        raise ValueError("dashboard/index.html has no script tag to put fake.js before")
    index.write_text(page, encoding="utf-8")
