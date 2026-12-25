"""Run Android filing and history SQL on a throwaway SQLite database, without a phone."""

from contextlib import closing
from pathlib import Path
import re
import sqlite3
from tempfile import TemporaryDirectory
import unittest


SOURCE = Path(__file__).resolve().parents[1] / "modules/kivio-agent/android/src/main/java/app/kivio/agent"


def source(name):
    return (SOURCE / (name + ".kt")).read_text(encoding="utf-8")


def sql(code, prefix):
    # Extract the statement executed by Android. Don't maintain a test copy of its predicates.
    pattern = r'("""|")(' + re.escape(prefix) + r'.*?)\1'
    matches = {query for _, query in re.findall(pattern, code, re.S)}
    if len(matches) != 1:
        raise ValueError(f"Expected one SQL statement starting with {prefix!r}")
    return matches.pop()


host, filing, history = map(source, ["PhoneHost", "ChatLibrary", "ChatHistoryLookup"])
starter_filter = sql(host, " FROM chats LEFT JOIN chat_filing")
starter = sql(host, "SELECT substr(turns,1,16384)").replace("$starterFilter", starter_filter)
backfill = sql(host, "SELECT id FROM (").replace("$starterFilter", starter_filter)
tray = sql(host, "SELECT id,title,model,updated,bot,folder")
preview = sql(source("ChatExcerpt"), "SELECT c.turns FROM chats")


def lookup_sql(name):
    statement = re.search(r'val ' + name + r'="(.*?)"\+SCOPE\+"(.*?)"', history)
    limit = re.search(r'val MAX_CHATS=(\d+)', history)[1]
    return (statement[1] + sql(history, " FROM chats c") + statement[2]).replace("$MAX_CHATS", limit)


def lookup_args(current, folder=""):
    values = dict(current=current, folder=folder, bot="", provider="profile")
    names = re.search(r'val scope=arrayOf\((.*?)\)', history)[1]
    return tuple(values[name.strip()] for name in names.split(","))


def starter_args(folder=""):
    return ("profile", "model", "", folder, "1", "99")


