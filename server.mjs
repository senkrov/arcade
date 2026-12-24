import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createScoreApiHandler } from './server/scoreApi.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** @type {Record<string, string>} */
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.bin': 'application/octet-stream',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

/**
 * Stream a static file with proper MIME type and Content-Length.
 *
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {string} filePath
 * @param {number} size
 */
function serveFile(req, res, filePath, size) {
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
  res.statusCode = 200;
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Length', size);
  if (ext === '.html') {
    res.setHeader('Cache-Control', 'no-cache');
  }

  if ((req.method ?? 'GET').toUpperCase() === 'HEAD') {
    res.end();
    return;
  }

  const stream = createReadStream(filePath);
  stream.on('error', () => {
    if (!res.headersSent) {
      res.statusCode = 500;
      res.end('Internal server error');
    } else {
      res.destroy();
    }
  });
  stream.pipe(res);
}

/**
 * Create the zero-dependency production HTTP server for Arcade.
 *
 * @param {{ distDir?: string, dataDir?: string }} [options]
 */
export function createAppServer(options = {}) {
  const distDir = options.distDir
    ? path.resolve(options.distDir)
    : path.resolve(__dirname, 'dist');
  const scoreApi = createScoreApiHandler(
    options.dataDir ? { dataDir: options.dataDir } : undefined,
  );

  return http.createServer((req, res) => {
    void scoreApi(req, res, async () => {
      const method = (req.method ?? 'GET').toUpperCase();
      if (method !== 'GET' && method !== 'HEAD') {
        res.statusCode = 405;
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end('Method Not Allowed');
        return;
      }

      let pathname = '/';
      try {
        pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
      } catch {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end('Bad Request');
        return;
      }

      const candidate = path.resolve(distDir, `.${pathname}`);
      if (candidate !== distDir && !candidate.startsWith(`${distDir}${path.sep}`)) {
        res.statusCode = 403;
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end('Forbidden');
        return;
      }

      try {
        const stat = await fs.stat(candidate);
        if (stat.isFile()) {
          serveFile(req, res, candidate, stat.size);
          return;
        }
      } catch {
        // Not a direct static file; check SPA fallback below
      }

      // Missing explicit asset paths with file extensions return 404
      if (path.extname(pathname) !== '') {
        res.statusCode = 404;
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end('Not Found');
        return;
      }

      // SPA fallback (e.g. /, /play/space-cadet, /play/batman-1991) -> dist/index.html
      const indexHtmlPath = path.join(distDir, 'index.html');
      try {
        const indexStat = await fs.stat(indexHtmlPath);
        if (indexStat.isFile()) {
          serveFile(req, res, indexHtmlPath, indexStat.size);
          return;
        }
      } catch {
        // dist/index.html not built yet
      }

      res.statusCode = 404;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end('dist/index.html not found. Run `npm run build` before `npm start`.');
    });
  });
}

const isDirectEntry =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectEntry) {
  const port = Number(process.env.PORT) || 4173;
  const host = process.env.HOST || '127.0.0.1';
  const server = createAppServer();
  server.listen(port, host, () => {
    console.log(`Arcade server listening on http://${host}:${port}`);
  });
}
