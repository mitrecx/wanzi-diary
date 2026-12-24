import os
import pathlib
import secrets
import shutil
import subprocess


def main():
    if os.getuid() != 0:
        raise SystemExit("请由服务器管理员通过 sudo 执行。")
    filename = pathlib.Path("/etc/wanzi-diary/server.env")
    if filename.exists():
        raise SystemExit("服务配置已存在，停止以避免覆盖现有凭据。")
    psql = shutil.which("psql")
    if not psql:
        raise SystemExit("找不到 PostgreSQL 客户端。")

    def execute(statement, database="postgres"):
        result = subprocess.run(["runuser", "-u", "postgres", "--", psql, "-XqAt", "--set=ON_ERROR_STOP=1", "--dbname", database], input=statement, text=True, capture_output=True)
        if result.returncode:
            raise SystemExit("数据库初始化未完成。请由管理员核对专用角色与数据库；未输出任何口令。")
        return result.stdout.strip()

    exists = execute("SELECT (SELECT count(*) FROM pg_roles WHERE rolname='wanzi_diary') + (SELECT count(*) FROM pg_database WHERE datname='wanzi_diary');")
    if exists != "0":
        raise SystemExit("专用角色或数据库已存在，停止以避免覆盖。")
    password = secrets.token_hex(32)
    execute("SET password_encryption='scram-sha-256'; CREATE ROLE wanzi_diary LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION CONNECTION LIMIT 8 PASSWORD '" + password + "'; CREATE DATABASE wanzi_diary OWNER wanzi_diary; REVOKE ALL ON DATABASE wanzi_diary FROM PUBLIC;")
    execute("ALTER SCHEMA public OWNER TO wanzi_diary; REVOKE ALL ON SCHEMA public FROM PUBLIC;", "wanzi_diary")
    filename.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    descriptor = os.open(filename, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "w") as stream:
        stream.write("WANZI_DATABASE_URL=postgresql://wanzi_diary:" + password + "@127.0.0.1:5432/wanzi_diary\nWANZI_WECHAT_APP_ID=\nWANZI_WECHAT_APP_SECRET=\n")
    print("专用数据库和私有配置已创建；请在服务器配置文件中填写自己的 AppID 和 AppSecret。")


if __name__ == "__main__":
    main()
