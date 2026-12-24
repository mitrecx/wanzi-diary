from server.api import Settings
from server.database import Database


def main():
    database = Database(Settings.from_environment().database_url)
    database.open()
    try:
        database.migrate()
        print("数据库迁移完成。")
    finally:
        database.close()


if __name__ == "__main__":
    main()
