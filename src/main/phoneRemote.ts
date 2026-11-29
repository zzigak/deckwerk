import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { extname, join, relative, resolve, sep } from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import qrcode from 'qrcode-generator';
import type { Deck } from '@shared/deck.js';
import type { PhoneRemoteInfo, PresentationCommand, PresentationState } from '@shared/ipc.js';
import { isPhoneRemoteCommand, type DesktopToPhone } from '@shared/phoneRemote.js';

/**
 * The phone remote for a presentation running in the desktop app.
 *
 * The collaboration server already hands a slide clicker to a phone, but only
 * inside a hosted session. This is the same remote for an ordinary local
 * presentation: while the show runs, the main process listens on the local
 * network, serves the phone a build of the Speaker View (`renderer/remote`),
 * and relays its clicks to the audience window exactly as the desktop Speaker
 * View's own buttons are relayed.
 *
 * Reach is the URL. It carries a random token, every route lives under it, and
 * anything else is a 404, so a phone gets in by scanning the QR code on the
 * presenter's screen and nothing on the network can guess its way in. The
 * server lives only as long as the presentation that started it.
 */

export interface PhoneRemoteSource {
  deck(): Deck | null;
  /** The deck folder; assets are served from inside it and nowhere else. */
  deckDir(): string | null;
  theme(): Promise<string>;
  state(): PresentationState | null;
  /** A click from a phone, already validated. */
  command(command: PresentationCommand): void;
  /** Absolute path of a poster frame for a video preview, or null. */
  poster(src: string, time: number): Promise<string | null>;
  /** How many phones are connected, whenever that changes. */
  onClients?(count: number): void;
}

export interface PhoneRemoteOptions {
  /** The built renderer folder (`out/renderer`), which holds `remote/index.html`. */
  rendererDir: string;
  /** Port to try first; falls back to any free port. */
  port?: number;
  /** For tests: the addresses to advertise instead of the machine's own. */
  addresses?: string[];
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
};

/** IPv4 addresses a phone on the same network or tailnet can reach, best first. */
export function lanAddresses(): string[] {
  const found: { address: string; rank: number }[] = [];
  for (const [name, list] of Object.entries(networkInterfaces())) {
    for (const info of list ?? []) {
      if (info.family !== 'IPv4' || info.internal) continue;
      // Wi-Fi and Ethernet first, then a tailnet, then anything else.
      const rank = /^(en|eth|wlan|wl)/.test(name) ? 0 : info.address.startsWith('100.') ? 1 : 2;
      found.push({ address: info.address, rank });
    }
  }
  return found.sort((a, b) => a.rank - b.rank).map((entry) => entry.address);
}

/** A QR code for `text` as a standalone SVG. */
export function qrSvg(text: string): string {
  const code = qrcode(0, 'M');
  code.addData(text);
  code.make();
  return code.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
}

function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== '' && !rel.startsWith('..') && !rel.startsWith(sep) && !rel.includes(`..${sep}`);
}

export class PhoneRemote {
  private readonly token = randomBytes(16).toString('hex');
  private server: Server | null = null;
  private sockets: WebSocketServer | null = null;
  private port = 0;

  constructor(
    private readonly source: PhoneRemoteSource,
    private readonly options: PhoneRemoteOptions,
  ) {}

  async start(): Promise<void> {
    if (this.server) return;
    const server = createServer((req, res) => void this.route(req, res));
    const sockets = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
    server.on('upgrade', (req, socket, head) => {
      if (this.segments(req)?.join('/') !== 'ws') {
        socket.destroy();
        return;
      }
      sockets.handleUpgrade(req, socket, head, (ws) => this.welcome(ws));
    });
    const listen = (port: number): Promise<void> => new Promise((done, fail) => {
      const onError = (error: Error): void => fail(error);
      server.once('error', onError);
      server.listen(port, '0.0.0.0', () => {
        server.off('error', onError);
        done();
      });
    });
    try {
      await listen(this.options.port ?? 5810);
    } catch {
      await listen(0);
    }
    const address = server.address();
    this.port = typeof address === 'object' && address ? address.port : 0;
    this.server = server;
    this.sockets = sockets;
  }

  info(): PhoneRemoteInfo {
    const addresses = this.options.addresses ?? lanAddresses();
    const urls = addresses.map((host) => `http://${host}:${this.port}/${this.token}/`);
    return { urls, qrSvg: urls[0] ? qrSvg(urls[0]) : '', clients: this.clients() };
  }

