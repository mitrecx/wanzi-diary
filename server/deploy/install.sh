#!/usr/bin/env bash
set -euo pipefail
umask 077
test "$(id -u)" = 0
archive="$(readlink -f "${1:?请提供服务端发布压缩包路径}")"
test -f "$archive"
app_root=/opt/wanzi-diary
release_directory="$app_root/releases/0.4.0-$(date -u +%Y%m%dT%H%M%SZ)"
exec 9>/run/lock/wanzi-diary-deploy.lock
flock -n 9
python3 -c 'import sys; assert sys.version_info >= (3, 12), "需要 Python 3.12+"'
if ! id wanzi-diary >/dev/null 2>&1; then useradd --system --no-create-home --home-dir /nonexistent --shell /sbin/nologin wanzi-diary; fi
install -d -m 755 "$app_root" "$app_root/releases" "$release_directory"
tar --extract --gzip --file "$archive" --directory "$release_directory" --no-same-owner
test -f "$release_directory/server/main.py"
chown -R root:root "$release_directory"
find "$release_directory" -type d -exec chmod 755 '{}' +
find "$release_directory" -type f -exec chmod 644 '{}' +
if [ ! -x "$app_root/venv/bin/python" ]; then python3 -m venv "$app_root/venv"; fi
"$app_root/venv/bin/python" -m pip install --disable-pip-version-check --index-url https://pypi.org/simple -r "$release_directory/server/requirements.txt"
find "$app_root/venv" -type d -exec chmod a+rx '{}' +
find "$app_root/venv" -type f -exec chmod a+r '{}' +
find "$app_root/venv/bin" -type f -exec chmod a+rx '{}' +
if [ ! -f /etc/wanzi-diary/server.env ]; then python3 "$release_directory/server/deploy/provision.py"; fi
install -d -m 755 /var/lib/wanzi-diary
install -d -m 750 -o wanzi-diary -g wanzi-diary /var/lib/wanzi-diary/media
test ! -e "$app_root/current.next"
ln -s "$release_directory" "$app_root/current.next"
mv -Tf "$app_root/current.next" "$app_root/current"
install -m 644 "$release_directory/server/deploy/wanzi-diary.service" /etc/systemd/system/wanzi-diary.service
systemctl daemon-reload
systemctl enable wanzi-diary.service
systemctl reset-failed wanzi-diary.service
systemctl restart wanzi-diary.service
systemctl is-active --quiet wanzi-diary.service
install -d -m 700 /var/backups/wanzi-diary
install -m 700 "$release_directory/server/deploy/backup.sh" /usr/local/sbin/wanzi-diary-backup
install -m 644 "$release_directory/server/deploy/wanzi-diary-backup.service" /etc/systemd/system/wanzi-diary-backup.service
install -m 644 "$release_directory/server/deploy/wanzi-diary-backup.timer" /etc/systemd/system/wanzi-diary-backup.timer
systemctl daemon-reload
systemctl enable --now wanzi-diary-backup.timer
systemctl start wanzi-diary-backup.service
ready=no
for attempt in $(seq 1 15); do
  if readiness="$(curl --fail --silent --max-time 2 http://127.0.0.1:8640/v1/ready)"; then ready=yes; break; fi
  sleep 1
done
test "$ready" = yes
printf '%s\n' "$readiness"
printf '\n服务已部署。HTTPS 路由和真实微信登录需按部署文档验收。\n'
