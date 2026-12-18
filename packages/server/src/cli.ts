import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveDefaultDbPath } from './auth/db.js';
import {
  resolvePlaytestScenariosEnabled,
  resolveServerLoggerOptions,
} from './logging/server-log-helpers.js';
import { createDefaultGameRegistry } from './registry.js';
import { createFactoryServer, type FactoryServer } from './ws-server.js';

export interface CliStartOptions {
  env?: NodeJS.ProcessEnv;
  registerSignalHandlers?: boolean;
}

function resolveDefaultStaticDir(): string | undefined {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidate = path.resolve(currentDir, '../../portal/dist');
  return fs.existsSync(candidate) ? candidate : undefined;
}

function resolveStaticDir(rawStaticDir: string | undefined): string | undefined {
  if (rawStaticDir !== undefined) {
    return rawStaticDir.trim() === '' ? undefined : path.resolve(rawStaticDir);
  }
  return resolveDefaultStaticDir();
}

function parsePort(rawPort: string | undefined): number {
  if (rawPort === undefined || rawPort === '') return 3001;
  const parsed = Number(rawPort);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    throw new RangeError(`Invalid PORT "${rawPort}"`);
  }
  return parsed;
}

/**
 * Starts the @factory/server CLI process and hooks SIGINT/SIGTERM graceful shutdown.
 */
export async function startCliServer(options: CliStartOptions = {}): Promise<FactoryServer> {
  const env = options.env ?? process.env;
  const port = parsePort(env.PORT);
  const host = env.HOST || '127.0.0.1';
  const staticDir = resolveStaticDir(env.STATIC_DIR);
  const dbPath = resolveDefaultDbPath(env.DATA_DIR, env.DB_PATH);
  const modsDir = env.MODS_DIR?.trim() || undefined;
  const loggerOptions = resolveServerLoggerOptions({ dbPath, env });
  const playtestScenariosEnabled = resolvePlaytestScenariosEnabled(undefined, env);

  const server = await createFactoryServer({
    registry: createDefaultGameRegistry(),
    staticDir,
    dbPath,
    modsDir,
    port,
    host,
    logsDir: loggerOptions.logsDir,
    disableFileLogs: loggerOptions.disableFileLogs,
    logRetentionDays: loggerOptions.retentionDays,
    playtestScenariosEnabled,
  });

  const originalClose = server.close;
  let cleanupSignals = () => {};

  const wrappedClose = async (): Promise<void> => {
    cleanupSignals();
    await originalClose();
  };

  if (options.registerSignalHandlers !== false) {
    const onSignal = () => {
      void wrappedClose();
    };
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
    cleanupSignals = () => {
      process.removeListener('SIGINT', onSignal);
      process.removeListener('SIGTERM', onSignal);
    };
  }

  return {
    ...server,
    close: wrappedClose,
  };
}

const isEntrypoint =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  void startCliServer()
    .then((server) => {
      process.stdout.write(
        `@factory/server listening on http://${server.host}:${server.port} (ws path /ws)\n`,
      );
    })
    .catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`Failed to start @factory/server: ${msg}\n`);
      process.exitCode = 1;
    });
}
