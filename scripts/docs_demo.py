"""mkdocs hook: the demo is the shipped dashboard/ folder with docs/demo/fake.js in front.

The product files are copied as they are. docs/demo/app.html becomes the folder's
index.html, and docs/demo/sw.js answers each page's address as the server would.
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
