import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

export interface UserProfile {
  id: string;
  username: string;
  nickname: string;
  localPacksDir: string | null;
  localModsDir: string | null;
  activePacks: Record<string, string>;
}

export type AuthActionResult<T> =
  | { ok: true; data: T; sessionToken?: string }
  | { ok: false; status: number; code: string; message: string };

const USERNAME_RE = /^[a-zA-Z0-9_-]{3,32}$/;
const MIN_PASSWORD_LEN = 6;
const MAX_PASSWORD_LEN = 256;
const MAX_NICKNAME_LEN = 64;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const SCRYPT_KEY_BYTES = 64;
const DUMMY_SALT = '000102030405060708090a0b0c0d0e0f';

interface DbUserRow {
  id: string;
  username: string;
  password_hash: string;
  password_salt: string;
  nickname: string;
  local_packs_dir: string | null;
  local_mods_dir: string | null;
}

interface DbSessionRow {
  token: string;
  user_id: string;
  expires_at: string;
}

interface DbActivePackRow {
  game_id: string;
  pack_id: string;
}

function hashPassword(password: string, saltHex: string): string {
  return crypto.scryptSync(password, saltHex, SCRYPT_KEY_BYTES).toString('hex');
}

function verifyPasswordHash(password: string, saltHex: string, expectedHashHex: string): boolean {
  const derived = crypto.scryptSync(password, saltHex, SCRYPT_KEY_BYTES);
  const expected = Buffer.from(expectedHashHex, 'hex');
  if (derived.byteLength !== expected.byteLength) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function resolveAndPrepareLocalDir(
  rawDir: string,
  fieldLabel = 'localPacksDir',
): { ok: true; realDir: string } | { ok: false; status: number; code: string; message: string } {
  const trimmed = rawDir.trim();
  if (!trimmed || trimmed.includes('\0')) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_LOCAL_DIR',
      message: `${fieldLabel} must be a non-empty valid path`,
    };
  }

  let expanded = trimmed;
  if (trimmed === '~') {
    expanded = os.homedir();
  } else if (trimmed.startsWith('~/')) {
    expanded = path.join(os.homedir(), trimmed.slice(2));
  }

  if (!path.isAbsolute(expanded)) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_LOCAL_DIR',
      message: `${fieldLabel} must be an absolute path (or start with ~/)`,
    };
  }

  const normalized = path.resolve(expanded);
  try {
    fs.mkdirSync(normalized, { recursive: true });
    const stat = fs.statSync(normalized);
    if (!stat.isDirectory()) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_LOCAL_DIR',
        message: `${fieldLabel} must point to a directory`,
      };
    }
    fs.accessSync(normalized, fs.constants.R_OK | fs.constants.W_OK);
    const realDir = fs.realpathSync(normalized);
    return { ok: true, realDir };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      status: 400,
      code: 'INVALID_LOCAL_DIR',
      message: `Cannot prepare writable ${fieldLabel}: ${detail}`,
    };
  }
}

/**
 * Account, session, profile, and per-game active pack persistence service backed by node:sqlite.
 */
export class AuthService {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  private loadActivePacksMap(userId: string): Record<string, string> {
    const rows = this.db
      .prepare('SELECT game_id, pack_id FROM user_active_packs WHERE user_id = ?')
      .all(userId) as unknown as DbActivePackRow[];
    const result: Record<string, string> = {};
    for (const row of rows) {
      result[String(row.game_id)] = String(row.pack_id);
    }
    return result;
  }

  private toUserProfile(row: DbUserRow): UserProfile {
    return {
      id: String(row.id),
      username: String(row.username),
      nickname: String(row.nickname),
      localPacksDir: row.local_packs_dir === null ? null : String(row.local_packs_dir),
      localModsDir: row.local_mods_dir === null ? null : String(row.local_mods_dir),
      activePacks: this.loadActivePacksMap(String(row.id)),
    };
  }

