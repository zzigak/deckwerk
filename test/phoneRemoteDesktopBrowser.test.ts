import { type ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { saveDeck } from '../src/main/deckStore.js';
import { emptyDeck, type Deck } from '../src/shared/deck.js';
import type { PhoneRemoteInfo } from '../src/shared/ipc.js';
import type { DesktopToPhone } from '../src/shared/phoneRemote.js';
import { Cdp, electronBinary, eventually, findTarget, stopBrowser } from './support/browserSession.js';
import { isEditorTarget, launchDesktopApp, materializeDesktopApp } from './support/desktopApp.js';

/**
 * The desktop app's phone remote, end to end: a local presentation with
 * Speaker View, the phone remote started from it, and a "phone" (a WebSocket
 * client plus plain HTTP) stepping the real audience window. The phone page
 * itself is the shared Speaker View; what this proves is the path from a
 * phone's click to the projector and back.
 */

const SLIDES = ['ALPHA SLIDE', 'BRAVO SLIDE', 'CHARLIE SLIDE'];

function deckOf(): Deck {
  const deck = emptyDeck('Phone remote');
  deck.slides = SLIDES.map((text, index) => ({
    ...structuredClone(deck.slides[0]),
    id: `s${index + 1}`,
    name: text,
    elements: [{
      id: `t${index + 1}`, type: 'text' as const, x: 160, y: 400, w: 1600, h: 200,
      rot: 0, z: 1, opacity: 1, class: [], style: {},
      html: text, align: 'center' as const, valign: 'middle' as const,
    }],
  }));
  return deck;
}

function shownProbe(root: string): string {
  return `(() => [...(${root})?.querySelectorAll('[data-element-id^="t"]') ?? []]
    .map((node) => node.getAttribute('data-element-id')))()`;
}

let workDir = '';
let appProcess: ChildProcess | null = null;
const sessions: Cdp[] = [];
let phone: WebSocket | null = null;

afterEach(async () => {
  phone?.terminate();
  phone = null;
  for (const session of sessions.splice(0)) session.close();
  await stopBrowser(appProcess);
  appProcess = null;
  if (workDir) await rm(workDir, { recursive: true, force: true, maxRetries: 5 });
  workDir = '';
}, 30_000);

describe.skipIf(!electronBinary || process.platform === 'win32')('phone remote for a desktop presentation', () => {
  it('steps the audience window from a phone and ends with the show', async () => {
    workDir = await mkdtemp(join(tmpdir(), 'phone-remote-desktop-'));
    const appDir = join(workDir, 'app');
    const profileDir = join(workDir, 'electron-profile');
    const deckDir = join(workDir, 'talk');
    await mkdir(appDir, { recursive: true });
    await mkdir(profileDir, { recursive: true });
    await materializeDesktopApp(appDir, 'deckwerk-phone-remote-test');
    await mkdir(deckDir, { recursive: true });
    await saveDeck(deckDir, deckOf());
    await writeFile(join(deckDir, 'theme.css'), '.slide { background: #fff; color: #111; }\n', 'utf8');

    const app = await launchDesktopApp(appDir, [deckDir], {
      profileDir, cwd: appDir, env: { DECKWERK_PHONE_REMOTE_ADDRESSES: '127.0.0.1' },
    });
    appProcess = app.process;
    const editor = await Cdp.connect((await findTarget(app.debugPort, isEditorTarget, app.log, 30_000)).webSocketDebuggerUrl!);
    sessions.push(editor);
    await eventually(
      async () => editor.evaluate<boolean>(`document.querySelectorAll('[data-index][data-slide-id]').length === ${SLIDES.length}`),
      'the editor did not open the deck',
      (ready) => ready,
    );
    await editor.evaluate(`window.api.present(0, { speakerView: true })`);
    const audience = await Cdp.connect((await findTarget(app.debugPort, (t) => t.url.includes('/present/index.html'), app.log)).webSocketDebuggerUrl!);
    sessions.push(audience);
    const speaker = await Cdp.connect((await findTarget(app.debugPort, (t) => t.url.includes('/presenter/index.html'), app.log)).webSocketDebuggerUrl!);
    sessions.push(speaker);
    const root = `document.getElementById('root')`;
    await eventually(async () => audience.evaluate<string[]>(shownProbe(root)), 'the audience window did not paint', (ids) => ids[0] === 't1');

    // Started from Speaker View, the way its button starts it.
    const info = await eventually(
      async () => speaker.evaluate<PhoneRemoteInfo | null>(`window.api.startPhoneRemote().catch(() => null)`),
      'the phone remote did not start',
      (result) => Boolean(result?.urls.length),
    );
    const url = info!.urls[0]!;
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}\/$/);
    expect(info!.qrSvg).toContain('<svg');

    // The page and the deck's files are served; nothing is without the token.
    const page = await fetch(`${url}app/remote/index.html`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('remote-view');
    expect((await fetch(`${url}deck/deck.json`)).status).toBe(200);
    expect((await fetch(`${new URL(url).origin}/deck/deck.json`)).status).toBe(404);

    const messages: DesktopToPhone[] = [];
    phone = new WebSocket(`${url.replace('http', 'ws')}ws`);
    phone.on('message', (data) => messages.push(JSON.parse(String(data)) as DesktopToPhone));
    await new Promise<void>((done, fail) => { phone!.once('open', () => done()); phone!.once('error', fail); });
    await eventually(async () => messages.map((m) => m.kind), 'the phone was not sent the deck and position',
      (kinds) => kinds.includes('deck') && kinds.includes('state'));
    await eventually(async () => speaker.evaluate<string | null>(`document.querySelector('.speaker-phone-remote')?.textContent ?? null`),
      'Speaker View did not count the phone', (text) => text === 'Phone remote · 1');

    phone.send(JSON.stringify({ kind: 'command', command: { type: 'next' } }));
    await eventually(async () => audience.evaluate<string[]>(shownProbe(root)), 'next from the phone did not move the show', (ids) => ids[0] === 't2');
    await eventually(async () => messages.filter((m) => m.kind === 'state').at(-1),
      'the phone was not told where the show went',
      (m) => m?.kind === 'state' && m.state.cursor.slide === 1);

    // A phone cannot end the show.
    phone.send(JSON.stringify({ kind: 'command', command: { type: 'exit' } }));
    phone.send(JSON.stringify({ kind: 'command', command: { type: 'goTo', slide: 2 } }));
    await eventually(async () => audience.evaluate<string[]>(shownProbe(root)), 'goTo from the phone did not move the show', (ids) => ids[0] === 't3');

    // Ending the show on the laptop ends the remote.
    await speaker.evaluate(`window.api.sendPresentCommand({ type: 'exit' })`).catch(() => {});
    await eventually(async () => messages.some((m) => m.kind === 'ended'), 'the phone was not told the show ended', (ended) => ended);
    await eventually(async () => fetch(page.url).then((r) => r.status, () => -1), 'the remote kept serving after the show', (status) => status === -1);
  }, 120_000);
});
