"""SQLite persistence. Transactions are short; subprocesses never hold DB locks."""

from contextlib import contextmanager
import hashlib
import json
import shutil
from pathlib import Path
import sqlite3
import time
import uuid


def uid():
    return uuid.uuid4().hex


def encode(value):
    return json.dumps(value, ensure_ascii=False)


SCHEMA = """
CREATE TABLE runs (
 id TEXT PRIMARY KEY, request TEXT NOT NULL, preset TEXT NOT NULL,
 targets TEXT NOT NULL, scope TEXT NOT NULL, context TEXT NOT NULL,
 source_run TEXT REFERENCES runs(id), config TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'draft', revision INTEGER NOT NULL DEFAULT 0,
 approved_revision INTEGER, owner TEXT, error TEXT,
 created_at REAL NOT NULL, started_at REAL, finished_at REAL
);
CREATE TABLE steps (
 id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id),
 revision INTEGER NOT NULL, position INTEGER NOT NULL,
 operation TEXT NOT NULL, title TEXT NOT NULL, instruction TEXT NOT NULL,
 targets TEXT NOT NULL, options TEXT NOT NULL, depends_on TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending', output TEXT,
 UNIQUE(run_id, revision, position)
);
CREATE TABLE attempts (
 id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id),
 step_id TEXT NOT NULL REFERENCES steps(id), number INTEGER NOT NULL,
 status TEXT NOT NULL, started_at REAL NOT NULL, finished_at REAL,
 heartbeat REAL NOT NULL, pid INTEGER, process_created_at REAL,
 exit_code INTEGER, error TEXT, UNIQUE(step_id, number)
);
CREATE TABLE events (
 id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL REFERENCES runs(id),
 step_id TEXT REFERENCES steps(id), attempt_id TEXT REFERENCES attempts(id),
 kind TEXT NOT NULL, message TEXT NOT NULL, created_at REAL NOT NULL
);
CREATE INDEX events_run_cursor ON events(run_id, id);
CREATE TABLE artifacts (
 id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id),
 step_id TEXT REFERENCES steps(id), attempt_id TEXT REFERENCES attempts(id),
 path TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL,
 size INTEGER NOT NULL, sha256 TEXT NOT NULL, created_at REAL NOT NULL,
 UNIQUE(run_id, path)
);
CREATE TABLE findings (
 id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id),
 step_id TEXT NOT NULL REFERENCES steps(id), attempt_id TEXT NOT NULL REFERENCES attempts(id),
 fingerprint TEXT NOT NULL, data TEXT NOT NULL,
 UNIQUE(attempt_id, fingerprint)
);
CREATE TABLE llm_calls (
 id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id),
 step_id TEXT NOT NULL REFERENCES steps(id), attempt_id TEXT NOT NULL REFERENCES attempts(id),
 role TEXT NOT NULL, model TEXT NOT NULL, provider TEXT NOT NULL,
 input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0,
 latency_ms INTEGER NOT NULL, status TEXT NOT NULL, error TEXT, created_at REAL NOT NULL
);
CREATE TABLE templates (
 id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, data TEXT NOT NULL, created_at REAL NOT NULL
);
CREATE INDEX runs_status_created ON runs(status, created_at);
"""

TOOLS_SCHEMA = """CREATE TABLE tool_calls (
 id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id),
 step_id TEXT NOT NULL REFERENCES steps(id), attempt_id TEXT NOT NULL REFERENCES attempts(id),
 tool TEXT NOT NULL, arguments TEXT NOT NULL, status TEXT NOT NULL,
 output TEXT, exit_code INTEGER, error TEXT, started_at REAL NOT NULL, finished_at REAL
)"""


