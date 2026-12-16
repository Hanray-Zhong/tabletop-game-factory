import fs from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

function sendText(res: ServerResponse, statusCode: number, body: string): void {
  res.writeHead(statusCode, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(body);
}

function isInsideRoot(rootDir: string, targetPath: string): boolean {
  const rel = path.relative(rootDir, targetPath);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

type SafeFileLookup =
  | { status: 'found'; path: string; size: number }
  | { status: 'missing' }
  | { status: 'forbidden' };

async function resolveSafeFile(
  realRoot: string,
  candidatePath: string,
): Promise<SafeFileLookup> {
  try {
    const stat = await fs.stat(candidatePath);
    if (!stat.isFile()) return { status: 'missing' };
    const realTarget = await fs.realpath(candidatePath);
    if (!isInsideRoot(realRoot, realTarget)) return { status: 'forbidden' };
    return { status: 'found', path: realTarget, size: stat.size };
  } catch {
    return { status: 'missing' };
  }
}

async function sendFile(
  res: ServerResponse,
  filePath: string,
  size: number,
  method: string,
): Promise<void> {
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
  const headers: Record<string, string | number> = {
    'Content-Type': contentType,
    'Content-Length': size,
  };
  if (ext === '.html') {
    headers['Cache-Control'] = 'no-cache';
  }
  if (method === 'HEAD') {
    res.writeHead(200, headers);
    res.end();
    return;
  }
  const contents = await fs.readFile(filePath);
  res.writeHead(200, headers);
  res.end(contents);
}

/**
 * Serves static assets from staticDir with path-traversal protection and SPA index.html fallback.
 */
export async function serveStaticOrSpa(
  staticDir: string,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const method = req.method ?? 'GET';
  if (method !== 'GET' && method !== 'HEAD') {
    sendText(res, 405, 'Method Not Allowed');
    return;
  }

  const rawUrl = req.url ?? '/';
  const queryIdx = rawUrl.indexOf('?');
  const rawPath = queryIdx >= 0 ? rawUrl.slice(0, queryIdx) : rawUrl;

  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(rawPath);
  } catch {
    sendText(res, 400, 'Bad Request');
    return;
  }

  if (decodedPath.includes('\0') || decodedPath.includes('\\')) {
    sendText(res, 403, 'Forbidden');
    return;
  }
  if (decodedPath.split('/').some((segment) => segment === '..')) {
    sendText(res, 403, 'Forbidden');
    return;
  }

  let realRoot: string;
  try {
    realRoot = await fs.realpath(path.resolve(staticDir));
  } catch {
    sendText(res, 404, 'Not Found');
    return;
  }

  const relativePath = decodedPath === '/' ? 'index.html' : decodedPath.replace(/^\/+/, '');
  const candidate = path.resolve(realRoot, relativePath);
  if (!isInsideRoot(realRoot, candidate)) {
    sendText(res, 403, 'Forbidden');
    return;
  }

  const directFile = await resolveSafeFile(realRoot, candidate);
  if (directFile.status === 'forbidden') {
    sendText(res, 403, 'Forbidden');
    return;
  }
  if (directFile.status === 'found') {
    await sendFile(res, directFile.path, directFile.size, method);
    return;
  }

  // Missing files with an explicit extension should return 404 rather than HTML fallback.
  const hasFileExtension = path.posix.extname(path.posix.basename(decodedPath)) !== '';
  if (hasFileExtension && decodedPath !== '/') {
    sendText(res, 404, 'Not Found');
    return;
  }

  const spaIndex = await resolveSafeFile(realRoot, path.join(realRoot, 'index.html'));
  if (spaIndex.status !== 'found') {
    sendText(res, spaIndex.status === 'forbidden' ? 403 : 404, spaIndex.status === 'forbidden' ? 'Forbidden' : 'Not Found');
    return;
  }
  await sendFile(res, spaIndex.path, spaIndex.size, method);
}
