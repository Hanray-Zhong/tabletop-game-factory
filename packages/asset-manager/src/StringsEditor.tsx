import React from 'react';
import { assetManagerI18n } from './locales/zh-CN.js';

export interface StringsEditorProps {
  defaultStrings: Record<string, string>;
  overrides: Record<string, string>;
  onChangeOverride: (key: string, value: string) => void;
  onResetAll: () => void;
}

export const StringsEditor: React.FC<StringsEditorProps> = ({
  defaultStrings,
  overrides,
  onChangeOverride,
  onResetAll,
}) => {
  const seen = new Set<string>();
  const keys: string[] = [];

  for (const key of Object.keys(defaultStrings)) {
    seen.add(key);
    keys.push(key);
  }
  for (const key of Object.keys(overrides)) {
    if (!seen.has(key)) {
      seen.add(key);
      keys.push(key);
    }
  }

  const overrideCount = Object.keys(overrides).length;

  return (
    <section
      style={{
        border: '1px solid #334155',
        borderRadius: '10px',
        padding: '12px',
        backgroundColor: '#0f172a',
        color: '#f8fafc',
        display: 'flex',
        flexDirection: 'column',
        gap: '10px',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
        <h3 style={{ margin: 0, fontSize: '15px' }}>
          {assetManagerI18n.t('stringsHeading', { count: overrideCount })}
        </h3>
        {overrideCount > 0 ? (
          <button
            type="button"
            onClick={onResetAll}
            style={{ fontSize: '12px', padding: '4px 8px' }}
          >
            {assetManagerI18n.t('stringsResetAllBtn')}
          </button>
        ) : null}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '280px', overflowY: 'auto' }}>
        {keys.map((key) => {
          const defaultText = Object.hasOwn(defaultStrings, key) ? defaultStrings[key] ?? '' : '';
          const overrideValue = Object.hasOwn(overrides, key) ? overrides[key] ?? '' : '';
          const isOverridden = Object.hasOwn(overrides, key);

          return (
            <div
              key={key}
              style={{
                display: 'grid',
                gridTemplateColumns: 'minmax(120px, 1fr) minmax(180px, 2fr) auto',
                gap: '8px',
                alignItems: 'center',
                padding: '6px 8px',
                borderRadius: '6px',
                backgroundColor: '#111827',
                border: '1px solid #1e293b',
              }}
            >
              <div style={{ fontSize: '12px' }}>
                <div style={{ fontWeight: 700, color: '#93c5fd' }}>{key}</div>
                <div style={{ color: '#94a3b8', fontSize: '11px' }}>
                  {assetManagerI18n.t('stringsDefaultPrefix', {
                    text: defaultText || assetManagerI18n.t('stringsCustomKeyFallback'),
                  })}
                </div>
              </div>

              <input
                type="text"
                data-testid={`am-string-input-${key}`}
                aria-label={assetManagerI18n.t('stringsInputAriaLabel', { key })}
                value={overrideValue}
                placeholder={defaultText}
                onChange={(event) => onChangeOverride(key, event.currentTarget.value)}
                style={{
                  padding: '6px 8px',
                  borderRadius: '6px',
                  border: '1px solid #475569',
                  backgroundColor: '#020617',
                  color: '#f8fafc',
                  fontSize: '12px',
                }}
              />

              {isOverridden ? (
                <button
                  type="button"
                  onClick={() => onChangeOverride(key, '')}
                  style={{ fontSize: '11px', padding: '4px 6px' }}
                >
                  {assetManagerI18n.t('stringsClearBtn')}
                </button>
              ) : (
                <span style={{ fontSize: '11px', color: '#64748b' }}>
                  {assetManagerI18n.t('stringsDefaultTag')}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
};
