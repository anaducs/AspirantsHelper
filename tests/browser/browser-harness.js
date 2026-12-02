import { readFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { CookieJar } from 'tough-cookie';
import { loadConfig } from '../../backend/src/config/env.js';
import { buildApp } from '../../backend/src/app.js';
import { createMemoryIdentityRepo } from '../../backend/src/storage/repositories/memory-identity-repo.js';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
export const FRONTEND_DIR = resolve(__dirname, '../../frontend');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8'
};

export async function startBrowserTestServer(extraAppOpts = {}) {
  const identityRepo = createMemoryIdentityRepo();
  const config = loadConfig({ NODE_ENV: 'testing' });
  const stubDb = { configured: true, async healthCheck() { return { ok: true, status: 'up' }; }, async close() {} };
  const stubRedis = { configured: true, async healthCheck() { return { ok: true, status: 'up' }; }, async close() {} };

  const app = await buildApp({ config, db: stubDb, redis: stubRedis, identityRepo, ...extraAppOpts });

  // Serve frontend static files on the same origin for browser tests.
  app.get('/', async (_req, reply) => {
    reply.type('text/html; charset=utf-8');
    return readFileSync(join(FRONTEND_DIR, 'index.html'), 'utf8');
  });

  app.get('/manifest.webmanifest', async (_req, reply) => {
    reply.type(MIME_TYPES['.webmanifest']);
    return readFileSync(join(FRONTEND_DIR, 'manifest.webmanifest'), 'utf8');
  });

  app.get('/tools/*', async (req, reply) => {
    const rel = req.params['*'];
    if (!rel || rel.includes('..')) {
      reply.code(400);
      return { error: 'BAD_PATH' };
    }
    const target = resolve(FRONTEND_DIR, 'tools', rel);
    if (!target.startsWith(resolve(FRONTEND_DIR, 'tools'))) {
      reply.code(403);
      return { error: 'FORBIDDEN' };
    }
    try {
      const content = readFileSync(target, 'utf8');
      reply.type(MIME_TYPES[extname(target)] || 'application/octet-stream');
      return content;
    } catch {
      reply.code(404);
      return 'Not found';
    }
  });

  app.get('/assets/*', async (req, reply) => {
    const rel = req.params['*'];
    if (!rel || rel.includes('..')) {
      reply.code(400);
      return { error: 'BAD_PATH' };
    }
    const target = resolve(FRONTEND_DIR, 'assets', rel);
    if (!target.startsWith(resolve(FRONTEND_DIR, 'assets'))) {
      reply.code(403);
      return { error: 'FORBIDDEN' };
    }
    try {
      const content = readFileSync(target, 'utf8');
      reply.type(MIME_TYPES[extname(target)] || 'application/octet-stream');
      return content;
    } catch {
      reply.code(404);
      return 'Not found';
    }
  });

  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  return {
    baseUrl: address,
    app,
    identityRepo,
    async close() {
      app.server.closeAllConnections?.();
      await app.close();
    }
  };
}

export async function openFrontendPage(baseUrl, jar = new CookieJar(), confirmHandler = () => true, pagePath = '/') {
  const html = await (await fetch(`${baseUrl}${pagePath}`)).text();
  const isImageStudio = pagePath.includes('image-studio');
  const isPdfStudio = pagePath.includes('pdf-studio');
  const scriptPaths = isImageStudio
    ? ['/tools/image-studio.js']
    : isPdfStudio
      ? ['/tools/pdf-studio.js']
      : ['/assets/js/app.js'];

  const dom = new JSDOM(html, {
    url: `${baseUrl}${pagePath}`,
    runScripts: 'dangerously'
  });

  dom.window.confirm = confirmHandler;
  dom.window.FormData = FormData;
  dom.window.Blob = Blob;
  dom.window.File = File;
  if (!dom.window.URL.createObjectURL) {
    dom.window.URL.createObjectURL = () => 'blob:mock-preview-url';
  }

  // Wire window.fetch to the live Fastify HTTP server with a real CookieJar.
  dom.window.fetch = async (input, init = {}) => {
    const url = new URL(String(input), baseUrl).toString();
    const headers = new Headers(init.headers || {});
    const cookieHeader = await jar.getCookieString(url);
    if (cookieHeader) {
      headers.set('cookie', cookieHeader);
    }

    const res = await fetch(url, {
      ...init,
      headers
    });

    const setCookies = typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);

    for (const rawCookie of setCookies) {
      await jar.setCookie(rawCookie, url);
    }
    return res;
  };

  if (isImageStudio) {
    const engineCode = (await (await fetch(`${baseUrl}/tools/image-browser-engine.js`)).text())
      .replace(/export\s+function\s+/g, 'function ')
      .replace(/export\s+async\s+function\s+/g, 'async function ');
    const studioCode = (await (await fetch(`${baseUrl}/tools/image-studio.js`)).text())
      .replace(/^\s*import\s+[^;]+;\s*/gm, '');
    dom.window.eval(`(async () => {\n${engineCode}\n${studioCode}\n})();`);
  } else {
    const scriptJs = await (await fetch(`${baseUrl}${scriptPaths[0]}`)).text();
    dom.window.eval(`(async () => {\n${scriptJs}\n})();`);
  }

  return {
    dom,
    jar,
    document: dom.window.document,
    async waitFor(predicate, timeoutMs = 3000) {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        if (predicate(dom.window.document)) {
          return;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      throw new Error('Timed out waiting for browser condition');
    },
    close() {
      dom.window.close();
    }
  };
}
