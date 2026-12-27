#!/usr/bin/env bash
set -euo pipefail
umask 077

fail() {
  printf '部署失败：%s\n' "$1" >&2
  exit 1
}

usage() {
  printf '%s\n' '用法：bash scripts/deploy-josie-release.sh [--check] <x.y.z> <后端包> <Web包> <Web Nginx片段> [部署环境文件]'
  printf '%s\n' '配置默认读取 deploy/.env，也可通过 WANZI_DEPLOY_ENV_FILE 或第五个参数指定。'
}

check_only=no
if [[ "${1:-}" == --check ]]; then check_only=yes; shift; fi
if [[ "${1:-}" == --help || "${1:-}" == -h ]]; then usage; exit 0; fi
if [[ $# -lt 4 || $# -gt 5 ]]; then usage >&2; exit 1; fi

version="$1"
server_archive="$2"
web_archive="$3"
web_nginx_source="$4"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail '版本号必须为 x.y.z。'
script_directory="$(cd "$(dirname "$0")" && pwd)"
deploy_config="${5:-${WANZI_DEPLOY_ENV_FILE:-$script_directory/../deploy/.env}}"
[[ -f "$deploy_config" && -r "$deploy_config" ]] || fail '部署环境文件不存在或不可读，请先填写 deploy/.env.example 对应的私有配置。'

WANZI_DEPLOY_ORIGIN=''
WANZI_DEPLOY_SITE_CONFIG=''
WANZI_DEPLOY_QR_ENV=''
seen_fields=''
line_number=0
while IFS= read -r line || [[ -n "$line" ]]; do
  line_number=$((line_number + 1))
  line="${line%$'\r'}"
  line="${line#"${line%%[![:space:]]*}"}"
  case "$line" in ''|\#*) continue ;; esac
  [[ "$line" =~ ^([A-Z_][A-Z0-9_]*)[[:space:]]*=(.*)$ ]] || fail "部署配置第 $line_number 行格式错误。"
  key="${BASH_REMATCH[1]}"
  value="${BASH_REMATCH[2]}"
  case "$key" in
    WANZI_DEPLOY_ORIGIN|WANZI_DEPLOY_SITE_CONFIG|WANZI_DEPLOY_QR_ENV) ;;
    *) fail "部署配置第 $line_number 行含未知字段。" ;;
  esac
  case " $seen_fields " in *" $key "*) fail "部署配置第 $line_number 行字段重复。" ;; esac
  seen_fields="$seen_fields $key"
  value="${value#"${value%%[![:space:]]*}"}"
  value="${value%"${value##*[![:space:]]}"}"
  case "$value" in
    \"*\") value="${value:1:${#value}-2}" ;;
    \'*\') value="${value:1:${#value}-2}" ;;
  esac
  export "$key=$value"
done < "$deploy_config"
export WANZI_DEPLOY_ORIGIN WANZI_DEPLOY_SITE_CONFIG WANZI_DEPLOY_QR_ENV
[[ -f "$server_archive" && -s "$server_archive" && -f "$web_archive" && -s "$web_archive" && -f "$web_nginx_source" && -s "$web_nginx_source" ]] || fail '发布包或 Nginx 片段不存在或为空。'

public_origin="$(python3 - "$server_archive" "$web_archive" <<'PY'
import os
import pathlib
import re
import sys
import tarfile
from urllib.parse import urlsplit

ai_environment = os.environ.get("WANZI_DEPLOY_AI_ENV_FILE", "")
if ai_environment:
    ai_path = pathlib.Path(ai_environment)
    if not ai_path.is_file() or ai_path.stat().st_mode & 0o077:
        raise SystemExit("AI 私有配置文件必须存在且权限为 0600。")
    allowed = {"WANZI_AI_ENABLED", "WANZI_AI_BASE_URL", "WANZI_AI_API_KEY", "WANZI_AI_MODEL", "WANZI_AI_PROVIDER_NAME", "WANZI_AI_POLICY_URL", "WANZI_AI_LIMITS_VERIFIED", "WANZI_AI_INPUT_OVERHEAD"}
    ai_values = {}
    for line in ai_path.read_text().splitlines():
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        key, separator, value = line.partition("=")
        if not separator or key not in allowed or key in ai_values:
            raise SystemExit("AI 私有配置含未知、重复或格式错误的字段。")
        ai_values[key] = value.strip()
    if ai_values.get("WANZI_AI_ENABLED") not in {"0", "1"} or ai_values.get("WANZI_AI_LIMITS_VERIFIED") not in {"0", "1"}:
        raise SystemExit("AI 开关和计量验证状态必须显式配置。")
    for key in ("WANZI_AI_BASE_URL", "WANZI_AI_POLICY_URL"):
        if not ai_values.get(key):
            continue
        address = urlsplit(ai_values[key])
        if address.scheme != "https" or not address.hostname or address.username or address.password or address.query or address.fragment:
            raise SystemExit("AI 地址必须使用无凭据、无查询参数的 HTTPS 地址。")
    if ai_values["WANZI_AI_ENABLED"] == "1" and (not all(ai_values.get(key) for key in ("WANZI_AI_BASE_URL", "WANZI_AI_API_KEY", "WANZI_AI_MODEL")) or ai_values["WANZI_AI_LIMITS_VERIFIED"] != "1"):
        raise SystemExit("正式启用 AI 前必须填写服务配置并完成计量验证。")
    overhead = ai_values.get("WANZI_AI_INPUT_OVERHEAD", "4096")
    if not overhead.isdigit() or int(overhead) < 1024:
        raise SystemExit("AI 输入预占额外预算必须至少为 1024。")

origin = os.environ.get("WANZI_DEPLOY_ORIGIN", "")
try:
    parsed = urlsplit(origin)
    port = parsed.port
except ValueError:
    raise SystemExit("部署配置 WANZI_DEPLOY_ORIGIN 格式错误。")
if (
    parsed.scheme != "https"
    or not parsed.hostname
    or parsed.username is not None
    or parsed.password is not None
    or parsed.path not in ("", "/")
    or "?" in origin
    or "#" in origin
    or any(character.isspace() for character in origin)
):
    raise SystemExit("部署配置 WANZI_DEPLOY_ORIGIN 必须是无凭据、路径和查询参数的 HTTPS 来源。")
host = parsed.hostname
placeholder_host = host.rstrip(".").lower()
example_domains = ("example.com", "example.net", "example.org")
if placeholder_host in example_domains or any(placeholder_host.endswith("." + domain) for domain in example_domains) or placeholder_host.endswith((".example", ".invalid")):
    raise SystemExit("请将部署配置示例替换为实际站点。")
if ":" not in host:
    try:
        host = host.encode("idna").decode("ascii")
    except UnicodeError:
        raise SystemExit("部署配置 WANZI_DEPLOY_ORIGIN 主机名格式错误。")
site = os.environ.get("WANZI_DEPLOY_SITE_CONFIG", "")
if not site or not pathlib.Path(site).is_absolute():
    raise SystemExit("部署配置 WANZI_DEPLOY_SITE_CONFIG 必须是服务器上的绝对路径。")
if os.environ.get("WANZI_DEPLOY_QR_ENV") not in {"develop", "trial", "release"}:
    raise SystemExit("部署配置 WANZI_DEPLOY_QR_ENV 必须为 develop、trial 或 release。")
try:
    with tarfile.open(sys.argv[1], "r:gz") as archive:
        names = {member.name.removeprefix("./") for member in archive.getmembers() if member.isfile()}
    if "server/main.py" not in names:
        raise SystemExit("后端发布包缺少 server/main.py。")
    versions = [
        int(match[1])
        for name in names
        if (match := re.fullmatch(r"server/migrations/([0-9]+)_[^/]+\.sql", name))
    ]
    if not {1, 2, 3, 4}.issubset(versions) or len(versions) != len(set(versions)):
        raise SystemExit("后端发布包缺少必要迁移或存在重复迁移版本。")
    with tarfile.open(sys.argv[2], "r:gz") as archive:
        names = {member.name.removeprefix("./") for member in archive.getmembers() if member.isfile()}
    if not {"index.html", "sw.js"}.issubset(names):
        raise SystemExit("Web 发布包缺少 index.html 或 sw.js。")
except (OSError, tarfile.TarError):
    raise SystemExit("无法读取部署发布包，请检查归档格式。")
netloc = f"[{host}]" if ":" in host else host
if port is not None and port != 443:
    netloc += f":{port}"
print(f"https://{netloc}")
PY
)"
export WANZI_DEPLOY_ORIGIN="$public_origin"
printf '%s\n' '配置与发布包检查通过。'
if [[ "$check_only" == yes ]]; then exit 0; fi
[[ "$(id -u)" == 0 ]] || fail '部署需要在服务器以 root 执行；可先使用 --check 做只读检查。'
server_archive="$(readlink -f "$server_archive")"
web_archive="$(readlink -f "$web_archive")"
web_nginx_source="$(readlink -f "$web_nginx_source")"

timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
server_root=/opt/wanzi-diary
web_root=/opt/wanzi-diary-web
server_release="$server_root/releases/$version-$timestamp"
web_release="$web_root/releases/$version-$timestamp"
environment_file=/etc/wanzi-diary/server.env
site_config="$WANZI_DEPLOY_SITE_CONFIG"
api_nginx=/etc/nginx/snippets/wanzi-diary.conf
web_nginx=/etc/nginx/snippets/wanzi-web.conf
backup_directory="/var/backups/wanzi-diary/deploy-$version-$timestamp"
previous_server="$(readlink -f "$server_root/current")"
previous_web="$(readlink -e "$web_root/current" 2>/dev/null || true)"

install -d -m 700 "$backup_directory"
printf '%s\n' "$previous_server" >"$backup_directory/previous-server-release"
printf '%s\n' "$previous_web" >"$backup_directory/previous-web-release"
cp -a "$environment_file" "$backup_directory/server.env"
cp -a "$site_config" "$backup_directory/site.conf"
cp -a "$api_nginx" "$backup_directory/wanzi-diary.conf"
if test -f "$web_nginx"; then
  cp -a "$web_nginx" "$backup_directory/wanzi-web.conf"
  touch "$backup_directory/web-nginx-existed"
fi

WANZI_BACKUP_FILE="$backup_directory/database.dump" WANZI_ENVIRONMENT_FILE="$environment_file" /opt/wanzi-diary/venv/bin/python - <<'PY'
import os
import pathlib
import subprocess

from psycopg.conninfo import conninfo_to_dict

address = ""
for line in pathlib.Path(os.environ["WANZI_ENVIRONMENT_FILE"]).read_text().splitlines():
    if line.startswith("WANZI_DATABASE_URL="):
        address = line.split("=", 1)[1]
        break
if not address:
    raise RuntimeError("缺少数据库连接配置")
parameters = conninfo_to_dict(address)
environment = os.environ.copy()
for source, target in (("host", "PGHOST"), ("port", "PGPORT"), ("dbname", "PGDATABASE"), ("user", "PGUSER"), ("password", "PGPASSWORD")):
    if parameters.get(source):
        environment[target] = parameters[source]
output = os.environ["WANZI_BACKUP_FILE"]
subprocess.run(["/usr/local/bin/pg_dump", "--format=custom", "--file", output], env=environment, check=True)
subprocess.run(["/usr/local/bin/pg_restore", "--list", output], stdout=subprocess.DEVNULL, check=True)
PY
chmod 600 "$backup_directory/database.dump"
sha256sum "$backup_directory/database.dump" >"$backup_directory/database.dump.sha256"
media_archive="$backup_directory/media.tar.gz"
if test -d /var/lib/wanzi-diary/media; then
  trap 'rm -f "$media_archive.partial"' EXIT
  tar --create --gzip --file "$media_archive.partial" --directory /var/lib/wanzi-diary media
  mv "$media_archive.partial" "$media_archive"
  tar --list --gzip --file "$media_archive" >/dev/null
  chmod 600 "$media_archive"
  sha256sum "$media_archive" >"$media_archive.sha256"
fi
install -d -m 755 /var/lib/wanzi-diary
install -d -m 750 -o wanzi-diary -g wanzi-diary /var/lib/wanzi-diary/media

rollback() {
  status=$?
  if [ "$status" -eq 0 ]; then return; fi
  set +e
  rm -f "$media_archive.partial"
  cp -a "$backup_directory/server.env" "$environment_file"
  cp -a "$backup_directory/site.conf" "$site_config"
  cp -a "$backup_directory/wanzi-diary.conf" "$api_nginx"
  if test -f "$backup_directory/web-nginx-existed"; then cp -a "$backup_directory/wanzi-web.conf" "$web_nginx"; else rm -f "$web_nginx"; fi
  ln -sfn "$previous_server" "$server_root/current.rollback"
  mv -Tf "$server_root/current.rollback" "$server_root/current"
  if test -n "$previous_web"; then
    ln -sfn "$previous_web" "$web_root/current.rollback"
    mv -Tf "$web_root/current.rollback" "$web_root/current"
  else
    rm -f "$web_root/current"
  fi
  systemctl restart wanzi-diary.service
  nginx -t && systemctl reload nginx
  printf '部署失败，已执行回退。备份位于 %s\n' "$backup_directory" >&2
  exit "$status"
}
trap rollback EXIT

install -d -m 755 "$server_root/releases" "$server_release"
tar --extract --gzip --file "$server_archive" --directory "$server_release" --no-same-owner
test -f "$server_release/server/main.py"
chown -R root:root "$server_release"
find "$server_release" -type d -exec chmod 755 '{}' +
find "$server_release" -type f -exec chmod 644 '{}' +
"$server_root/venv/bin/python" -m pip install --disable-pip-version-check --index-url https://pypi.org/simple -r "$server_release/server/requirements.txt"
find "$server_root/venv" -type d -exec chmod a+rx '{}' +
find "$server_root/venv" -type f -exec chmod a+r '{}' +
find "$server_root/venv/bin" -type f -exec chmod a+rx '{}' +

WANZI_ENVIRONMENT_FILE="$environment_file" /opt/wanzi-diary/venv/bin/python - <<'PY'
import os
import pathlib
import tempfile

path = pathlib.Path(os.environ["WANZI_ENVIRONMENT_FILE"])
updates = {
    "WANZI_WEB_ORIGIN": os.environ["WANZI_DEPLOY_ORIGIN"],
    "WANZI_WECHAT_QR_ENV": os.environ["WANZI_DEPLOY_QR_ENV"],
    "WANZI_MCP_URL": os.environ["WANZI_DEPLOY_ORIGIN"] + "/wanzi-api/mcp/",
    "WANZI_MEDIA_DIR": "/var/lib/wanzi-diary/media",
}
ai_environment = os.environ.get("WANZI_DEPLOY_AI_ENV_FILE", "")
if ai_environment:
    for line in pathlib.Path(ai_environment).read_text().splitlines():
        if line.strip() and not line.lstrip().startswith("#"):
            key, value = line.split("=", 1)
            updates[key] = value.strip()
lines = path.read_text().splitlines()
result = []
seen = set()
for line in lines:
    key = line.split("=", 1)[0] if "=" in line else ""
    if key in updates:
        result.append(f"{key}={updates[key]}")
        seen.add(key)
    else:
        result.append(line)
for key, value in updates.items():
    if key not in seen:
        result.append(f"{key}={value}")
descriptor, temporary = tempfile.mkstemp(dir=path.parent, prefix="server.env.")
with os.fdopen(descriptor, "w") as handle:
    handle.write("\n".join(result) + "\n")
os.chmod(temporary, 0o600)
os.chown(temporary, path.stat().st_uid, path.stat().st_gid)
os.replace(temporary, path)
PY

ln -sfn "$server_release" "$server_root/current.next"
mv -Tf "$server_root/current.next" "$server_root/current"
systemctl restart wanzi-diary.service

install -d -m 755 "$web_root/releases" "$web_release"
tar --extract --gzip --file "$web_archive" --directory "$web_release" --no-same-owner
test -f "$web_release/index.html"
test -f "$web_release/sw.js"
chown -R root:root "$web_release"
find "$web_release" -type d -exec chmod 755 '{}' +
find "$web_release" -type f -exec chmod 644 '{}' +
ln -sfn "$web_release" "$web_root/current.next"
mv -Tf "$web_root/current.next" "$web_root/current"

install -m 644 "$web_nginx_source" "$web_nginx"
WANZI_SITE_CONFIG="$site_config" /opt/wanzi-diary/venv/bin/python - <<'PY'
import os
import pathlib
import re

path = pathlib.Path(os.environ["WANZI_SITE_CONFIG"])
source = path.read_text()
marker_pattern = re.compile(r"^([ \t]*)include[ \t]+/etc/nginx/snippets/wanzi-diary\.conf;[ \t]*$", re.MULTILINE)
web_pattern = re.compile(r"^[ \t]*include[ \t]+/etc/nginx/snippets/wanzi-web\.conf;[ \t]*$", re.MULTILINE)
if not web_pattern.search(source):
    markers = list(marker_pattern.finditer(source))
    if len(markers) != 1:
        raise RuntimeError("站点配置需要且只能包含一处 /etc/nginx/snippets/wanzi-diary.conf 的 include")
    marker = markers[0]
    inserted = marker.group(0).rstrip() + "\n" + marker.group(1) + "include /etc/nginx/snippets/wanzi-web.conf;"
    source = source[:marker.start()] + inserted + source[marker.end():]
source = re.sub(r"\n[ \t]*location[ \t]+/[ \t]*\{[ \t\r\n]*return[ \t]+410;[ \t\r\n]*\}", "", source)
path.write_text(source)
PY

nginx -t
systemctl reload nginx

ready=no
for attempt in $(seq 1 20); do
  if readiness="$(curl --fail --silent --max-time 3 http://127.0.0.1:8640/v1/ready)"; then ready=yes; break; fi
  sleep 1
done
test "$ready" = yes
test "$(curl --fail --silent --max-time 5 "$public_origin/wanzi-api/v1/ready")" = "$readiness"
curl --fail --silent --max-time 5 "$public_origin/" | grep -q '一万字日记'
test "$(curl --silent --max-time 5 -o /dev/null -w '%{http_code}' "$public_origin/wanzi-api/v1/mcp/connections")" = 401
test "$(curl --silent --max-time 5 -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' "$public_origin/wanzi-api/mcp/")" = 401

WANZI_ENVIRONMENT_FILE="$environment_file" WANZI_DEPLOY_SERVER_RELEASE="$server_release" /opt/wanzi-diary/venv/bin/python - <<'PY'
import os
import pathlib
import psycopg

address = ""
for line in pathlib.Path(os.environ["WANZI_ENVIRONMENT_FILE"]).read_text().splitlines():
    if line.startswith("WANZI_DATABASE_URL="):
        address = line.split("=", 1)[1]
with psycopg.connect(address) as connection:
    versions = [row[0] for row in connection.execute("select version from schema_migrations order by version")]
    migration_directory = pathlib.Path(os.environ["WANZI_DEPLOY_SERVER_RELEASE"]) / "server" / "migrations"
    expected = sorted(int(filename.name.split("_", 1)[0]) for filename in migration_directory.glob("[0-9]*_*.sql"))
    if versions != expected:
        raise RuntimeError(f"数据库迁移版本不正确：{versions}")
PY

systemctl is-active --quiet wanzi-diary.service
systemctl is-active --quiet nginx
printf '%s\n' "$readiness" >"$backup_directory/readiness.json"
printf 'server=%s\nweb=%s\nbackup=%s\n' "$server_release" "$web_release" "$backup_directory" | tee "$backup_directory/deployment.txt"
trap - EXIT
