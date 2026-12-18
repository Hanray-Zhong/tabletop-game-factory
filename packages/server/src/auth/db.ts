import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

export interface AuthDatabase {
  readonly db: DatabaseSync;
  readonly dbPath: string;
  close: () => void;
}

const DEFAULT_DB_FILENAME = 'factory.db';

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  nickname TEXT NOT NULL,
  local_packs_dir TEXT,
  local_mods_dir TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS user_active_packs (
  user_id TEXT NOT NULL,
  game_id TEXT NOT NULL,
  pack_id TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, game_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
`;

function resolveRepoRoot(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(currentDir, '../../../..');
}

/**
 * Resolves the account database path from DB_PATH, DATA_DIR, or <repoRoot>/data/factory.db.
 */
export function resolveDefaultDbPath(
  rawDataDir = process.env.DATA_DIR,
  rawDbPath = process.env.DB_PATH,
): string {
  if (rawDbPath && rawDbPath.trim() !== '') {
    const trimmed = rawDbPath.trim();
    return trimmed === ':memory:' ? ':memory:' : path.resolve(trimmed);
  }
  const baseDir =
    rawDataDir && rawDataDir.trim() !== ''
      ? path.resolve(rawDataDir.trim())
      : path.resolve(resolveRepoRoot(), 'data');
  return path.join(baseDir, DEFAULT_DB_FILENAME);
}

/**
 * Opens and initializes the node:sqlite database schema for lightweight accounts and S2 active packs.
 */
export function openAuthDatabase(requestedPath?: string): AuthDatabase {
  const resolvedPath =
    requestedPath && requestedPath.trim() !== ''
      ? requestedPath.trim() === ':memory:'
        ? ':memory:'
        : path.resolve(requestedPath.trim())
      : resolveDefaultDbPath();

  if (resolvedPath !== ':memory:') {
    fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
  }

  const db = new DatabaseSync(resolvedPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  if (resolvedPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  db.exec(SCHEMA_SQL);

  // Idempotent migration for existing databases created before local_mods_dir was introduced.
  const userColumns = db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
  if (!userColumns.some((col) => col.name === 'local_mods_dir')) {
    db.exec('ALTER TABLE users ADD COLUMN local_mods_dir TEXT;');
  }

  let closed = false;
  return {
    db,
    dbPath: resolvedPath,
    close() {
      if (closed) return;
      closed = true;
      if (db.isOpen) {
        db.close();
      }
    },
  };
}