class ChatScopeTest(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "chats.db"
        # Seed a previously installed database before the detached flag existed.
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute(sql(host, "CREATE TABLE IF NOT EXISTS chats"))
            db.execute(sql(filing, "CREATE TABLE IF NOT EXISTS phone_groups"))
            db.execute(sql(filing, "CREATE TABLE IF NOT EXISTS chat_filing"))
            for key in ("a", "b"):
                db.execute(sql(filing, "INSERT INTO phone_groups"), (key, "project", "Same name", ""))
            db.execute(sql(filing, "INSERT INTO chat_filing(chat,folder)"), ("old", "a"))
            db.execute(sql(filing, "UPDATE chat_filing SET archived"), (1, "old"))
            db.execute("""INSERT INTO chats (id,title,provider,model,updated,turns,pending)
                          VALUES ('old','old','profile','model',1,'[]',0)""")
        self.open_db()

    def open_db(self):
        self.db = sqlite3.connect(self.path)
        self.addCleanup(self.db.close)
        for table in ["chat_filing", "chats"]:
            columns = {row[1] for row in self.db.execute(f"PRAGMA table_info({table})")}
            for field in (["detached"] if table == "chat_filing" else ["bot", "starter_ok"]):
                if field not in columns:
                    self.db.execute(sql(filing if field == "detached" else host,
                                        f"ALTER TABLE {table} ADD COLUMN {field}"))
        self.db.execute(sql(filing, "CREATE INDEX IF NOT EXISTS filing_folder"))
        self.db.execute(sql(source("DesktopCopy"), "CREATE TABLE IF NOT EXISTS copied_desktop"))

    def reopen(self):
        self.db.commit()
        self.db.close()
        self.open_db()

    def write(self, key, stamp, folder=None, pending=0, snapshot=None):
        # Mirror PhoneHost.persist's Android CONFLICT_REPLACE and bind values.
        self.db.execute("""INSERT OR REPLACE INTO chats
            (id,title,provider,model,updated,turns,pending,bot,starter_ok,snapshot)
            VALUES (?,?,'profile','model',?,'[]',?,'',1,?)""", (key, key, stamp, pending, snapshot))
        if folder:
            self.db.execute(sql(filing, "INSERT INTO chat_filing(chat,folder)"), (key, folder))

    def remove(self):
        self.db.execute("DELETE FROM phone_groups WHERE id='a'")
        self.db.execute(sql(filing, "UPDATE chats SET snapshot=NULL WHERE id IN"), ("a",))
        self.db.execute(sql(filing, "UPDATE chat_filing SET folder=''"), ("a",))

    def move(self, key, folder):
        self.db.execute(sql(filing, "INSERT OR IGNORE INTO chat_filing"), (key,))
        self.db.execute(sql(filing, "UPDATE chats SET snapshot=NULL WHERE id=?"), (key, key, folder))
        self.db.execute(sql(filing, "UPDATE chat_filing SET folder=?"), (folder, folder, key))

    def location(self, key):
        return self.db.execute(sql(filing, "SELECT folder,detached"), (key,)).fetchone()

    def test_migration_archive_reopen_and_cleanup(self):
        self.assertEqual(self.location("old"), ("a", 0))
        self.remove()
        self.write("old", 9)
        self.reopen()
        self.assertEqual(self.location("old"), ("", 1))
        self.assertFalse(self.db.execute(preview, ("old", "9", "profile", "")).fetchall())
        self.db.execute(sql(filing, "UPDATE chat_filing SET archived"), (0, "old"))
        self.assertEqual(self.location("old"), ("", 1))
        self.assertEqual(self.db.execute(preview, ("old", "9", "profile", "")).fetchone(), ("[]",))
        self.db.execute("DELETE FROM chats WHERE id='old'")
        self.db.execute("DELETE FROM chat_filing WHERE chat='old'")
        self.reopen()
        self.assertIsNone(self.location("old"))

    def test_suggestion_prefix_lazy_backfill_and_recent_rows(self):
        self.write("plain", 3)
        self.write("private", 4, "a")
        self.write("other", 5, "b")
        self.write("pending", 6, pending=1)
        self.write("import", 7)
        self.db.execute("INSERT INTO copied_desktop VALUES ('origin','v','import','chat')")
        self.assertEqual(self.db.execute(starter, starter_args("a") + ("private", "4")).fetchone(), ("[]",))
        self.remove()
        self.write("private", 8)
        self.reopen()
        flags = {row[0]: row[8] for row in self.db.execute(tray)}
        self.assertEqual([flags[k] for k in ("plain", "private", "pending", "import")], [1, 0, 0, 0])
        for key, stamp in (("other", 5), ("pending", 6), ("import", 7), ("private", 8)):
            self.assertIsNone(self.db.execute(starter, starter_args() + (key, str(stamp))).fetchone())
        self.db.execute("UPDATE chats SET starter_ok=NULL")
        self.assertEqual(self.db.execute(backfill, starter_args()).fetchall(), [("plain",)])
        self.assertEqual(self.db.execute(backfill, starter_args("b")).fetchall(), [("other",)])

    def test_move_out_preserves_provenance_until_explicit_adoption(self):
        self.write("personal", 3)
        self.write("former", 4, "a")
        self.write("owner", 5, pending=1)
        self.move("former", "")
        self.move("former", "")
        self.move("personal", "")
        self.reopen()
        self.assertEqual(self.location("former"), ("", 1))
        self.assertEqual(self.location("personal"), ("", 0))
        self.assertIsNone(self.db.execute(starter, starter_args() + ("former", "4")).fetchone())
        self.assertEqual(self.db.execute(lookup_sql("RECENT"), lookup_args("owner")).fetchall(), [("personal", 3)])
        self.move("former", "b")
        self.assertEqual(self.location("former"), ("b", 0))

    def test_branch_and_explicit_adoption(self):
        self.write("private", 8, "a")
        self.remove()
        self.write("branch", 9)
        self.db.execute(sql(filing, "INSERT INTO chat_filing(chat,detached)"), ("branch", "private"))
        self.move("branch", "")
        self.reopen()
        self.assertEqual(self.location("branch"), ("", 1))
        self.move("branch", "b")
        self.assertEqual(self.location("branch"), ("b", 0))
        self.assertEqual(self.location("private"), ("", 1))
        self.assertEqual(self.db.execute(starter, starter_args("b") + ("branch", "9")).fetchone(), ("[]",))
        self.assertIsNone(self.db.execute(starter, starter_args() + ("branch", "9")).fetchone())

    def test_history_isolation_on_both_sides_and_explicit_preview(self):
        self.write("private", 2, "a")
        self.write("personal", 3)
        self.write("owner", 4, pending=1)
        self.remove()
        self.assertEqual(self.db.execute(lookup_sql("RECENT"), lookup_args("owner")).fetchall(), [("personal", 3)])
        self.assertFalse(self.db.execute(lookup_sql("RECENT"), lookup_args("private")).fetchall())
        self.assertIsNone(self.db.execute(lookup_sql("CONTENT"), lookup_args("owner") + ("private", "2")).fetchone())
        self.assertEqual(self.db.execute(preview, ("private", "2", "profile", "")).fetchone(), ("[]",))
        self.assertIsNone(self.db.execute(preview, ("private", "2", "other-profile", "")).fetchone())

    def test_lazy_read_rechecks_moved_or_deleted_owner(self):
        self.write("owner", 2, "b", pending=1)
        self.write("source", 3, "b")
        args = lookup_args("owner", "b") + ("source", "3")
        content = lookup_sql("CONTENT")
        self.assertEqual(self.db.execute(content, args).fetchone(), ("source", "[]"))
        self.move("owner", "a")
        self.assertIsNone(self.db.execute(content, args).fetchone())
        self.move("owner", "b")
        self.db.execute("DELETE FROM chats WHERE id='owner'")
        self.assertIsNone(self.db.execute(content, args).fetchone())

    def test_autoresume_reports_detached_latest_even_when_timestamps_tie(self):
        self.write("personal", 5)
        self.write("private", 5, "a")
        self.remove()
        self.reopen()
        self.assertEqual(self.db.execute(sql(host, "SELECT id,bot,coalesce(detached"), ("profile",)).fetchone(),
                         ("private", "", 1))
        self.assertEqual(self.db.execute(sql(host, "SELECT id,coalesce(detached"), ("", "profile")).fetchone(),
                         ("private", 1))

    def test_snapshot_cleared_on_project_remove_and_folder_change(self):
        self.write("proj_a", 2, "a", snapshot='{"session":"a"}')
        self.write("proj_b", 3, "b", snapshot='{"session":"b"}')
        self.write("personal", 4, snapshot='{"session":"p"}')
        # Moving to the same folder keeps snapshot; changing folder or detaching clears it.
        self.move("proj_b", "b")
        self.assertEqual(self.db.execute("SELECT snapshot FROM chats WHERE id='proj_b'").fetchone(),
                         ('{"session":"b"}',))
        self.move("proj_b", "")
        self.assertEqual(self.db.execute("SELECT snapshot FROM chats WHERE id='proj_b'").fetchone(), (None,))
        self.remove()
        self.assertEqual(self.db.execute("SELECT snapshot FROM chats WHERE id='proj_a'").fetchone(), (None,))
        self.assertEqual(self.db.execute("SELECT snapshot FROM chats WHERE id='personal'").fetchone(),
                         ('{"session":"p"}',))


if __name__ == "__main__":
    unittest.main()
