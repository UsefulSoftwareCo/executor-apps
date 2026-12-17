CREATE TABLE scheduled_runs (
  id TEXT PRIMARY KEY NOT NULL,
  owner TEXT NOT NULL,
  name TEXT NOT NULL,
  cron TEXT NOT NULL,
  time_zone TEXT NOT NULL,
  thread TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  checked_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  last_fired_at INTEGER,
  last_thread_id TEXT,
  last_thread_url TEXT,
  last_error TEXT
);
CREATE UNIQUE INDEX scheduled_runs_owner_name ON scheduled_runs (owner, name);
