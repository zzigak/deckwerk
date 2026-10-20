/**
 * The collab server serves the docs page at /docs/, from the same site/
 * folder the desktop app ships, so the browser editor's "DeckWerk Docs"
 * opens the docs for the version that is running. Nothing else of the site
 * folder is reachable, whatever the path says.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { request } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startCollabServer, type RunningCollabServer } from '../src/server/collabServer.js';

const SITE = join(process.cwd(), 'site');

/** A raw GET: fetch would tidy `..` out of the path before it is sent. */
function get(port: number, path: string): Promise<{ status: number; type: string; location: string; body: string }> {
  return new Promise((resolve, reject) => {
    request({ host: '127.0.0.1', port, path, method: 'GET' }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => { body += chunk; });
      response.on('end', () => resolve({
        status: response.statusCode ?? 0,
        type: String(response.headers['content-type'] ?? ''),
        location: String(response.headers.location ?? ''),
        body,
      }));
    }).on('error', reject).end();
  });
}

describe('docs on the collab server', () => {
  let rootDir = '';
  let server: RunningCollabServer | null = null;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'collab-docs-'));
  });

  afterEach(async () => {
    await server?.close();
    server = null;
    await rm(rootDir, { recursive: true, force: true });
  });

  it('serves the docs page, its files and the icon it borrows', async () => {
    server = await startCollabServer({
      rootDir, siteDir: SITE, host: '127.0.0.1', port: 0, mediaRenditions: false,
    });
    const page = await get(server.port, '/docs/');
    expect(page.status).toBe(200);
    expect(page.type).toMatch(/^text\/html/);
    expect(page.body).toMatch(/<title>[^<]*DeckWerk/);

    const bare = await get(server.port, '/docs');
    expect(bare.status).toBe(301);
    expect(bare.location).toBe('/docs/');

    expect(await get(server.port, '/docs/docs.css')).toMatchObject({ status: 200, type: expect.stringMatching(/^text\/css/) });
    expect(await get(server.port, '/assets/icon.svg')).toMatchObject({ status: 200, type: 'image/svg+xml' });
  });

  it('reaches nothing outside the docs', async () => {
    server = await startCollabServer({
      rootDir, siteDir: SITE, host: '127.0.0.1', port: 0, mediaRenditions: false,
    });
    for (const path of [
      '/docs/../index.html',
      '/docs/%2e%2e/%2e%2e/package.json',
      '/docs/..%5c..%5cpackage.json',
      '/assets/editor.png',
    ]) {
      const response = await get(server.port, path);
      expect(response.status, path).toBe(404);
    }
  });

  it('has no /docs/ when it was given no site folder', async () => {
    server = await startCollabServer({ rootDir, host: '127.0.0.1', port: 0, mediaRenditions: false });
    expect((await get(server.port, '/docs/')).status).toBe(404);
  });
});
