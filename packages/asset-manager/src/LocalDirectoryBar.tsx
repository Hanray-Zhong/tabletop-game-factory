import React, { useEffect, useRef, useState } from 'react';
import { isOpfsStorageSupported, type PackStorageKind } from '@factory/asset-kit';
import { AM_TEXT_INPUT_STYLE, amPrimaryButtonStyle } from './control-styles.js';
import { assetManagerI18n, formatAssetManagerError } from './locales/zh-CN.js';

export interface LocalDirectoryBarProps {
  storageKind?: PackStorageKind;
  localPacksDir?: string | null;
  isAuthenticated?: boolean;
  onSaveLocalPacksDir?: (dirPath: string) => Promise<void>;
  onRequestLogin?: () => void;
  onReportError?: (message: string | null) => void;
}

const barStyle: React.CSSProperties = {
  border: '1px solid #334155',
  borderRadius: '10px',
  padding: '10px 12px',
  backgroundColor: '#0f172a',
  display: 'flex',
  flexWrap: 'wrap',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: '10px',
};

export const LocalDirectoryBar: React.FC<LocalDirectoryBarProps> = ({
  storageKind,
  localPacksDir,
  isAuthenticated,
  onSaveLocalPacksDir,
  onRequestLogin,
  onReportError,
}) => {
  const [draftDir, setDraftDir] = useState<string>(localPacksDir ?? '');
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const mountedRef = useRef<boolean>(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setDraftDir(isAuthenticated === false ? '' : (localPacksDir ?? ''));
  }, [localPacksDir, isAuthenticated]);

  if (storageKind === 'opfs') {
    const supported = isOpfsStorageSupported();
    return (
      <section
        data-testid="am-opfs-storage-bar"
        style={{
          ...barStyle,
          border: supported ? '1px solid #0284c7' : '1px solid #f59e0b',
          backgroundColor: supported ? '#082f49' : '#451a03',
        }}
        aria-label={assetManagerI18n.t('opfsStorageTitle')}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
          <span
            style={{
              fontSize: '12px',
              fontWeight: 700,
              color: supported ? '#7dd3fc' : '#fcd34d',
            }}
          >
            {assetManagerI18n.t('opfsStorageTitle')}
          </span>
          <span
            data-testid="am-opfs-storage-status"
            style={{ fontSize: '12px', color: supported ? '#e0f2fe' : '#fef3c7' }}
          >
            {supported
              ? assetManagerI18n.t('opfsStorageActiveStatus')
              : assetManagerI18n.t('opfsStorageUnsupportedStatus')}
          </span>
        </div>
      </section>
    );
  }

  const unauthenticated = isAuthenticated === false;
  const statusText = unauthenticated
    ? assetManagerI18n.t('localDirUnauthStatus')
    : localPacksDir
      ? assetManagerI18n.t('localDirConfiguredStatus', { dirPath: localPacksDir })
      : assetManagerI18n.t('localDirUnsetStatus');

  const handleSubmit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    if (!onSaveLocalPacksDir || isSaving) return;
    const trimmed = draftDir.trim();
    if (!trimmed) {
      onReportError?.(assetManagerI18n.t('localDirEmptyError'));
      return;
    }
    setIsSaving(true);
    try {
      await onSaveLocalPacksDir(trimmed);
      if (mountedRef.current) {
        setDraftDir(trimmed);
        onReportError?.(null);
      }
    } catch (err) {
      if (mountedRef.current) {
        onReportError?.(formatAssetManagerError(err, assetManagerI18n.t('localDirSaveError')));
      }
    } finally {
      if (mountedRef.current) {
        setIsSaving(false);
      }
    }
  };

  return (
    <section style={barStyle} aria-label={assetManagerI18n.t('localDirTitle')}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
        <span style={{ fontSize: '12px', fontWeight: 700, color: '#93c5fd' }}>
          {assetManagerI18n.t('localDirTitle')}
        </span>
        <span data-testid="am-local-dir-status" style={{ fontSize: '12px', color: '#e2e8f0' }}>
          {statusText}
        </span>
      </div>

      {unauthenticated ? (
        <button
          type="button"
          data-testid="am-request-login-btn"
          onClick={() => onRequestLogin?.()}
          style={amPrimaryButtonStyle()}
        >
          {assetManagerI18n.t('localDirLoginBtn')}
        </button>
      ) : onSaveLocalPacksDir ? (
        <form
          onSubmit={(event) => void handleSubmit(event)}
          style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}
        >
          <input
            type="text"
            data-testid="am-local-dir-input"
            aria-label={assetManagerI18n.t('localDirInputLabel')}
            placeholder={assetManagerI18n.t('localDirInputPlaceholder')}
            value={draftDir}
            onChange={(event) => setDraftDir(event.currentTarget.value)}
            style={{ ...AM_TEXT_INPUT_STYLE, minWidth: '260px' }}
          />
          <button
            type="submit"
            data-testid="am-local-dir-save"
            disabled={isSaving}
            style={amPrimaryButtonStyle(isSaving)}
          >
            {isSaving ? assetManagerI18n.t('localDirSavingBtn') : assetManagerI18n.t('localDirSaveBtn')}
          </button>
        </form>
      ) : null}
    </section>
  );
};
