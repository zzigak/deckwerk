import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MenuItemConstructorOptions } from 'electron';

/**
 * The docs window in the main process: a sandboxed window on the bundled
 * docs/index.html that stays inside the docs folder, sends web links to the
 * browser, is reused once open, and is reached from the Help menu.
 */

type Listener = (...args: unknown[]) => void;

const electron = vi.hoisted(() => ({
  created: [] as Array<{
    options: Record<string, unknown>;
    window: {
      loadFile: ReturnType<typeof vi.fn>;
      focus: ReturnType<typeof vi.fn>;
      listeners: Map<string, Listener>;
      contents: Map<string, Listener>;
      openHandler: ((details: { url: string }) => { action: string }) | null;
      destroyed: boolean;
      url: string;
      webContents: { executeJavaScript: ReturnType<typeof vi.fn> };
    };
  }>,
  openExternal: vi.fn(async () => undefined),
  menu: null as MenuItemConstructorOptions[] | null,
  appPath: '',
}));

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getAppPath: () => electron.appPath,
  },
  shell: { openExternal: electron.openExternal },
  Menu: {
    buildFromTemplate: (template: MenuItemConstructorOptions[]) => template,
    setApplicationMenu: (menu: MenuItemConstructorOptions[]) => { electron.menu = menu; },
  },
  BrowserWindow: class {
    listeners = new Map<string, Listener>();
    contents = new Map<string, Listener>();
    openHandler: ((details: { url: string }) => { action: string }) | null = null;
    destroyed = false;
    loadFile = vi.fn(async () => undefined);
    focus = vi.fn();
    show = vi.fn();
    restore = vi.fn();
    isMinimized = () => false;
    isDestroyed = () => this.destroyed;
    on = (event: string, listener: Listener) => { this.listeners.set(event, listener); };
    once = (event: string, listener: Listener) => { this.listeners.set(event, listener); };
    url = '';
    webContents = {
      on: (event: string, listener: Listener) => { this.contents.set(event, listener); },
      once: (event: string, listener: Listener) => { this.contents.set(event, listener); },
      getURL: () => this.url,
      executeJavaScript: vi.fn(async (code: string) => (code === 'scrollY' ? 640 : undefined)),
      setWindowOpenHandler: (handler: (details: { url: string }) => { action: string }) => {
        this.openHandler = handler;
      },
    };

    constructor(options: Record<string, unknown>) {
      electron.created.push({ options, window: this });
    }
  },
}));

const {
  docsHelpMenu, docsNavigation, installHelpMenu, openDocs, setDocsTheme, DOCS_ACCELERATOR,
} = await import('../src/main/docs.js');

let checkout = '';
let site = '';

beforeAll(async () => {
  // An app directory shaped like the checkout: site/docs and its icon.
  checkout = await mkdtemp(join(tmpdir(), 'deckwerk-docs-window-'));
  site = join(checkout, 'site');
  await mkdir(join(site, 'docs', 'media'), { recursive: true });
  await mkdir(join(site, 'assets'), { recursive: true });
  await writeFile(join(site, 'docs', 'index.html'), '<!doctype html><title>DeckWerk docs</title>', 'utf8');
  await writeFile(join(site, 'assets', 'icon.svg'), '<svg/>', 'utf8');
  electron.appPath = join(checkout, 'out', 'main');
});

afterAll(async () => {
  await rm(checkout, { recursive: true, force: true });
});

beforeEach(() => {
  for (const { window } of electron.created) {
    window.destroyed = true;
    window.listeners.get('closed')?.();
  }
  electron.created.splice(0);
  electron.openExternal.mockClear();
});

const fileUrl = (...parts: string[]) => pathToFileURL(join(site, ...parts)).href;

