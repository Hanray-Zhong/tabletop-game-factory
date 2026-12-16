import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createDefaultGameRegistry } from './registry.js';
import { createFactoryServer, type FactoryServer } from './ws-server.js';

function resolveDefaultStaticDir(): string | undefined {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidate = path.resolve(currentDir, '../../portal/dist');
  return fs.existsSync(candidate) ? candidate : undefined;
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
export async function startCliServer(): Promise<FactoryServer> {
  const port = parsePort(process.env.PORT);
  const host = process.env.HOST || '127.0.0.1';
  const staticDir = process.env.STATIC_DIR
    ? path.resolve(process.env.STATIC_DIR)
    : resolveDefaultStaticDir();

  const server = await createFactoryServer({
    registry: createDefaultGameRegistry(),
    staticDir,
    port,
    host,
  });

  const shutdown = async () => {
    await server.close();
  };

  process.once('SIGINT', () => {
    void shutdown();
  });
  process.once('SIGTERM', () => {
    void shutdown();
  });

  return server;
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
