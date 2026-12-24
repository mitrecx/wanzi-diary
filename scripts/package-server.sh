#!/usr/bin/env bash
set -euo pipefail
project_directory="$(cd "$(dirname "$0")/.." && pwd)"
cd "$project_directory"
mkdir -p artifacts
release_version="$(node -p "require('./package.json').version")"
[[ "$release_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
archive="artifacts/wanzi-server-v$release_version.tar.gz"
COPYFILE_DISABLE=1 tar --no-xattrs --exclude='._*' --exclude='server/tests' --exclude='*/__pycache__' --exclude='*.pyc' --exclude='server/.env' -czf "$archive" server
if tar -tzf "$archive" | LC_ALL=C grep -E '(^|/)(\._|__pycache__|tests/|\.env$)'; then
  printf '压缩包包含不应发布的文件。\n' >&2
  exit 1
fi
printf '已生成 %s\n' "$archive"
