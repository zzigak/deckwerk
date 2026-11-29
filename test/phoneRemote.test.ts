import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { emptyDeck, type Deck } from '../src/shared/deck.js';
import type { PresentationCommand, PresentationState } from '../src/shared/ipc.js';
import { PhoneRemote, qrSvg } from '../src/main/phoneRemote.js';
import { isPhoneRemoteCommand, type DesktopToPhone } from '../src/shared/phoneRemote.js';

/**
 * The desktop app's phone remote server: what a phone on the network can
 * reach, what it is told, and which of its clicks reach the presentation.
 */

let root: string;
let remote: PhoneRemote;
let deck: Deck;
let state: PresentationState;
let commands: PresentationCommand[];
let clientCounts: number[];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'phone-remote-'));
  await mkdir(join(root, 'renderer', 'remote'), { recursive: true });
  await writeFile(join(root, 'renderer', 'remote', 'index.html'), '<!doctype html><title>Remote</title>');
  await mkdir(join(root, 'deck', 'assets'), { recursive: true });
  await writeFile(join(root, 'deck', 'assets', 'a.png'), 'png-bytes');
  await writeFile(join(root, 'secret.txt'), 'outside');
  await writeFile(join(root, 'poster.jpg'), 'poster-bytes');
  deck = emptyDeck();
  state = { cursor: { slide: 2, step: 0 }, steps: 1, startedAt: 1, slideStartedAt: 1 };
  commands = [];
  clientCounts = [];
  remote = new PhoneRemote({
    deck: () => deck,
    deckDir: () => join(root, 'deck'),
    theme: async () => '.slide { color: red; }',
    state: () => state,
    command: (command) => commands.push(command),
    poster: async (src) => (src === 'assets/clip.mp4' ? join(root, 'poster.jpg') : null),
    onClients: (count) => clientCounts.push(count),
  }, { rendererDir: join(root, 'renderer'), port: 0, addresses: ['127.0.0.1'] });
  await remote.start();
});

afterEach(async () => {
  await remote.stop();
  await rm(root, { recursive: true, force: true });
});

function base(): string {
  return remote.info().urls[0]!;
}

async function get(url: string): Promise<{ status: number; body: string }> {
  const res = await fetch(url, { redirect: 'manual' });
  return { status: res.status, body: await res.text() };
}

function connect(): Promise<{ ws: WebSocket; messages: DesktopToPhone[]; next: (kind: string) => Promise<DesktopToPhone> }> {
  const ws = new WebSocket(`${base().replace('http', 'ws')}ws`);
  const messages: DesktopToPhone[] = [];
  const waiters: { kind: string; done: (m: DesktopToPhone) => void }[] = [];
  ws.on('message', (data) => {
    const message = JSON.parse(String(data)) as DesktopToPhone;
    messages.push(message);
    const at = waiters.findIndex((w) => w.kind === message.kind);
    if (at >= 0) waiters.splice(at, 1)[0]!.done(message);
  });
  const next = (kind: string): Promise<DesktopToPhone> => new Promise((done) => {
    const seen = messages.findIndex((m) => m.kind === kind);
    if (seen >= 0) done(messages.splice(seen, 1)[0]!);
    else waiters.push({ kind, done });
  });
  return new Promise((done, fail) => {
    ws.once('open', () => done({ ws, messages, next }));
    ws.once('error', fail);
  });
}

describe('phone remote server', () => {
  it('serves the phone page, the deck and posters under its token only', async () => {
    const url = base();
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}\/$/);
    const landing = await fetch(url, { redirect: 'manual' });
    expect(landing.status).toBe(302);
    expect(landing.headers.get('location')).toMatch(/\/app\/remote\/index\.html$/);
    expect(await get(`${url}app/remote/index.html`)).toEqual({ status: 200, body: '<!doctype html><title>Remote</title>' });
    expect(await get(`${url}deck/assets/a.png`)).toEqual({ status: 200, body: 'png-bytes' });
    expect((await get(`${url}poster?src=assets%2Fclip.mp4&time=1`)).body).toBe('poster-bytes');
    expect((await get(`${url}poster?src=assets%2Fother.mp4&time=1`)).status).toBe(404);

    const origin = new URL(url).origin;
    expect((await get(`${origin}/deck/assets/a.png`)).status).toBe(404);
    expect((await get(`${origin}/${'0'.repeat(32)}/deck/assets/a.png`)).status).toBe(404);
  });

  it('never serves a file outside the deck or the renderer build', async () => {
    const url = base();
    for (const path of ['deck/..%2Fsecret.txt', 'deck/%2E%2E/secret.txt', 'app/..%2F..%2Fsecret.txt', 'deck/assets/..%2F..%2Fsecret.txt']) {
      const res = await get(`${url}${path}`);
      expect(res.status, path).toBe(404);
      expect(res.body).not.toContain('outside');
    }
  });

  it('greets a phone with the deck, theme and position, and keeps it told', async () => {
    const phone = await connect();
    expect(await phone.next('deck')).toEqual({ kind: 'deck', deck });
    expect(await phone.next('theme')).toEqual({ kind: 'theme', css: '.slide { color: red; }' });
    expect(await phone.next('state')).toEqual({ kind: 'state', state });
    await expect.poll(() => clientCounts.at(-1)).toBe(1);

    const moved: PresentationState = { ...state, cursor: { slide: 3, step: 0 } };
    remote.pushState(moved);
    expect(await phone.next('state')).toEqual({ kind: 'state', state: moved });

    await remote.stop();
    expect(await phone.next('ended')).toEqual({ kind: 'ended' });
  });

  it('relays the clicks a phone may send, and nothing else', async () => {
    const phone = await connect();
    await phone.next('state');
    const send = (command: unknown): void => phone.ws.send(JSON.stringify({ kind: 'command', command }));
    send({ type: 'next' });
    send({ type: 'exit' });
    send({ type: 'swapDisplays' });
    send({ type: 'goTo', slide: 4 });
    send({ type: 'goTo', slide: -1 });
    phone.ws.send('not json');
    send({ type: 'prev' });
    await expect.poll(() => commands.length).toBe(3);
    expect(commands).toEqual([{ type: 'next' }, { type: 'goTo', slide: 4 }, { type: 'prev' }]);
    phone.ws.close();
    await expect.poll(() => clientCounts.at(-1)).toBe(0);
  });

  it('refuses a socket without the token', async () => {
    const origin = new URL(base()).origin.replace('http', 'ws');
    await expect(new Promise((done, fail) => {
      const ws = new WebSocket(`${origin}/ws`);
      ws.once('open', () => done('open'));
      ws.once('error', fail);
    })).rejects.toThrow();
  });
});

describe('phone remote helpers', () => {
  it('accepts only clicks that move the show', () => {
    expect(isPhoneRemoteCommand({ type: 'toggleBlank' })).toBe(true);
    expect(isPhoneRemoteCommand({ type: 'videoRate', change: 'faster' })).toBe(true);
    expect(isPhoneRemoteCommand({ type: 'videoRate', change: 'warp' })).toBe(false);
    expect(isPhoneRemoteCommand({ type: 'goTo', slide: 1.5 })).toBe(false);
    expect(isPhoneRemoteCommand(null)).toBe(false);
  });

  it('draws a QR code as SVG', () => {
    expect(qrSvg('http://192.168.1.2:5810/abc/')).toMatch(/^<svg[\s\S]*<\/svg>$/);
  });
});
