"""mkdocs hook: the demo is the shipped dashboard/ folder with docs/demo/fake.js in front.

The product files are copied as they are. docs/demo/app.html becomes the folder's
index.html, docs/demo/sw.js answers each page's address as the server would, and
docs/demo/404.js in the site's 404 page brings an address back that came before the worker.
"""

import shutil
from pathlib import Path


def on_post_build(config):
    root = Path(config["config_file_path"]).parent
    app = Path(config["site_dir"]) / "demo" / "app"
    shutil.copytree(root / "dashboard", app, dirs_exist_ok=True)
    for name in ("fake.js", "sw.js"):
        shutil.copy(root / "docs" / "demo" / name, app / name)
    shutil.copy(root / "docs" / "demo" / "app.html", app / "index.html")
    lost = Path(config["site_dir"]) / "404.html"
    script = (root / "docs" / "demo" / "404.js").read_text(encoding="utf-8")
    page = lost.read_text(encoding="utf-8").replace("<head>", "<head>\n<script>\n" + script + "</script>", 1)
    lost.write_text(page, encoding="utf-8")
