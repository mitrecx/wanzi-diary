#!/usr/bin/env bash
set -euo pipefail
umask 077
test "$(id -u)" = 0
backup_directory=/var/backups/wanzi-diary
install -d -m 700 "$backup_directory"
exec 9>/run/lock/wanzi-diary-backup.lock
flock -n 9
filename="$backup_directory/wanzi-diary-$(date -u +%Y%m%dT%H%M%SZ)-$$.dump"
temporary_file="$filename.partial"
trap 'rm -f "$temporary_file"' EXIT
runuser -u postgres -- /usr/local/bin/pg_dump --host=/var/run/postgresql --dbname=wanzi_diary --format=custom > "$temporary_file"
/usr/local/bin/pg_restore --list "$temporary_file" >/dev/null
mv "$temporary_file" "$filename"
sha256sum "$filename" > "$filename.sha256"
printf '备份已生成并检查目录：%s\n' "$filename"