  clients(): number {
    return this.sockets ? [...this.sockets.clients].filter((ws) => ws.readyState === WebSocket.OPEN).length : 0;
  }

  pushState(state: PresentationState): void {
    this.broadcast({ kind: 'state', state });
  }

  pushDeck(): void {
    const deck = this.source.deck();
    if (deck) this.broadcast({ kind: 'deck', deck });
  }

  async pushTheme(): Promise<void> {
    this.broadcast({ kind: 'theme', css: await this.source.theme() });
  }

  async stop(): Promise<void> {
    const server = this.server;
    const sockets = this.sockets;
    this.server = null;
    this.sockets = null;
    if (sockets) {
      for (const ws of sockets.clients) {
        this.send(ws, { kind: 'ended' });
        ws.close();
      }
      sockets.close();
    }
    if (server) {
      server.closeAllConnections?.();
      await new Promise<void>((done) => server.close(() => done()));
    }
  }

  /* --- internals ---------------------------------------------------------- */

  /** The path after the token, or null when the token is missing or wrong. */
  private segments(req: IncomingMessage): string[] | null {
    const url = new URL(req.url ?? '/', 'http://phone');
    const parts = url.pathname.split('/').filter(Boolean);
    const given = Buffer.from(parts[0] ?? '');
    const expected = Buffer.from(this.token);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    return parts.slice(1).map((part) => decodeURIComponent(part));
  }

  private async route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const parts = this.segments(req);
      if (!parts || (req.method !== 'GET' && req.method !== 'HEAD')) return this.fail(res, 404);
      res.setHeader('Cache-Control', 'no-store');
      if (parts.length === 0) {
        res.writeHead(302, { Location: `/${this.token}/app/remote/index.html` });
        res.end();
        return;
      }
      const [head, ...rest] = parts;
      if (head === 'app') return await this.file(res, resolve(this.options.rendererDir), rest);
      if (head === 'deck') {
        const dir = this.source.deckDir();
        return dir ? await this.file(res, resolve(dir), rest) : this.fail(res, 404);
      }
      if (head === 'poster' && rest.length === 0) {
        const url = new URL(req.url ?? '/', 'http://phone');
        const src = url.searchParams.get('src') ?? '';
        const time = Number(url.searchParams.get('time') ?? '0');
        const path = src ? await this.source.poster(src, Number.isFinite(time) ? time : 0) : null;
        if (!path) return this.fail(res, 404);
        return await this.send404OrFile(res, path);
      }
      this.fail(res, 404);
    } catch {
      this.fail(res, 404);
    }
  }

  private async file(res: ServerResponse, root: string, parts: string[]): Promise<void> {
    if (parts.length === 0 || parts.some((part) => part === '..' || part.includes('\0'))) return this.fail(res, 404);
    const path = resolve(join(root, ...parts));
    if (!inside(root, path)) return this.fail(res, 404);
    await this.send404OrFile(res, path);
  }

  private async send404OrFile(res: ServerResponse, path: string): Promise<void> {
    const info = await stat(path).catch(() => null);
    if (!info?.isFile()) return this.fail(res, 404);
    res.writeHead(200, {
      'Content-Type': MIME[extname(path).toLowerCase()] ?? 'application/octet-stream',
      'Content-Length': info.size,
    });
    createReadStream(path).pipe(res);
  }

  private fail(res: ServerResponse, status: number): void {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(status === 404 ? 'Not found' : 'Error');
  }

  private welcome(ws: WebSocket): void {
    const deck = this.source.deck();
    if (deck) this.send(ws, { kind: 'deck', deck });
    void this.source.theme().then((css) => this.send(ws, { kind: 'theme', css }), () => {});
    const state = this.source.state();
    if (state) this.send(ws, { kind: 'state', state });
    ws.on('message', (data) => {
      let message: unknown;
      try {
        message = JSON.parse(String(data));
      } catch {
        return;
      }
      const command = (message as { kind?: unknown; command?: unknown })?.kind === 'command'
        ? (message as { command: unknown }).command
        : null;
      if (isPhoneRemoteCommand(command)) this.source.command(command);
    });
    const changed = (): void => this.source.onClients?.(this.clients());
    ws.on('close', changed);
    changed();
  }

  private broadcast(message: DesktopToPhone): void {
    for (const ws of this.sockets?.clients ?? []) this.send(ws, message);
  }

  private send(ws: WebSocket, message: DesktopToPhone): void {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
  }
}