describe('the docs window', () => {
  it('opens the docs from the app\'s own copy in a sandboxed, preload-free window', () => {
    openDocs();
    expect(electron.created).toHaveLength(1);
    const { options, window } = electron.created[0];
    expect(options).toMatchObject({ width: 1200, height: 800, title: 'DeckWerk Docs', show: false });
    expect(options.webPreferences).toMatchObject({ contextIsolation: true, nodeIntegration: false, sandbox: true });
    expect((options.webPreferences as Record<string, unknown>).preload).toBeUndefined();
    expect(window.loadFile).toHaveBeenCalledWith(join(site, 'docs', 'index.html'), {});
  });

  it('keeps its own title rather than the page\'s', () => {
    openDocs();
    const preventDefault = vi.fn();
    electron.created[0].window.listeners.get('page-title-updated')!({ preventDefault });
    expect(preventDefault).toHaveBeenCalled();
  });

  it('refuses to navigate anywhere but the docs, and sends web links to the browser', () => {
    openDocs();
    const { window } = electron.created[0];
    const navigate = (url: string) => {
      const event = { preventDefault: vi.fn() };
      window.contents.get('will-navigate')!(event, url);
      return event.preventDefault.mock.calls.length === 0;
    };
    expect(navigate(`${fileUrl('docs', 'index.html')}#rulers`)).toBe(true);
    expect(navigate(fileUrl('docs', 'media', 'rulers.webp'))).toBe(true);
    expect(navigate(fileUrl('assets', 'icon.svg'))).toBe(false);
    expect(navigate(pathToFileURL(join(checkout, 'secrets.txt')).href)).toBe(false);
    expect(navigate(`${fileUrl('docs')}/../../secrets.txt`)).toBe(false);
    expect(navigate('file:///etc/hosts')).toBe(false);
    expect(navigate('deck://abc/assets/a.png')).toBe(false);
    expect(navigate('javascript:alert(1)')).toBe(false);
    expect(electron.openExternal).not.toHaveBeenCalled();

    expect(navigate('https://github.com/vsitzmann/deckwerk')).toBe(false);
    expect(electron.openExternal).toHaveBeenLastCalledWith('https://github.com/vsitzmann/deckwerk');
    // The wordmark links back to the site's home, ../index.html.
    expect(navigate(fileUrl('index.html'))).toBe(false);
    expect(electron.openExternal).toHaveBeenLastCalledWith('https://deckwerk.org/');
  });

  it('opens no child windows, and hands their web links to the browser', () => {
    openDocs();
    const { window } = electron.created[0];
    expect(window.openHandler!({ url: 'https://deckwerk.org/' })).toEqual({ action: 'deny' });
    expect(electron.openExternal).toHaveBeenLastCalledWith('https://deckwerk.org/');
    electron.openExternal.mockClear();
    expect(window.openHandler!({ url: fileUrl('docs', 'index.html') })).toEqual({ action: 'deny' });
    expect(window.openHandler!({ url: 'file:///etc/hosts' })).toEqual({ action: 'deny' });
    expect(electron.openExternal).not.toHaveBeenCalled();
  });

  it('reuses the open window, jumping to a feature only when one is asked for', () => {
    openDocs();
    const { window } = electron.created[0];
    openDocs();
    expect(electron.created).toHaveLength(1);
    expect(window.focus).toHaveBeenCalledOnce();
    expect(window.loadFile).toHaveBeenCalledOnce();
    openDocs('animations');
    expect(window.loadFile).toHaveBeenLastCalledWith(join(site, 'docs', 'index.html'), { hash: 'animations' });
    // Not a feature id: the page is not touched.
    openDocs('../../etc');
    expect(window.loadFile).toHaveBeenCalledTimes(2);

    window.destroyed = true;
    window.listeners.get('closed')!();
    openDocs('rulers');
    expect(electron.created).toHaveLength(2);
    expect(electron.created[1].window.loadFile).toHaveBeenCalledWith(
      join(site, 'docs', 'index.html'), { hash: 'rulers' },
    );
  });

  it('decides links from the URL alone', () => {
    expect(docsNavigation('not a url', site)).toEqual({ action: 'deny' });
    expect(docsNavigation('http://localhost:5800/', site)).toEqual({ action: 'external', url: 'http://localhost:5800/' });
    expect(docsNavigation(fileUrl('docs', 'docs.css'), site)).toEqual({ action: 'allow' });
  });
});

describe('the docs window\'s theme', () => {
  it('opens in the theme the editor reported, and follows it while open', async () => {
    setDocsTheme('light');
    openDocs('rulers');
    const { window } = electron.created[0];
    const index = join(site, 'docs', 'index.html');
    expect(window.loadFile).toHaveBeenLastCalledWith(index, { query: { theme: 'light' }, hash: 'rulers' });

    window.url = `${pathToFileURL(index).href}?theme=light#rulers`;
    setDocsTheme('dark');
    await vi.waitFor(() => expect(window.loadFile).toHaveBeenCalledTimes(2));
    expect(window.loadFile).toHaveBeenLastCalledWith(index, { query: { theme: 'dark' }, hash: 'rulers' });
    // Back where the reader was once the page is in again.
    window.contents.get('did-finish-load')!();
    expect(window.webContents.executeJavaScript).toHaveBeenLastCalledWith('scrollTo(0, 640)');

    // The same theme again, or nonsense, leaves the page alone.
    setDocsTheme('dark');
    setDocsTheme('sepia');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(window.loadFile).toHaveBeenCalledTimes(2);
  });
});

describe('the Help menu', () => {
  it('keeps the default menus and makes DeckWerk Docs the Help menu, on Cmd+? or F1', () => {
    installHelpMenu();
    const roles = electron.menu!.map((item) => item.role);
    expect(roles).toEqual([
      ...(process.platform === 'darwin' ? ['appMenu'] : []),
      'fileMenu', 'editMenu', 'viewMenu', 'windowMenu', 'help',
    ]);
    const [docs] = electron.menu!.at(-1)!.submenu as MenuItemConstructorOptions[];
    expect(docs.label).toBe('DeckWerk Docs');
    expect(docs.accelerator).toBe(DOCS_ACCELERATOR);
    expect(DOCS_ACCELERATOR).toBe(process.platform === 'darwin' ? 'Command+?' : 'F1');
    (docs.click as () => void)();
    expect(electron.created).toHaveLength(1);
    // The same Help menu, for a menu bar built elsewhere to end with.
    expect(docsHelpMenu()).toMatchObject({ role: 'help', submenu: [{ label: 'DeckWerk Docs' }] });
  });
});
