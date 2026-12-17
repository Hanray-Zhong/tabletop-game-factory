import React, { createContext, useContext, useEffect, useMemo, useRef } from 'react';
import type { ClientDiagnosticsHandle } from '@factory/asset-kit';
import {
  createClientDiagnosticsCollector,
  type ClientDiagnosticsCollector,
} from './client-diagnostics.js';

export interface DiagnosticsContextValue {
  diagnostics: ClientDiagnosticsHandle | null;
  collector: ClientDiagnosticsCollector | null;
  fetchImpl?: typeof fetch;
  hostname?: string;
  playtestScenariosEnabled?: boolean;
}

const DEFAULT_DIAGNOSTICS_CONTEXT: DiagnosticsContextValue = {
  diagnostics: null,
  collector: null,
};

const DiagnosticsContext = createContext<DiagnosticsContextValue>(DEFAULT_DIAGNOSTICS_CONTEXT);

export interface DiagnosticsProviderProps {
  children: React.ReactNode;
  collector?: ClientDiagnosticsCollector;
  fetchImpl?: typeof fetch;
  hostname?: string;
  playtestScenariosEnabled?: boolean;
}

export const DiagnosticsProvider: React.FC<DiagnosticsProviderProps> = ({
  children,
  collector: providedCollector,
  fetchImpl,
  hostname,
  playtestScenariosEnabled,
}) => {
  const fetchImplRef = useRef(fetchImpl);
  fetchImplRef.current = fetchImpl;

  const activeCollector = useMemo(() => {
    if (providedCollector) return providedCollector;
    const dynamicFetch: typeof fetch = (input, init) => {
      const resolved =
        fetchImplRef.current ??
        (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : undefined);
      if (!resolved) {
        return Promise.reject(new Error('Fetch API is unavailable'));
      }
      return resolved(input, init);
    };
    return createClientDiagnosticsCollector({ fetchImpl: dynamicFetch });
  }, [providedCollector]);

  useEffect(() => {
    activeCollector.install();
    return () => {
      activeCollector.dispose();
    };
  }, [activeCollector]);

  const value = useMemo<DiagnosticsContextValue>(
    () => ({
      diagnostics: activeCollector,
      collector: activeCollector,
      fetchImpl,
      hostname,
      playtestScenariosEnabled,
    }),
    [activeCollector, fetchImpl, hostname, playtestScenariosEnabled],
  );

  return <DiagnosticsContext.Provider value={value}>{children}</DiagnosticsContext.Provider>;
};

export function useDiagnostics(): DiagnosticsContextValue {
  return useContext(DiagnosticsContext);
}