class Store:
    def __init__(self, root):
        self.root = Path(root).resolve()
        self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.path = self.root / "workspace.sqlite3"
        with self.db() as db:
            db.execute("PRAGMA journal_mode=WAL")
            version = db.execute("PRAGMA user_version").fetchone()[0]
            if version > 2:
                raise RuntimeError("Workspace database was created by a newer version")
            if version == 0:
                # A transaction plus IF-NOT-EXISTS is insufficient for version races.
                db.execute("BEGIN IMMEDIATE")
                try:
                    if db.execute("PRAGMA user_version").fetchone()[0] == 0:
                        for statement in SCHEMA.split(";"):
                            if statement.strip():
                                db.execute(statement)
                        db.execute("PRAGMA user_version=1")
                    db.commit()
                except Exception:
                    db.rollback()
                    raise
            db.execute("BEGIN IMMEDIATE")
            try:
                if db.execute("PRAGMA user_version").fetchone()[0] < 2:
                    db.execute(TOOLS_SCHEMA)
                    db.execute("PRAGMA user_version=2")
                db.execute("""CREATE TABLE IF NOT EXISTS llm_call_metadata (
                    call_id TEXT PRIMARY KEY REFERENCES llm_calls(id),
                    actual_model TEXT, cost_usd REAL, response_validation TEXT NOT NULL
                )""")
                db.commit()
            except Exception:
                db.rollback()
                raise

    @contextmanager
    def db(self, write=False):
        db = sqlite3.connect(self.path, timeout=10, isolation_level=None)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        db.execute("PRAGMA busy_timeout=10000")
        try:
            if write:
                db.execute("BEGIN IMMEDIATE")
            yield db
            if write:
                db.commit()
        except Exception:
            if write:
                db.rollback()
            raise
        finally:
            db.close()

    def create_run(self, data, config):
        run_id = uid()
        directory = self.root / "runs" / run_id / "inputs"
        try:
            with self.db(True) as db:
                db.execute("""INSERT INTO runs
                    (id,request,preset,targets,scope,context,source_run,config,created_at)
                    VALUES (?,?,?,?,?,?,?,?,?)""", (run_id, data["request"], data["preset"],
                    encode(data["targets"]), encode(data["scope"]), data["context"],
                    data.get("source_run"), encode(config), time.time()))
                # Snapshot only the immediate source's inputs. Both the clone
                # endpoint and the browser's create-with-source path use this.
                # Independent files keep reviewed context immutable even when
                # the source is still a draft and receives more attachments.
                if data.get("source_run"):
                    inputs = db.execute("SELECT * FROM artifacts WHERE run_id=? AND kind='input'",
                                        (data["source_run"],)).fetchall()
                    if len(inputs) > 8:
                        raise ValueError("A task supports at most 8 input files")
                    for item in inputs:
                        source = (self.root / item["path"]).resolve()
                        if not source.is_relative_to(self.root):
                            raise ValueError("Source input is outside the workspace")
                        with source.open("rb") as handle:
                            content = handle.read(2 * 1024 * 1024 + 1)
                        digest = hashlib.sha256(content).hexdigest()
                        if len(content) > 2 * 1024 * 1024 or digest != item["sha256"]:
                            raise ValueError("Source input no longer matches its saved evidence")
                        directory.mkdir(parents=True, exist_ok=True, mode=0o700)
                        item_id = uid()
                        path = directory / item_id
                        path.write_bytes(content)
                        db.execute("INSERT INTO artifacts(id,run_id,path,name,kind,size,sha256,created_at) "
                            "VALUES (?,?,?,?,?,?,?,?)", (item_id, run_id, str(path.relative_to(self.root)),
                            item["name"], "input", len(content), digest, time.time()))
                        db.execute("INSERT INTO events(run_id,kind,message,created_at) VALUES (?,'status',?,?)",
                            (run_id, f"Inherited input file {item['name']} from source run "
                             f"{data['source_run']} (artifact {item['id']}).", time.time()))
        except BaseException:
            shutil.rmtree(directory.parent, ignore_errors=True)
            raise
        self.event(run_id, "status", "Task saved. Build a plan to continue.")
        return self.get_run(run_id)

    def get_run(self, run_id):
        with self.db() as db:
            row = db.execute("SELECT * FROM runs WHERE id=?", (run_id,)).fetchone()
            if not row:
                raise KeyError("Run not found")
            run = dict(row)
            for key in ("targets", "scope", "config"):
                run[key] = json.loads(run[key])
            rows = db.execute("SELECT * FROM steps WHERE run_id=? ORDER BY revision,position",
                              (run_id,)).fetchall()
            run["steps"] = []
            run["archived_steps"] = []
            for item in rows:
                step = dict(item)
                for key in ("targets", "options", "depends_on", "output"):
                    step[key] = json.loads(step[key]) if step[key] is not None else None
                step["attempts"] = [dict(a) for a in db.execute(
                    "SELECT * FROM attempts WHERE step_id=? ORDER BY number", (step["id"],))]
                destination = "steps" if step["revision"] in {0, run["revision"]} else "archived_steps"
                run[destination].append(step)
            run["artifacts"] = [dict(a) for a in db.execute(
                "SELECT * FROM artifacts WHERE run_id=? ORDER BY created_at", (run_id,))]
            run["findings"] = [dict(f, data=json.loads(f["data"])) for f in db.execute(
                "SELECT * FROM findings WHERE run_id=?", (run_id,))]
            latest = {s["attempts"][-1]["id"] for s in run["steps"] if s["revision"] and s["attempts"]}
            for finding in run["findings"]:
                finding["is_current"] = finding["attempt_id"] in latest
            run["llm_calls"] = [dict(c) for c in db.execute(
                "SELECT * FROM llm_calls WHERE run_id=? ORDER BY created_at", (run_id,))]
            run["tool_calls"] = [dict(c, arguments=json.loads(c["arguments"]),
                output=json.loads(c["output"]) if c["output"] is not None else None) for c in db.execute(
                "SELECT * FROM tool_calls WHERE run_id=? ORDER BY started_at", (run_id,))]
        return run

    def list_runs(self, query="", status="", offset=0, limit=30):
        where, args = ["1=1"], []
        if query:
            where.append("(request LIKE ? OR id LIKE ?)")
            args += ["%" + query + "%"] * 2
        if status:
            where.append("status=?")
            args.append(status)
        clause = " AND ".join(where)
        with self.db() as db:
            total = db.execute("SELECT COUNT(*) FROM runs WHERE " + clause, args).fetchone()[0]
            rows = db.execute("SELECT id,request,preset,status,created_at,finished_at,source_run "
                "FROM runs WHERE " + clause + " ORDER BY created_at DESC LIMIT ? OFFSET ?",
                args + [limit, offset]).fetchall()
        return {"runs": [dict(r) for r in rows], "total": total}

    def event(self, run_id, kind, message, step_id=None, attempt_id=None):
        with self.db(True) as db:
            cursor = db.execute("INSERT INTO events(run_id,step_id,attempt_id,kind,message,created_at) "
                "VALUES (?,?,?,?,?,?)", (run_id, step_id, attempt_id, kind, str(message), time.time()))
            return cursor.lastrowid

    def events(self, run_id, after=0, limit=500, step_id=None):
        sql = "SELECT * FROM events WHERE run_id=? AND id>?"
        args = [run_id, after]
        if step_id:
            sql += " AND step_id=?"
            args.append(step_id)
        with self.db() as db:
            rows = db.execute(sql + " ORDER BY id LIMIT ?", args + [limit]).fetchall()
        return [dict(r) for r in rows]

    def update_run(self, run_id, **fields):
        allowed = {"status", "owner", "error", "started_at", "finished_at", "approved_revision"}
        if not fields or not set(fields) <= allowed:
            raise ValueError("Invalid run update")
        with self.db(True) as db:
            db.execute("UPDATE runs SET " + ",".join(k + "=?" for k in fields) + " WHERE id=?",
                       list(fields.values()) + [run_id])

    def planning_step(self, run_id):
        with self.db(True) as db:
            row = db.execute("SELECT id FROM steps WHERE run_id=? AND revision=0", (run_id,)).fetchone()
            if row:
                return row[0]
            step_id = uid()
            db.execute("""INSERT INTO steps
                (id,run_id,revision,position,operation,title,instruction,targets,options,depends_on)
                VALUES (?,?,0,0,'plan','Build a plan','','[]','{}','[]')""", (step_id, run_id))
        return step_id

    def replace_plan(self, run_id, steps, expected_revision, from_worker=False):
        with self.db(True) as db:
            run = db.execute("SELECT status,revision FROM runs WHERE id=?", (run_id,)).fetchone()
            if not run:
                raise KeyError("Run not found")
            allowed = {"planning"} if from_worker else {"draft", "ready", "failed", "interrupted", "cancelled", "timeout"}
            if run["status"] not in allowed or run["revision"] != expected_revision:
                raise ValueError("The plan changed or the run is busy. Reload it first.")
            revision = run["revision"] + 1
            for position, step in enumerate(steps, 1):
                db.execute("""INSERT INTO steps
                    (id,run_id,revision,position,operation,title,instruction,targets,options,depends_on)
                    VALUES (?,?,?,?,?,?,?,?,?,?)""", (uid(), run_id, revision, position,
                    step["operation"], step["title"], step["instruction"], encode(step["targets"]),
                    encode(step["options"]), encode(step["depends_on"])))
            db.execute("UPDATE runs SET revision=?,approved_revision=NULL,status='ready',owner=NULL,"
                       "error=NULL,finished_at=NULL WHERE id=?", (revision, run_id))
            db.execute("INSERT INTO events(run_id,kind,message,created_at) VALUES (?,'status',?,?)",
                       (run_id, f"Plan revision {revision} is ready for review.", time.time()))

    def enqueue(self, run_id, action, revision=None):
        with self.db(True) as db:
            run = db.execute("SELECT status,revision FROM runs WHERE id=?", (run_id,)).fetchone()
            if not run:
                raise KeyError("Run not found")
            if action == "plan":
                allowed, status = {"draft", "ready", "failed", "interrupted", "cancelled", "timeout"}, "planning"
            else:
                allowed, status = {"ready", "failed", "interrupted", "cancelled", "timeout"}, "queued"
                if revision != run["revision"] or not revision:
                    raise ValueError("Approve the current plan revision before execution")
                if not db.execute("SELECT 1 FROM steps WHERE run_id=? AND revision=?",
                                  (run_id, revision)).fetchone():
                    raise ValueError("Build a plan first")
            if run["status"] not in allowed:
                raise ValueError("Run is already active or completed. Clone completed runs.")
            db.execute("UPDATE runs SET status=?,owner=NULL,error=NULL,finished_at=NULL,"
                       "approved_revision=? WHERE id=?", (status, revision if action != "plan" else None, run_id))
        self.event(run_id, "status", "Planning requested." if action == "plan" else "Execution queued.")

    def claim(self, owner):
        with self.db(True) as db:
            row = db.execute("SELECT id,status FROM runs WHERE status IN ('planning','queued') "
                             "AND owner IS NULL ORDER BY created_at LIMIT 1").fetchone()
            if row:
                db.execute("UPDATE runs SET owner=?,status=?,started_at=COALESCE(started_at,?) WHERE id=?",
                           (owner, "running" if row["status"] == "queued" else "planning", time.time(), row["id"]))
                return row["id"], row["status"]
        return None

    def begin_attempt(self, run_id, step_id):
        attempt_id, now = uid(), time.time()
        with self.db(True) as db:
            number = db.execute("SELECT COALESCE(MAX(number),0)+1 FROM attempts WHERE step_id=?",
                                (step_id,)).fetchone()[0]
            db.execute("INSERT INTO attempts(id,run_id,step_id,number,status,started_at,heartbeat) "
                       "VALUES (?,?,?,?,'running',?,?)", (attempt_id, run_id, step_id, number, now, now))
            db.execute("UPDATE steps SET status='running',output=NULL WHERE id=?", (step_id,))
        return attempt_id

    def process(self, attempt_id, pid, created_at):
        with self.db(True) as db:
            db.execute("UPDATE attempts SET pid=?,process_created_at=? WHERE id=?",
                       (pid, created_at, attempt_id))

    def finish_attempt(self, step_id, attempt_id, status, output=None, error=None, exit_code=None):
        with self.db(True) as db:
            db.execute("UPDATE attempts SET status=?,error=?,exit_code=?,finished_at=? WHERE id=?",
                       (status, error, exit_code, time.time(), attempt_id))
            db.execute("UPDATE steps SET status=?,output=? WHERE id=?", (status,
                       encode(output) if output is not None else None, step_id))

    def heartbeat(self, owner):
        with self.db(True) as db:
            db.execute("UPDATE attempts SET heartbeat=? WHERE status='running' AND run_id IN "
                       "(SELECT id FROM runs WHERE owner=?)", (time.time(), owner))

    def recover(self):
        with self.db(True) as db:
            rows = db.execute("SELECT id FROM runs WHERE owner IS NOT NULL AND "
                "status IN ('planning','running','cancelling')").fetchall()
            db.execute("UPDATE runs SET status='interrupted',owner=NULL,finished_at=?,"
                       "error='Worker restarted. Review previous attempts before retrying.' "
                       "WHERE owner IS NOT NULL AND status IN ('planning','running','cancelling')", (time.time(),))
            db.execute("UPDATE steps SET status='interrupted' WHERE status='running'")
            db.execute("UPDATE attempts SET status='interrupted',finished_at=? WHERE status='running'", (time.time(),))
            db.execute("UPDATE tool_calls SET status='interrupted',finished_at=? WHERE status='running'", (time.time(),))
        for row in rows:
            self.event(row["id"], "error", "Worker restarted; execution was interrupted. No automatic retry.")

    def artifact(self, run_id, path, kind, step_id=None, attempt_id=None):
        path = Path(path).resolve()
        relative = str(path.relative_to(self.root))
        digest = hashlib.sha256()
        with path.open("rb") as handle:
            for chunk in iter(lambda: handle.read(65536), b""):
                digest.update(chunk)
        item_id = uid()
        with self.db(True) as db:
            db.execute("""INSERT INTO artifacts
                (id,run_id,step_id,attempt_id,path,name,kind,size,sha256,created_at)
                VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(run_id,path) DO NOTHING""",
                (item_id, run_id, step_id, attempt_id, relative, path.name, kind,
                 path.stat().st_size, digest.hexdigest(), time.time()))
        return item_id

    def add_findings(self, run_id, step_id, attempt_id, findings):
        with self.db(True) as db:
            for finding in findings:
                identity = [str(finding.get(k) or "").strip().lower()
                            for k in ("title", "target_url", "vuln_class")]
                fingerprint = hashlib.sha256(encode(identity).encode()).hexdigest()
                db.execute("INSERT OR IGNORE INTO findings VALUES (?,?,?,?,?,?)",
                           (uid(), run_id, step_id, attempt_id, fingerprint, encode(finding)))

    def llm_call(self, run_id, step_id, attempt_id, **data):
        call_id = uid()
        with self.db(True) as db:
            db.execute("""INSERT INTO llm_calls
                (id,run_id,step_id,attempt_id,role,model,provider,input_tokens,output_tokens,
                 latency_ms,status,error,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (call_id, run_id, step_id, attempt_id, data["role"], data["model"], data["provider"],
                 data.get("input_tokens", 0), data.get("output_tokens", 0), data["latency_ms"],
                 data["status"], data.get("error"), time.time()))
            db.execute("INSERT INTO llm_call_metadata VALUES (?,?,?,?)",
                       (call_id, data.get("actual_model"), data.get("cost_usd"),
                        data.get("response_validation", "not_reported")))

    def begin_tool(self, run_id, step_id, attempt_id, tool, arguments):
        call_id = uid()
        with self.db(True) as db:
            db.execute("INSERT INTO tool_calls(id,run_id,step_id,attempt_id,tool,arguments,status,started_at) "
                       "VALUES (?,?,?,?,?,?,'running',?)",
                       (call_id, run_id, step_id, attempt_id, tool, encode(arguments), time.time()))
        return call_id

    def finish_tool(self, call_id, status, output=None, exit_code=None, error=None):
        with self.db(True) as db:
            db.execute("UPDATE tool_calls SET status=?,output=?,exit_code=?,error=?,finished_at=? WHERE id=?",
                       (status, encode(output) if output is not None else None, exit_code, error, time.time(), call_id))
