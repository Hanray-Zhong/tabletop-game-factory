import { useEffect, useState } from 'react';
import type { PlaytestScenarioRef } from '@factory/asset-kit';

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  if (!normalized) return false;
  return LOOPBACK_HOSTNAMES.has(normalized);
}

export function isPlaytestScenarioAllowed(hostname: string, serverFlag: boolean): boolean {
  return isLoopbackHostname(hostname) || serverFlag === true;
}

export function resolveEffectiveHostname(providedHostname?: string): string {
  if (typeof providedHostname === 'string') return providedHostname;
  if (typeof window !== 'undefined' && window.location) {
    return window.location.hostname;
  }
  return '';
}

export interface GatedPlaytestScenarioOptions {
  mode: 'solo' | 'online';
  rawScenario: string | undefined;
  playtestScenarios: readonly PlaytestScenarioRef[] | undefined;
  hostname?: string;
  explicitServerFlag?: boolean;
  fetchImpl?: typeof fetch;
}

function resolveFetch(customFetch?: typeof fetch): typeof fetch | null {
  if (customFetch) return customFetch;
  if (typeof globalThis.fetch === 'function') {
    return globalThis.fetch.bind(globalThis);
  }
  return null;
}

/**
 * Resolves a whitelisted solo playtest scenarioId safely:
 * synchronous on loopback hosts or explicit override, otherwise verified against GET /health.
 */
export function useGatedPlaytestScenarioId({
  mode,
  rawScenario,
  playtestScenarios,
  hostname,
  explicitServerFlag,
  fetchImpl,
}: GatedPlaytestScenarioOptions): string | undefined {
  const trimmedScenario = rawScenario?.trim() || undefined;
  const whitelistedScenario =
    mode === 'solo' &&
    trimmedScenario &&
    playtestScenarios?.some((entry) => entry.scenarioId === trimmedScenario)
      ? trimmedScenario
      : undefined;

  const effectiveHostname = resolveEffectiveHostname(hostname);
  const loopback = isLoopbackHostname(effectiveHostname);
  const needsHealthProbe =
    Boolean(whitelistedScenario) && !loopback && typeof explicitServerFlag !== 'boolean';

  const [probedState, setProbedState] = useState<{
    hostname: string;
    allowed: boolean;
  } | null>(null);

  useEffect(() => {
    if (!needsHealthProbe) return undefined;
    const fetchFn = resolveFetch(fetchImpl);
    if (!fetchFn) {
      setProbedState({ hostname: effectiveHostname, allowed: false });
      return undefined;
    }

    let active = true;
    void fetchFn('/health', {
      method: 'GET',
      credentials: 'same-origin',
    })
      .then(async (res) => {
        if (!active) return;
        if (!res.ok) {
          setProbedState({ hostname: effectiveHostname, allowed: false });
          return;
        }
        const data = (await res.json().catch(() => null)) as {
          playtestScenariosEnabled?: unknown;
        } | null;
        if (!active) return;
        const allowed = Boolean(data && data.playtestScenariosEnabled === true);
        setProbedState({ hostname: effectiveHostname, allowed });
      })
      .catch(() => {
        if (active) {
          setProbedState({ hostname: effectiveHostname, allowed: false });
        }
      });

    return () => {
      active = false;
    };
  }, [needsHealthProbe, effectiveHostname, fetchImpl]);

  if (!whitelistedScenario) {
    return undefined;
  }

  const serverFlag =
    typeof explicitServerFlag === 'boolean'
      ? explicitServerFlag
      : probedState?.hostname === effectiveHostname
        ? probedState.allowed
        : false;

  return isPlaytestScenarioAllowed(effectiveHostname, serverFlag)
    ? whitelistedScenario
    : undefined;
}
