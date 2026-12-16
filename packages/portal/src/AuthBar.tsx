import React, { useEffect, useState } from 'react';
import { useAuth } from './AuthContext.js';
import { portalI18n } from './locales/zh-CN.js';

export const AuthModal: React.FC = () => {
  const { authModalOpen, closeAuthModal, login, register } = useAuth();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [nickname, setNickname] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!authModalOpen) {
      setPassword('');
      setErrorMsg(null);
      setSubmitting(false);
    }
  }, [authModalOpen]);

  if (!authModalOpen) {
    return null;
  }

  const runAuthAction = async (kind: 'login' | 'register'): Promise<void> => {
    if (submitting) return;
    if (!username.trim() || !password) {
      setErrorMsg(portalI18n.t('authErrMissingCredentials'));
      return;
    }
    setSubmitting(true);
    setErrorMsg(null);
    try {
      if (kind === 'login') {
        await login({ username, password });
      } else {
        await register({ username, password, nickname });
      }
      setPassword('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : portalI18n.t('authErrNetwork'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      data-testid="auth-modal"
      role="dialog"
      aria-modal="true"
      aria-label={portalI18n.t('authModalTitle')}
      className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"
    >
      <div className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-white">{portalI18n.t('authModalTitle')}</h2>
            <p className="mt-1 text-xs leading-relaxed text-slate-400">
              {portalI18n.t('authModalSubtitle')}
            </p>
          </div>
          <button
            type="button"
            data-testid="auth-modal-close"
            onClick={closeAuthModal}
            className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-700 hover:text-white"
          >
            {portalI18n.t('authCloseBtn')}
          </button>
        </div>

        <form
          className="mt-4 flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void runAuthAction('login');
          }}
        >
          <label className="flex flex-col gap-1 text-xs text-slate-300">
            <span>{portalI18n.t('authUsernameLabel')}</span>
            <input
              type="text"
              data-testid="auth-username-input"
              autoComplete="username"
              value={username}
              onChange={(event) => setUsername(event.currentTarget.value)}
              placeholder={portalI18n.t('authUsernamePlaceholder')}
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white outline-none focus:border-sky-500"
            />
          </label>

          <label className="flex flex-col gap-1 text-xs text-slate-300">
            <span>{portalI18n.t('authPasswordLabel')}</span>
            <input
              type="password"
              data-testid="auth-password-input"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.currentTarget.value)}
              placeholder={portalI18n.t('authPasswordPlaceholder')}
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white outline-none focus:border-sky-500"
            />
          </label>

          <label className="flex flex-col gap-1 text-xs text-slate-300">
            <span>{portalI18n.t('authNicknameLabel')}</span>
            <input
              type="text"
              data-testid="auth-nickname-input"
              value={nickname}
              onChange={(event) => setNickname(event.currentTarget.value)}
              placeholder={portalI18n.t('authNicknamePlaceholder')}
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white outline-none focus:border-sky-500"
            />
          </label>

          {errorMsg ? (
            <div
              role="alert"
              data-testid="auth-error-banner"
              className="rounded-lg border border-rose-500/60 bg-rose-950/80 px-3 py-2 text-xs text-rose-200"
            >
              {errorMsg}
            </div>
          ) : null}

          <div className="mt-1 flex flex-wrap items-center gap-2">
            <button
              type="submit"
              data-testid="auth-login-submit"
              disabled={submitting}
              className="flex-1 rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-sky-500 disabled:opacity-60"
            >
              {submitting ? portalI18n.t('authSubmittingBtn') : portalI18n.t('authLoginBtn')}
            </button>
            <button
              type="button"
              data-testid="auth-register-submit"
              disabled={submitting}
              onClick={() => void runAuthAction('register')}
              className="flex-1 rounded-lg border border-emerald-500/50 bg-emerald-950/70 px-4 py-2 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-900/70 disabled:opacity-60"
            >
              {submitting ? portalI18n.t('authSubmittingBtn') : portalI18n.t('authRegisterBtn')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export const AuthBar: React.FC = () => {
  const { user, openAuthModal, logout } = useAuth();

  if (!user) {
    return (
      <button
        type="button"
        data-testid="auth-open-btn"
        onClick={openAuthModal}
        className="rounded-lg border border-sky-500/50 bg-sky-950/70 px-3 py-1.5 text-xs font-semibold text-sky-200 transition hover:bg-sky-900"
      >
        {portalI18n.t('authOpenBtn')}
      </button>
    );
  }

  const displayName = user.nickname || user.username;
  return (
    <div className="flex items-center gap-2">
      <span
        data-testid="auth-user-badge"
        className="rounded-full border border-emerald-500/40 bg-emerald-950/60 px-3 py-1 text-xs font-semibold text-emerald-200"
      >
        {portalI18n.t('authUserBadgePrefix')}
        {displayName}
      </span>
      <button
        type="button"
        data-testid="auth-logout-btn"
        onClick={() => void logout()}
        className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs font-semibold text-slate-300 transition hover:bg-slate-700 hover:text-white"
      >
        {portalI18n.t('authLogoutBtn')}
      </button>
    </div>
  );
};
