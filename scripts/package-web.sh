#!/usr/bin/env bash
set -euo pipefail
project_directory="$(cd "$(dirname "$0")/.." && pwd)"
cd "$project_directory"
test -f web/dist/index.html
test -f web/dist/sw.js
release_version="$(node -p "require('./web/package.json').version")"
[[ "$release_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
mkdir -p artifacts
archive="artifacts/wanzi-web-v$release_version.tar.gz"
COPYFILE_DISABLE=1 tar --no-xattrs --exclude='._*' -czf "$archive" -C web/dist .
printf '已生成 %s，仅包含静态页面、资源和离线外壳。\n' "$archive"
