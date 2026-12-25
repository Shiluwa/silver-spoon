import { DatabaseSync } from 'node:sqlite';
import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS contacts (
  id INTEGER PRIMARY KEY, phone TEXT NOT NULL UNIQUE, name TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS groups (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE);
CREATE TABLE IF NOT EXISTS group_members (
  group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, contact_id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS optouts (phone TEXT PRIMARY KEY, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS campaigns (
  id INTEGER PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,            -- stops a double click from sending two times
  body TEXT NOT NULL,
  test INTEGER NOT NULL,                 -- 1: created in test mode, never sent for real
  status TEXT NOT NULL DEFAULT 'active', -- active, paused, cancelled
  created_at INTEGER NOT NULL,
  send_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  gateway_id TEXT NOT NULL UNIQUE,
  phone TEXT NOT NULL,
  name TEXT NOT NULL,
  body TEXT NOT NULL,
  parts INTEGER NOT NULL,
  -- queued, sending, accepted, sent, delivered, failed, cancelled, opted_out
  status TEXT NOT NULL DEFAULT 'queued',
  waiting INTEGER NOT NULL DEFAULT 0,    -- 1: the phone did not start on this message yet
  error TEXT NOT NULL DEFAULT '',
  accepted_at INTEGER,
  checks INTEGER NOT NULL DEFAULT 0,
  next_check INTEGER,
  updated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS messages_campaign ON messages(campaign_id, status);
CREATE INDEX IF NOT EXISTS messages_status ON messages(status);
CREATE INDEX IF NOT EXISTS messages_check ON messages(next_check) WHERE next_check IS NOT NULL;
CREATE TABLE IF NOT EXISTS send_log (at INTEGER NOT NULL, parts INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS send_log_at ON send_log(at);
`;

export const DEFAULTS = {
  business_name: 'Bulk SMS',
  mode: 'test', // test, local, cloud
  gateway_url: '',
  gateway_user: '',
  gateway_password: '',
  sim: '', // empty: the SIM that the phone uses by default
  per_hour: '55',
  per_day: '500',
  start_hour: '8',
  end_hour: '20',
};

export function openDb(dir) {
  let file = ':memory:';
  if (dir) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    file = join(dir, 'sms.db');
  }
  const db = new DatabaseSync(file);
  if (dir) chmodSync(file, 0o600);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
  db.exec(SCHEMA);

  const cache = new Map();
  const prepare = (sql) => {
    if (!cache.has(sql)) cache.set(sql, db.prepare(sql));
    return cache.get(sql);
  };
  const store = {
    all: (sql, ...args) => prepare(sql).all(...args),
    get: (sql, ...args) => prepare(sql).get(...args),
    run: (sql, ...args) => prepare(sql).run(...args),
    transaction(fn) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = fn();
        db.exec('COMMIT');
        return result;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
    settings() {
      const rows = store.all('SELECT key, value FROM settings');
      return { ...DEFAULTS, ...Object.fromEntries(rows.map((r) => [r.key, r.value])) };
    },
    set(key, value) {
      store.run('INSERT INTO settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        key, String(value));
    },
    close: () => db.close(),
  };
  return store;
}
