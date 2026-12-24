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
media_directory=/var/lib/wanzi-diary/media
if test -d "$media_directory"; then
  media_temporary="$filename.media.tar.gz.partial"
  media_filename="$filename.media.tar.gz"
  trap 'rm -f "$temporary_file" "$media_temporary"' EXIT
  tar --create --gzip --file "$media_temporary" --directory "$(dirname "$media_directory")" "$(basename "$media_directory")"
  tar --list --gzip --file "$media_temporary" >/dev/null
  mv "$media_temporary" "$media_filename"
  chmod 600 "$media_filename"
  sha256sum "$media_filename" >"$media_filename.sha256"
fi
printf '备份已生成并检查目录：%s\n' "$filename"
