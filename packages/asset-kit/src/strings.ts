const HTML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

const HTML_ESCAPE_RE = /[&<>"']/g;
const TEMPLATE_KEY_RE = /\{\{([^{}]+)\}\}/g;

/**
 * Escapes HTML meta-characters so external strings render strictly as safe plain text.
 */
export function escapePlainText(input: string): string {
  return input.replace(HTML_ESCAPE_RE, (ch) => HTML_ESCAPE_MAP[ch] ?? ch);
}

export interface StringResolver {
  resolve(key: string): string;
  format(template: string): string;
  formatRaw(template: string): string;
  hasOverride(key: string): boolean;
  hasKey(key: string): boolean;
  getRaw(key: string): string | undefined;
}

function toSafeStringMap(record: Record<string, string> | undefined): Map<string, string> {
  const map = new Map<string, string>();
  if (!record) return map;
  for (const [key, value] of Object.entries(record)) {
    if (typeof value === 'string') {
      map.set(key, value);
    }
  }
  return map;
}

/**
 * Resolves {{KEY}} tokens from pack overrides -> neutral defaults -> [KEY] fallback,
 * escaping all output for plain-text safety without recursive template expansion.
 */
export function createStringResolver(
  defaults: Record<string, string>,
  overrides?: Record<string, string>,
): StringResolver {
  const defaultMap = toSafeStringMap(defaults);
  const overrideMap = toSafeStringMap(overrides);

  const getRaw = (key: string): string | undefined => {
    if (overrideMap.has(key)) return overrideMap.get(key);
    return defaultMap.get(key);
  };

  const resolve = (key: string): string => {
    const raw = getRaw(key);
    if (raw === undefined) {
      return `[${escapePlainText(key)}]`;
    }
    return escapePlainText(raw);
  };

  const format = (template: string): string =>
    template.replace(TEMPLATE_KEY_RE, (_match, rawKey: string) => resolve(rawKey));

  const formatRaw = (template: string): string =>
    template.replace(
      TEMPLATE_KEY_RE,
      (_match, rawKey: string) => getRaw(rawKey) ?? `[${rawKey}]`,
    );

  const hasOverride = (key: string): boolean => overrideMap.has(key);
  const hasKey = (key: string): boolean => overrideMap.has(key) || defaultMap.has(key);

  return {
    resolve,
    format,
    formatRaw,
    hasOverride,
    hasKey,
    getRaw,
  };
}
