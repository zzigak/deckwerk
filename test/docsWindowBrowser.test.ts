import { type ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { saveDeck } from '../src/main/deckStore.js';
import { emptyDeck } from '../src/shared/deck.js';
import {
  Cdp,
  electronBinary,
  eventually,
  findTarget,
  stopBrowser,
  type DevToolsTarget,
} from './support/browserSession.js';
import { isEditorTarget, launchDesktopApp, materializeDesktopApp } from './support/desktopApp.js';

/**
 * The docs in the real desktop app: DeckWerk menu > DeckWerk Docs opens a
 * window titled "DeckWerk Docs" on the docs page, a second request brings the
 * same window back rather than another, and the page cannot be steered out
 * of the docs folder. The Help menu carries the same entry.
 */

let workDir = '';
let appProcess: ChildProcess | null = null;
const sessions: Cdp[] = [];

afterEach(async () => {
  for (const session of sessions.splice(0)) session.close();
  await stopBrowser(appProcess);
  appProcess = null;
  if (workDir) await rm(workDir, { recursive: true, force: true });
  workDir = '';
});

const isDocsTarget = (target: DevToolsTarget) => /\/site\/docs\/index\.html([?#].*)?$/.test(target.url);

describe.skipIf(!electronBinary)('the docs window', () => {
  it('opens from the DeckWerk menu as one window titled DeckWerk Docs', async () => {
    workDir = await mkdtemp(join(tmpdir(), 'deckwerk-docs-window-'));
    const deckDir = join(workDir, 'deck');
    const profileDir = join(workDir, 'electron-profile');
    await mkdir(profileDir, { recursive: true });
    await saveDeck(deckDir, emptyDeck('Docs'));

    const appDir = join(workDir, 'app');
    await materializeDesktopApp(appDir, 'deckwerk-docs-window-test');
    const app = await launchDesktopApp(appDir, [deckDir, '--inspect=0'], { profileDir });
    appProcess = app.process;

    const inspector = await eventually(async () => {
      const response = await fetch(`http://127.0.0.1:${app.inspectorPort}/json/list`);
      const [first] = await response.json() as Array<{ webSocketDebuggerUrl?: string }>;
      return first?.webSocketDebuggerUrl ?? null;
    }, 'the Electron main-process inspector did not come up', (url) => Boolean(url));
    const main = await Cdp.connect(inspector!);
    sessions.push(main);
    const inMain = async <T>(expression: string): Promise<T> => {
      const result = await main.call('Runtime.evaluate', {
        expression, includeCommandLineAPI: true, returnByValue: true,
      }) as { result: { value: T } };
      return result.result.value;
    };
    const docsWindowTitles = () => inMain<string[]>(`require('electron').BrowserWindow.getAllWindows()
      .map((win) => win.getTitle()).filter((title) => title.includes('Docs'))`);

    const target = await findTarget(app.debugPort, isEditorTarget, app.log);
    const editor = await Cdp.connect(target.webSocketDebuggerUrl!);
    sessions.push(editor);
    await eventually(async () => editor.evaluate<boolean>(`Boolean(document.querySelector('.brand-button'))`),
      'no DeckWerk menu');

    const openFromMenu = async () => {
      await editor.click('.brand-button', 'the DeckWerk menu');
      await editor.clickByText('[role="menuitem"]', 'DeckWerk Docs');
    };
    await openFromMenu();
    const docsTarget = await findTarget(app.debugPort, isDocsTarget, app.log);
    expect(await eventually(docsWindowTitles, 'no docs window', (titles) => titles.length === 1))
      .toEqual(['DeckWerk Docs']);

    const docs = await Cdp.connect(docsTarget.webSocketDebuggerUrl!);
    sessions.push(docs);
    await eventually(async () => docs.evaluate<number>(`document.querySelectorAll('article.feature').length`),
      'the docs page did not render its features', (count) => count > 10);
    // A sandboxed page: no Node, and no DeckWerk bridge.
    expect(await docs.evaluate<string>(`typeof require + ' ' + typeof window.api`)).toBe('undefined undefined');

    // The same window again, not a second one.
    await openFromMenu();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await docsWindowTitles()).toEqual(['DeckWerk Docs']);

    // The page cannot leave the docs folder.
    const home = await docs.evaluate<string>('location.href');
    await docs.evaluate(`location.href = 'file:///etc/hosts'`);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await docs.evaluate<string>('location.href')).toBe(home);

    // The docs follow the editor's appearance, reloading in place.
    const chooseTheme = async (name: string) => {
      await editor.click('.brand-button', 'the DeckWerk menu');
      await editor.evaluate(`[...document.querySelectorAll('[role="menuitemradio"]')]
        .find((item) => item.textContent === ${JSON.stringify(name)}).click()`);
    };
    for (const theme of ['Light', 'Dark']) {
      await chooseTheme(theme);
      await eventually(async () => inMain<string>(`require('electron').BrowserWindow.getAllWindows()
        .find((win) => win.getTitle() === 'DeckWerk Docs').webContents.getURL()`),
      `the docs did not turn ${theme}`, (url) => url.includes(`?theme=${theme.toLowerCase()}`));
      // The page itself takes ?theme= before its first paint.
      await eventually(async () => docs.evaluate<string | undefined>('document.documentElement.dataset.theme'),
        `the docs page is not ${theme}`, (value) => value === theme.toLowerCase());
    }

    // The Help menu has the entry too, on the platform's shortcut.
    expect(await inMain<{ label: string; accelerator: string }>(`(() => {
      const help = require('electron').Menu.getApplicationMenu().items.find((item) => item.role === 'help');
      const [docs] = help.submenu.items;
      return { label: docs.label, accelerator: docs.accelerator };
    })()`)).toEqual({
      label: 'DeckWerk Docs',
      accelerator: process.platform === 'darwin' ? 'Command+?' : 'F1',
    });
  }, 90_000);
});
