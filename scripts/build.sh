#!/usr/bin/env bash
set -euo pipefail

project_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
dist_root="$project_root/dist"

rm -rf "$dist_root"
mkdir -p "$dist_root/server" "$dist_root/.openai"
python3 - "$project_root" "$dist_root" <<'PYBUILD'
import base64, json, pathlib, sys
root, dist = map(pathlib.Path, sys.argv[1:])
source = (root / "worker/index.js").read_text()
page = (root / "index.html").read_text()
for marker, path in (
    ("<!-- VIONYX_CAMPAIGNS_PANEL -->", "campaigns-panel.html"),
    ("/* VIONYX_CAMPAIGNS_SCRIPT */", "campaigns-panel.js"),
    ("<!-- VIONYX_ADMOB_PANEL -->", "admob-panel.html"),
    ("/* VIONYX_ADMOB_SCRIPT */", "admob-panel.js"),
    ("<!-- VIONYX_META_PANEL -->", "meta-panel.html"),
    ("/* VIONYX_META_SCRIPT */", "meta-panel.js"),
    ("<!-- VIONYX_MEDIA_PANEL -->", "media-panel.html"),
    ("/* VIONYX_MEDIA_SCRIPT */", "media-panel.js"),
    ("<!-- VIONYX_USERS_PANEL -->", "users-panel.html"),
    ("/* VIONYX_USERS_SCRIPT */", "users-panel.js"),
    ("/* VIONYX_I18N_SCRIPT */", "i18n.js"),
):
    if page.count(marker) != 1:
        raise SystemExit(f"Expected exactly one {marker} marker in dashboard HTML")
    page = page.replace(marker, (root / path).read_text())
dict_marker = "/* VIONYX_I18N_DICT */[]"
if page.count(dict_marker) != 1:
    raise SystemExit("Expected exactly one i18n dictionary marker")
page = page.replace(dict_marker, json.dumps(json.loads((root / "i18n-vi.json").read_text(encoding="utf-8")), ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/"))
for worker_marker, path in (
    ("/* VIONYX_META_WORKER */", "worker/meta-campaigns.js"),
    ("/* VIONYX_META_SPEND */", "worker/meta-spend.js"),
    ("/* VIONYX_USERS */", "worker/users.js"),
    ("/* VIONYX_MEDIA */", "worker/media.js"),
    ("/* VIONYX_META_JOBS */", "worker/meta-jobs.js"),
):
    if source.count(worker_marker) != 1:
        raise SystemExit(f"Expected exactly one {worker_marker} marker in worker source")
    source = source.replace(worker_marker, (root / path).read_text())
html = base64.b64encode(page.encode()).decode("ascii")
marker = "__VIONYX_HTML_BASE64__"
if source.count(marker) != 1:
    raise SystemExit("Expected exactly one dashboard HTML marker in worker source")
(dist / "server/index.js").write_text(source.replace(marker, html))
(dist / ".openai/hosting.json").write_text((root / ".openai/hosting.json").read_text())
PYBUILD

echo "Built $dist_root"
