-- v18：播客/UP 主订阅与人物分组；首次拉取只记录水位，不产生未读洪水。

CREATE TABLE subscription_groups (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  cover       TEXT,
  description TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX idx_subscription_groups_name ON subscription_groups(name COLLATE NOCASE);

CREATE TABLE subscriptions (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id          INTEGER REFERENCES subscription_groups(id) ON DELETE SET NULL,
  platform          TEXT NOT NULL,
  kind              TEXT NOT NULL,
  target_id         TEXT NOT NULL,
  name              TEXT NOT NULL,
  cover             TEXT,
  author            TEXT,
  description       TEXT,
  extra             TEXT,
  enabled           INTEGER NOT NULL DEFAULT 1,
  last_checked_at   TEXT,
  last_success_at   TEXT,
  last_published_at INTEGER,
  last_error        TEXT,
  error_count       INTEGER NOT NULL DEFAULT 0,
  next_check_at     TEXT,
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at        TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (platform, kind, target_id)
);
CREATE INDEX idx_subscriptions_next_check ON subscriptions(next_check_at);
CREATE INDEX idx_subscriptions_group ON subscriptions(group_id);

CREATE TABLE subscription_updates (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  subscription_id INTEGER NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  group_id        INTEGER REFERENCES subscription_groups(id) ON DELETE SET NULL,
  platform        TEXT NOT NULL,
  track_id        TEXT NOT NULL,
  published_at    INTEGER,
  title           TEXT NOT NULL,
  artist          TEXT NOT NULL DEFAULT '',
  cover           TEXT,
  duration        INTEGER,
  work_key        TEXT,
  duplicate_of    INTEGER REFERENCES subscription_updates(id) ON DELETE SET NULL,
  content_kind    TEXT NOT NULL DEFAULT 'other',
  music_score     REAL NOT NULL DEFAULT 0,
  read_at         TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (subscription_id, platform, track_id)
);
CREATE INDEX idx_subscription_updates_group ON subscription_updates(group_id, published_at DESC);
CREATE INDEX idx_subscription_updates_read ON subscription_updates(read_at);
CREATE INDEX idx_subscription_updates_work ON subscription_updates(group_id, work_key);
