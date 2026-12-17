import type React from 'react';

const BUTTON_BASE: React.CSSProperties = {
  borderRadius: '6px',
  padding: '6px 12px',
  fontSize: '12px',
  fontWeight: 600,
  lineHeight: 1.4,
  boxSizing: 'border-box',
};

export const AM_PRIMARY_BUTTON_STYLE: React.CSSProperties = {
  ...BUTTON_BASE,
  backgroundColor: '#0284c7',
  color: '#ffffff',
  border: '1px solid #38bdf8',
  cursor: 'pointer',
};

export const AM_SECONDARY_BUTTON_STYLE: React.CSSProperties = {
  ...BUTTON_BASE,
  backgroundColor: '#1e293b',
  color: '#e2e8f0',
  border: '1px solid #475569',
  cursor: 'pointer',
};

export const AM_DANGER_BUTTON_STYLE: React.CSSProperties = {
  ...BUTTON_BASE,
  backgroundColor: '#7f1d1d',
  color: '#fecaca',
  border: '1px solid #dc2626',
  cursor: 'pointer',
};

export const AM_TEXT_INPUT_STYLE: React.CSSProperties = {
  backgroundColor: '#020617',
  color: '#f1f5f9',
  border: '1px solid #475569',
  borderRadius: '6px',
  padding: '6px 10px',
  fontSize: '12px',
  lineHeight: 1.4,
  boxSizing: 'border-box',
  colorScheme: 'dark',
};

export const AM_FILE_INPUT_STYLE: React.CSSProperties = {
  backgroundColor: '#020617',
  color: '#cbd5e1',
  border: '1px solid #475569',
  borderRadius: '6px',
  padding: '5px 8px',
  fontSize: '12px',
  lineHeight: 1.4,
  cursor: 'pointer',
  boxSizing: 'border-box',
  maxWidth: '100%',
  colorScheme: 'dark',
};

export function amPrimaryButtonStyle(disabled = false): React.CSSProperties {
  if (!disabled) return AM_PRIMARY_BUTTON_STYLE;
  return {
    ...AM_PRIMARY_BUTTON_STYLE,
    opacity: 0.5,
    cursor: 'not-allowed',
  };
}

export function amSecondaryButtonStyle(compact = false): React.CSSProperties {
  if (!compact) return AM_SECONDARY_BUTTON_STYLE;
  return {
    ...AM_SECONDARY_BUTTON_STYLE,
    padding: '4px 10px',
  };
}

export function amActivePillButtonStyle(): React.CSSProperties {
  return {
    ...BUTTON_BASE,
    padding: '4px 10px',
    backgroundColor: '#0c4a6e',
    color: '#e0f2fe',
    border: '1px solid #38bdf8',
    cursor: 'pointer',
  };
}

export function amDangerButtonStyle(disabled = false): React.CSSProperties {
  if (!disabled) return AM_DANGER_BUTTON_STYLE;
  return {
    ...AM_DANGER_BUTTON_STYLE,
    backgroundColor: '#450a0a',
    opacity: 0.45,
    cursor: 'not-allowed',
  };
}

export function amSelectStyle(disabled = false): React.CSSProperties {
  return {
    ...AM_TEXT_INPUT_STYLE,
    cursor: disabled ? 'not-allowed' : 'pointer',
    opacity: disabled ? 0.5 : 1,
  };
}

export function amRangeInputStyle(disabled = false): React.CSSProperties {
  return {
    width: '100%',
    accentColor: '#38bdf8',
    cursor: disabled ? 'not-allowed' : 'pointer',
    opacity: disabled ? 0.45 : 1,
  };
}
