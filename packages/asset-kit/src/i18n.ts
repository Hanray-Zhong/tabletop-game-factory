export const DEFAULT_LOCALE = 'zh-CN' as const;

export type LocaleCode = typeof DEFAULT_LOCALE;

export interface I18nInstance<TDict extends Record<string, string>> {
  readonly locale: LocaleCode;
  t<K extends keyof TDict>(key: K, params?: Record<string, string | number>): string;
}

const PARAM_TOKEN_RE = /\{([A-Za-z0-9_.-]+)\}/g;

/**
 * Creates a lightweight strongly-typed zh-CN translator with single-pass {param} interpolation.
 */
export function createI18n<TDict extends Record<string, string>>(
  locale: LocaleCode,
  dictionary: TDict,
): I18nInstance<TDict> {
  return {
    locale,
    t<K extends keyof TDict>(key: K, params?: Record<string, string | number>): string {
      const rawKey = String(key);
      const template = Object.hasOwn(dictionary, rawKey)
        ? (dictionary[rawKey as K] as string)
        : rawKey;
      if (!params) return template;
      return template.replace(PARAM_TOKEN_RE, (fullMatch, paramKey: string) => {
        if (!Object.hasOwn(params, paramKey)) return fullMatch;
        const value = params[paramKey];
        return value === undefined ? fullMatch : String(value);
      });
    },
  };
}
