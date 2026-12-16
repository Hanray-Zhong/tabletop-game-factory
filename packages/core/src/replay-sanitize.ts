import type { GameAction, GameConfig } from './types.js';

export interface ActivePackMeta {
  packId: string;
  renderMode: 'full-card' | 'artwork-only';
}

export interface ReplayActionEntry<TAction extends GameAction = GameAction> {
  actorId: string;
  action: TAction;
  stateHashAfter?: string;
}

const PRIVATE_KEYS = new Set([
  'strings',
  'stringsjson',
  'privatestrings',
  'images',
  'imagedata',
  'imageuri',
  'imageurl',
  'datauri',
  'thumbnail',
  'icondata',
  'packdata',
]);

const DATA_URI_PATTERN = /\bdata:[a-z0-9.+-]+\/[a-z0-9.+-]+[;,]|data:image\b/i;

export function assertSafeScalar(value: unknown, fieldName: string, allowEmpty = false): string {
  if (typeof value !== 'string') {
    throw new TypeError(`Replay field "${fieldName}" must be a string`);
  }
  if (!allowEmpty && value.length === 0) {
    throw new Error(`Replay field "${fieldName}" cannot be empty`);
  }
  if (DATA_URI_PATTERN.test(value)) {
    throw new Error(`Replay field "${fieldName}" must not contain data: URIs`);
  }
  return value;
}

function sanitizeJsonValue(value: unknown, seen: WeakSet<object>): unknown {
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') return DATA_URI_PATTERN.test(value) ? undefined : value;
  if (typeof value !== 'object') return undefined;
  if (seen.has(value)) throw new TypeError('Circular reference detected in replay payload');

  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value
        .map((item) => sanitizeJsonValue(item, seen))
        .filter((item) => item !== undefined);
    }
    const result: Record<string, unknown> = {};
    for (const [key, rawVal] of Object.entries(value as Record<string, unknown>)) {
      if (PRIVATE_KEYS.has(key.toLowerCase())) continue;
      const nextVal = sanitizeJsonValue(rawVal, seen);
      if (nextVal !== undefined) result[key] = nextVal;
    }
    return result;
  } finally {
    seen.delete(value);
  }
}

export function sanitizeConfig(config: GameConfig): GameConfig {
  if (!config || !Array.isArray(config.playerIds)) {
    throw new TypeError('Replay config.playerIds must be an array');
  }
  const playerIds = config.playerIds.map((id, idx) =>
    assertSafeScalar(id, `config.playerIds[${idx}]`),
  );
  if (config.options === undefined) return { playerIds };

  const sanitizedOptions = sanitizeJsonValue(config.options, new WeakSet<object>());
  if (
    sanitizedOptions &&
    typeof sanitizedOptions === 'object' &&
    !Array.isArray(sanitizedOptions) &&
    Object.keys(sanitizedOptions as Record<string, unknown>).length > 0
  ) {
    return { playerIds, options: sanitizedOptions as Record<string, unknown> };
  }
  return { playerIds };
}

export function sanitizePackMeta(meta: ActivePackMeta | null | undefined): ActivePackMeta | null {
  if (meta === null || meta === undefined) return null;
  const packId = assertSafeScalar(meta.packId, 'activePackMeta.packId');
  if (meta.renderMode !== 'full-card' && meta.renderMode !== 'artwork-only') {
    throw new Error(`Invalid activePackMeta.renderMode: ${String(meta.renderMode)}`);
  }
  return { packId, renderMode: meta.renderMode };
}

export function sanitizeActionEntry<TAction extends GameAction>(
  entry: ReplayActionEntry<TAction>,
  index: number,
): ReplayActionEntry<TAction> {
  if (!entry || typeof entry !== 'object') {
    throw new TypeError(`Replay field "actionLog[${index}]" must be an object`);
  }
  const actorId = assertSafeScalar(entry.actorId, `actionLog[${index}].actorId`);
  if (!entry.action || typeof entry.action !== 'object' || Array.isArray(entry.action)) {
    throw new TypeError(`Replay field "actionLog[${index}].action" must be an object`);
  }
  const safeType = assertSafeScalar(entry.action.type, `actionLog[${index}].action.type`);
  const sanitizedAction = sanitizeJsonValue(entry.action, new WeakSet<object>()) as Record<string, unknown>;
  sanitizedAction.type = safeType;

  const cleaned: ReplayActionEntry<TAction> = {
    actorId,
    action: sanitizedAction as unknown as TAction,
  };
  if (entry.stateHashAfter !== undefined) {
    cleaned.stateHashAfter = assertSafeScalar(
      entry.stateHashAfter,
      `actionLog[${index}].stateHashAfter`,
    );
  }
  return cleaned;
}
