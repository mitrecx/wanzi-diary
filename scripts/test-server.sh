#!/usr/bin/env bash
set -euo pipefail
project_directory="$(cd "$(dirname "$0")/.." && pwd)"
cd "$project_directory"
test_python="${WANZI_TEST_PYTHON:-.tools/server-venv/bin/python}"
if [ ! -x "$test_python" ]; then
  uv venv --python 3.12 .tools/server-venv
fi
uv pip install --python "$test_python" -r server/requirements-dev.txt
container_id=''
cleanup() {
  if [ -n "$container_id" ]; then docker rm -f -v "$container_id" >/dev/null; fi
}
trap cleanup EXIT
container_id="$(docker run -d --rm --label app=wanzi-diary-test -e POSTGRES_PASSWORD=wanzi-local-test-only -e POSTGRES_DB=wanzi_test -p 127.0.0.1::5432 --memory=256m --cpus=1 "${WANZI_TEST_POSTGRES_IMAGE:-postgres:19-alpine@sha256:6b82e2d3451fb17269ec8993e3aaad8e02f8d729c8c207a0a3cb83a3e938b6b8}" -c shared_buffers=32MB -c max_connections=20)"
ready=no
for attempt in $(seq 1 30); do
  if docker exec "$container_id" pg_isready -h 127.0.0.1 -U postgres -d wanzi_test >/dev/null 2>&1; then ready=yes; break; fi
  sleep 1
done
test "$ready" = yes
port="$(docker port "$container_id" 5432/tcp)"
port="${port##*:}"
export WANZI_TEST_DATABASE_URL="postgresql://postgres:wanzi-local-test-only@127.0.0.1:$port/wanzi_test"
docker exec "$container_id" postgres --version
mkdir -p artifacts
"$test_python" -m pytest server/tests -q --junitxml=artifacts/server-tests.xml
