#!/usr/bin/env bash
set -euo pipefail
archive="${1:?请提供待验证的 custom 格式备份路径}"
test -s "$archive"
container_id=''
cleanup() { if [ -n "$container_id" ]; then docker rm -f -v "$container_id" >/dev/null; fi; }
trap cleanup EXIT
container_id="$(docker run -d --rm --network none --label app=wanzi-diary-backup-test -e POSTGRES_PASSWORD=wanzi-local-restore-only -e POSTGRES_DB=restore_check --memory=256m --cpus=1 postgres:19-alpine@sha256:6b82e2d3451fb17269ec8993e3aaad8e02f8d729c8c207a0a3cb83a3e938b6b8 -c shared_buffers=32MB -c max_connections=10)"
ready=no
for attempt in $(seq 1 30); do
  if docker exec "$container_id" pg_isready -U postgres -d restore_check >/dev/null 2>&1; then ready=yes; break; fi
  sleep 1
done
test "$ready" = yes
docker cp "$archive" "$container_id:/tmp/wanzi-restore.dump" >/dev/null
docker exec "$container_id" pg_restore -U postgres --dbname=restore_check --no-owner --no-acl --exit-on-error /tmp/wanzi-restore.dump
docker exec "$container_id" psql -U postgres -d restore_check -XqAt -v ON_ERROR_STOP=1 -c "SELECT json_build_object('tables',(SELECT count(*) FROM information_schema.tables WHERE table_schema='public'),'users',(SELECT count(*) FROM users),'entries',(SELECT count(*) FROM entries),'migration',(SELECT max(version) FROM schema_migrations));"
