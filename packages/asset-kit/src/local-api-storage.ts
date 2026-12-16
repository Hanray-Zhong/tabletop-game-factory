import type { PackStorage, StoredPackSummary } from './storage.js';
import { decodeAndVerifyTgpPack, type TgpPackData } from './tgp.js';

export interface LocalApiPackStorageOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface LocalApiPackListResponse {
  packs: StoredPackSummary[];
  activePackId: string | null;
  localPacksDir: string | null;
}

export class LocalApiStorageError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(`${code} (${status}): ${message}`);
    this.name = 'LocalApiStorageError';
    this.status = status;
    this.code = code;
  }
}

function normalizeBaseUrl(baseUrl?: string): string {
  if (!baseUrl) return '';
  return baseUrl.replace(/\/+$/, '');
}

function resolveFetch(customFetch?: typeof fetch): typeof fetch {
  if (customFetch) return customFetch;
  if (typeof globalThis.fetch === 'function') {
    return globalThis.fetch.bind(globalThis);
  }
  throw new Error('fetch is not available in this runtime');
}

async function toLocalApiError(response: Response): Promise<LocalApiStorageError> {
  const rawText = await response.text().catch(() => '');
  let code = 'HTTP_ERROR';
  let message = rawText || response.statusText || `HTTP ${response.status}`;

  if (rawText) {
    try {
      const parsed = JSON.parse(rawText) as unknown;
      if (typeof parsed === 'object' && parsed !== null) {
        const record = parsed as Record<string, unknown>;
        if (typeof record.code === 'string' && record.code.length > 0) {
          code = record.code;
        }
        if (typeof record.message === 'string' && record.message.length > 0) {
          message = record.message;
        }
      }
    } catch {
      // Keep plain-text fallback message when response body is not JSON.
    }
  }

  return new LocalApiStorageError(response.status, code, message);
}

function copyToArrayBufferBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  return copy;
}

function parseOptionalSchemaHeader(headers: Headers): number | undefined {
  const raw = headers.get('X-Tgp-Schema-Version');
  if (!raw || !/^\d+$/.test(raw.trim())) return undefined;
  const parsed = Number.parseInt(raw.trim(), 10);
  return parsed > 0 ? parsed : undefined;
}

/**
 * S2 local-directory HTTP PackStorage adapter communicating with loopback server endpoints.
 */
export function createLocalApiPackStorage(options?: LocalApiPackStorageOptions): PackStorage {
  const base = normalizeBaseUrl(options?.baseUrl);
  const fetchFn = resolveFetch(options?.fetchImpl);

  async function fetchPackList(gameId: string): Promise<LocalApiPackListResponse> {
    const url = `${base}/api/local-packs/${encodeURIComponent(gameId)}`;
    const response = await fetchFn(url, {
      method: 'GET',
      credentials: 'same-origin',
    });
    if (!response.ok) {
      throw await toLocalApiError(response);
    }
    return (await response.json()) as LocalApiPackListResponse;
  }

  return {
    async importPack(bytes, expectedGameId, expectedSchemaVersion, importOptions) {
      // Client-side pre-validation rejects malformed or mismatched packs before sending bytes.
      await decodeAndVerifyTgpPack(bytes, expectedGameId, expectedSchemaVersion);

      const activate = importOptions?.activate ? 'true' : 'false';
      const query = `schemaVersion=${encodeURIComponent(String(expectedSchemaVersion))}&activate=${activate}`;
      const url = `${base}/api/local-packs/${encodeURIComponent(expectedGameId)}/import?${query}`;
      const response = await fetchFn(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: copyToArrayBufferBytes(bytes),
        credentials: 'same-origin',
      });
      if (!response.ok) {
        throw await toLocalApiError(response);
      }
      return (await response.json()) as StoredPackSummary;
    },

    async listPacks(gameId) {
      const data = await fetchPackList(gameId);
      return Array.isArray(data.packs) ? data.packs : [];
    },

    async getActivePackId(gameId) {
      const data = await fetchPackList(gameId);
      return data.activePackId ?? null;
    },

    async getActivePack(gameId): Promise<TgpPackData | null> {
      const url = `${base}/api/local-packs/${encodeURIComponent(gameId)}/active`;
      const response = await fetchFn(url, {
        method: 'GET',
        credentials: 'same-origin',
      });
      if (response.status === 204) {
        return null;
      }
      if (!response.ok) {
        throw await toLocalApiError(response);
      }

      const buf = await response.arrayBuffer();
      const expectedSchemaVersion = parseOptionalSchemaHeader(response.headers);
      return decodeAndVerifyTgpPack(new Uint8Array(buf), gameId, expectedSchemaVersion);
    },

    async setActivePack(gameId, packId) {
      const url = `${base}/api/local-packs/${encodeURIComponent(gameId)}/active`;
      const response = await fetchFn(url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ packId }),
        credentials: 'same-origin',
      });
      if (!response.ok) {
        throw await toLocalApiError(response);
      }
    },

    async deletePack(gameId, packId) {
      const url = `${base}/api/local-packs/${encodeURIComponent(gameId)}/${encodeURIComponent(packId)}`;
      const response = await fetchFn(url, {
        method: 'DELETE',
        credentials: 'same-origin',
      });
      if (!response.ok) {
        throw await toLocalApiError(response);
      }
    },
  };
}
