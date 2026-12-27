import argparse
import json
import uuid

from server.ai_provider import normalize_usage
from server.ai_store import AIStore
from server.api import Settings
from server.database import Database


def reconcile(store, identifier, response_id, usage):
    with store.database.pool.connection() as connection:
        rows = connection.execute("SELECT owner_id FROM ai_calls WHERE id=%s AND state='pending'", (identifier,)).fetchall()
    if len(rows) != 1:
        raise ValueError("只能结算一个确定的待对账调用，请核对调用 ID。")
    normalized = normalize_usage(usage)
    store.settle(rows[0]["owner_id"], identifier, normalized, response_id)
    return normalized["total"]


def main():
    parser = argparse.ArgumentParser(description="根据中转站权威回执结算待对账调用，不读取日记或聊天正文。")
    parser.add_argument("--list", action="store_true", help="列出最多 100 个待对账调用的元数据")
    parser.add_argument("--call-id", type=uuid.UUID)
    parser.add_argument("--usage-file", help="仅包含 Responses usage 数字字段的私有 JSON 文件")
    parser.add_argument("--response-id", default="")
    parser.add_argument("--confirm", action="store_true", help="确认根据已核验回执执行实际结算")
    options = parser.parse_args()
    if not options.list and not (options.call_id and options.usage_file and options.confirm):
        parser.error("使用 --list，或同时提供 --call-id、--usage-file 和 --confirm")
    settings = Settings.from_environment()
    database = Database(settings.database_url)
    database.open()
    try:
        store = AIStore(database)
        if options.list:
            with database.pool.connection() as connection:
                rows = connection.execute("SELECT c.id,c.response_id,c.reserved,c.created_at,t.month FROM ai_calls c JOIN ai_turns t ON t.owner_id=c.owner_id AND t.id=c.turn_id WHERE c.state='pending' ORDER BY c.created_at LIMIT 100").fetchall()
            print(json.dumps(rows, default=str, ensure_ascii=False, indent=2))
        else:
            with open(options.usage_file, encoding="utf-8") as source:
                usage = json.load(source)
            total = reconcile(store, options.call_id, options.response_id, usage)
            print(f"已按权威回执结算 {total} token；未产生新的模型调用。")
    finally:
        database.close()


if __name__ == "__main__":
    main()
