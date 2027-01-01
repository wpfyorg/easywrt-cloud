CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, created INTEGER NOT NULL,
  trial_end INTEGER, deleted INTEGER
);
CREATE TABLE IF NOT EXISTS login_tokens (
  hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS login_tokens_expires ON login_tokens(expires);
CREATE TABLE IF NOT EXISTS sessions (
  hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_expires ON sessions(expires);

CREATE TABLE IF NOT EXISTS subscriptions (
  user_id INTEGER PRIMARY KEY, plan TEXT NOT NULL,
  status TEXT NOT NULL,
  period_end INTEGER, dodo_customer TEXT, dodo_subscription TEXT, updated INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS pairings (
  code TEXT PRIMARY KEY, poll_hash TEXT NOT NULL, user_id INTEGER, router_id INTEGER,
  model TEXT, expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS pairings_poll_hash ON pairings(poll_hash);
CREATE TABLE IF NOT EXISTS routers (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, token_hash TEXT UNIQUE NOT NULL,
  name TEXT, model TEXT, version TEXT, created INTEGER NOT NULL, last_seen INTEGER,
  offline_alerted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS routers_user ON routers(user_id);

CREATE TABLE IF NOT EXISTS samples (
  router_id INTEGER NOT NULL, at INTEGER NOT NULL,
  cpu REAL, mem REAL, temp REAL, rx_bps INTEGER, tx_bps INTEGER,
  clients INTEGER, latency_ms REAL, loss REAL, wan_up INTEGER,
  PRIMARY KEY (router_id, at)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS samples_hourly (
  router_id INTEGER NOT NULL, hour INTEGER NOT NULL,
  cpu_avg REAL, cpu_max REAL, mem_max REAL, temp_max REAL,
  rx_bytes INTEGER, tx_bytes INTEGER, clients_max INTEGER,
  latency_avg REAL, loss_avg REAL, down_minutes INTEGER,
  PRIMARY KEY (router_id, hour)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS devices (
  router_id INTEGER NOT NULL, mac TEXT NOT NULL, name TEXT,
  first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL,
  PRIMARY KEY (router_id, mac)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS device_traffic (
  router_id INTEGER NOT NULL, mac TEXT NOT NULL, hour INTEGER NOT NULL,
  rx_bytes INTEGER, tx_bytes INTEGER,
  PRIMARY KEY (router_id, mac, hour)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS snapshots (
  router_id INTEGER NOT NULL, id TEXT NOT NULL, since INTEGER NOT NULL, at INTEGER NOT NULL,
  domains TEXT NOT NULL, total INTEGER NOT NULL, dropped INTEGER NOT NULL,
  PRIMARY KEY (router_id, id)
);
CREATE INDEX IF NOT EXISTS snapshots_router_at ON snapshots(router_id, at);

-- One row per router counting segment (a boot, or a counter reset) in an accounting period.
CREATE TABLE IF NOT EXISTS usage (
  router_id INTEGER NOT NULL, period TEXT NOT NULL, segment TEXT NOT NULL,
  at INTEGER NOT NULL, rx INTEGER NOT NULL, tx INTEGER NOT NULL,
  PRIMARY KEY (router_id, period, segment)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS backups (
  id INTEGER PRIMARY KEY, router_id INTEGER NOT NULL, at INTEGER NOT NULL,
  size INTEGER NOT NULL, sha256 TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS backups_router ON backups(router_id, id);

CREATE TABLE IF NOT EXISTS actions (
  id INTEGER PRIMARY KEY, router_id INTEGER NOT NULL, type TEXT NOT NULL, args TEXT NOT NULL,
  created INTEGER NOT NULL, expires INTEGER NOT NULL,
  status TEXT NOT NULL,
  result TEXT
);
CREATE INDEX IF NOT EXISTS actions_router_status ON actions(router_id, status);

CREATE TABLE IF NOT EXISTS alert_channels (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  target TEXT NOT NULL, verified INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS alert_channels_user ON alert_channels(user_id, kind);
CREATE TABLE IF NOT EXISTS alert_rules (
  user_id INTEGER NOT NULL, kind TEXT NOT NULL, enabled INTEGER NOT NULL,
  PRIMARY KEY (user_id, kind)
);
CREATE TABLE IF NOT EXISTS alert_events (
  id INTEGER PRIMARY KEY, router_id INTEGER NOT NULL, kind TEXT NOT NULL,
  at INTEGER NOT NULL, detail TEXT, sent INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS alert_events_router_kind ON alert_events(router_id, kind, at);
CREATE INDEX IF NOT EXISTS alert_events_unsent ON alert_events(sent, id);

CREATE TABLE IF NOT EXISTS history_store (
  router_id INTEGER PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0,
  days INTEGER NOT NULL DEFAULT 30, epoch INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS history_pieces (
  router_id INTEGER NOT NULL, kind TEXT NOT NULL, day TEXT NOT NULL,
  size INTEGER NOT NULL, sha256 TEXT NOT NULL, updated INTEGER NOT NULL, epoch INTEGER NOT NULL,
  body BLOB NOT NULL,
  PRIMARY KEY (router_id, kind, day)
) WITHOUT ROWID;