  private createSession(userId: string): string {
    const token = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    const createdAt = new Date(now).toISOString();
    const expiresAt = new Date(now + SESSION_TTL_MS).toISOString();
    this.db
      .prepare('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(token, userId, createdAt, expiresAt);
    return token;
  }

  register(input: {
    username: unknown;
    password: unknown;
    nickname?: unknown;
  }): AuthActionResult<UserProfile> {
    if (typeof input.username !== 'string' || !USERNAME_RE.test(input.username)) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_USERNAME',
        message: 'Username must be 3-32 characters using letters, digits, _ or -',
      };
    }
    if (
      typeof input.password !== 'string' ||
      input.password.length < MIN_PASSWORD_LEN ||
      input.password.length > MAX_PASSWORD_LEN
    ) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_PASSWORD',
        message: `Password must be between ${MIN_PASSWORD_LEN} and ${MAX_PASSWORD_LEN} characters`,
      };
    }

    let nickname = input.username;
    if (input.nickname !== undefined) {
      if (typeof input.nickname !== 'string') {
        return { ok: false, status: 400, code: 'INVALID_NICKNAME', message: 'Invalid nickname' };
      }
      const trimmedNick = input.nickname.trim();
      if (trimmedNick.length > MAX_NICKNAME_LEN || trimmedNick.includes('\0')) {
        return {
          ok: false,
          status: 400,
          code: 'INVALID_NICKNAME',
          message: `Nickname must be 1-${MAX_NICKNAME_LEN} characters`,
        };
      }
      if (trimmedNick.length > 0) {
        nickname = trimmedNick;
      }
    }

    const existing = this.db
      .prepare('SELECT id FROM users WHERE username = ?')
      .get(input.username) as { id: string } | undefined;
    if (existing) {
      return {
        ok: false,
        status: 409,
        code: 'USERNAME_TAKEN',
        message: `Username "${input.username}" is already registered`,
      };
    }

    const id = crypto.randomUUID();
    const salt = crypto.randomBytes(16).toString('hex');
    const passwordHash = hashPassword(input.password, salt);
    const nowIso = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO users (id, username, password_hash, password_salt, nickname, local_packs_dir, local_mods_dir, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
      )
      .run(id, input.username, passwordHash, salt, nickname, nowIso, nowIso);

    const sessionToken = this.createSession(id);
    const profile: UserProfile = {
      id,
      username: input.username,
      nickname,
      localPacksDir: null,
      localModsDir: null,
      activePacks: {},
    };
    return { ok: true, data: profile, sessionToken };
  }

  login(input: { username: unknown; password: unknown }): AuthActionResult<UserProfile> {
    if (typeof input.username !== 'string' || typeof input.password !== 'string') {
      return {
        ok: false,
        status: 401,
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid username or password',
      };
    }

    const row = this.db
      .prepare(
        'SELECT id, username, password_hash, password_salt, nickname, local_packs_dir, local_mods_dir FROM users WHERE username = ?',
      )
      .get(input.username) as unknown as DbUserRow | undefined;

    if (!row) {
      // Run scrypt even when user is missing to keep timing uniform against enumeration.
      hashPassword(input.password.slice(0, MAX_PASSWORD_LEN), DUMMY_SALT);
      return {
        ok: false,
        status: 401,
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid username or password',
      };
    }

    if (
      input.password.length > MAX_PASSWORD_LEN ||
      !verifyPasswordHash(input.password, String(row.password_salt), String(row.password_hash))
    ) {
      return {
        ok: false,
        status: 401,
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid username or password',
      };
    }

    const sessionToken = this.createSession(String(row.id));
    return { ok: true, data: this.toUserProfile(row), sessionToken };
  }

  logout(token: string | null): void {
    if (!token) return;
    this.db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  }

  getUserBySessionToken(token: string | null): UserProfile | null {
    if (!token) return null;
    const session = this.db
      .prepare('SELECT token, user_id, expires_at FROM sessions WHERE token = ?')
      .get(token) as unknown as DbSessionRow | undefined;
    if (!session) return null;

    if (Date.parse(String(session.expires_at)) <= Date.now()) {
      this.db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
      return null;
    }

    const userRow = this.db
      .prepare(
        'SELECT id, username, password_hash, password_salt, nickname, local_packs_dir, local_mods_dir FROM users WHERE id = ?',
      )
      .get(String(session.user_id)) as unknown as DbUserRow | undefined;
    if (!userRow) return null;
    return this.toUserProfile(userRow);
  }

  getUserById(userId: string): UserProfile | null {
    const userRow = this.db
      .prepare(
        'SELECT id, username, password_hash, password_salt, nickname, local_packs_dir, local_mods_dir FROM users WHERE id = ?',
      )
      .get(userId) as unknown as DbUserRow | undefined;
    return userRow ? this.toUserProfile(userRow) : null;
  }

  updateProfile(
    userId: string,
    input: { nickname?: unknown; localPacksDir?: unknown; localModsDir?: unknown },
    isLoopback: boolean,
  ): AuthActionResult<UserProfile> {
    const current = this.getUserById(userId);
    if (!current) {
      return { ok: false, status: 401, code: 'UNAUTHORIZED', message: 'User session not found' };
    }

    let nextNickname = current.nickname;
    if (input.nickname !== undefined) {
      if (typeof input.nickname !== 'string') {
        return { ok: false, status: 400, code: 'INVALID_NICKNAME', message: 'Invalid nickname' };
      }
      const trimmed = input.nickname.trim();
      if (!trimmed || trimmed.length > MAX_NICKNAME_LEN || trimmed.includes('\0')) {
        return {
          ok: false,
          status: 400,
          code: 'INVALID_NICKNAME',
          message: `Nickname must be 1-${MAX_NICKNAME_LEN} characters`,
        };
      }
      nextNickname = trimmed;
    }

    let nextLocalDir = current.localPacksDir;
    if (input.localPacksDir !== undefined) {
      if (!isLoopback) {
        return {
          ok: false,
          status: 403,
          code: 'LOOPBACK_ONLY',
          message: 'Configuring localPacksDir is only permitted from loopback connections',
        };
      }
      if (input.localPacksDir === null) {
        nextLocalDir = null;
      } else if (typeof input.localPacksDir === 'string') {
        const prepared = resolveAndPrepareLocalDir(input.localPacksDir);
        if (!prepared.ok) {
          return prepared;
        }
        nextLocalDir = prepared.realDir;
      } else {
        return {
          ok: false,
          status: 400,
          code: 'INVALID_LOCAL_DIR',
          message: 'localPacksDir must be a string path or null',
        };
      }
    }

    let nextLocalModsDir = current.localModsDir;
    if (input.localModsDir !== undefined) {
      if (!isLoopback) {
        return {
          ok: false,
          status: 403,
          code: 'LOOPBACK_ONLY',
          message: 'Configuring localModsDir is only permitted from loopback connections',
        };
      }
      if (input.localModsDir === null) {
        nextLocalModsDir = null;
      } else if (typeof input.localModsDir === 'string') {
        const prepared = resolveAndPrepareLocalDir(input.localModsDir, 'localModsDir');
        if (!prepared.ok) {
          return prepared;
        }
        nextLocalModsDir = prepared.realDir;
      } else {
        return {
          ok: false,
          status: 400,
          code: 'INVALID_LOCAL_DIR',
          message: 'localModsDir must be a string path or null',
        };
      }
    }

    const updatedAt = new Date().toISOString();
    this.db
      .prepare(
        'UPDATE users SET nickname = ?, local_packs_dir = ?, local_mods_dir = ?, updated_at = ? WHERE id = ?',
      )
      .run(nextNickname, nextLocalDir, nextLocalModsDir, updatedAt, userId);

    const updated = this.getUserById(userId);
    if (!updated) {
      return { ok: false, status: 401, code: 'UNAUTHORIZED', message: 'User session not found' };
    }
    return { ok: true, data: updated };
  }

  getActivePackId(userId: string, gameId: string): string | null {
    const row = this.db
      .prepare('SELECT pack_id FROM user_active_packs WHERE user_id = ? AND game_id = ?')
      .get(userId, gameId) as { pack_id: string } | undefined;
    return row ? String(row.pack_id) : null;
  }

  setActivePackId(userId: string, gameId: string, packId: string | null): void {
    if (packId === null) {
      this.db
        .prepare('DELETE FROM user_active_packs WHERE user_id = ? AND game_id = ?')
        .run(userId, gameId);
      return;
    }
    const updatedAt = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO user_active_packs (user_id, game_id, pack_id, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id, game_id) DO UPDATE SET pack_id = excluded.pack_id, updated_at = excluded.updated_at`,
      )
      .run(userId, gameId, packId, updatedAt);
  }
}
