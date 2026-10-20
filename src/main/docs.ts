import { existsSync } from 'node:fs';
import { dirname, join, relative, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BrowserWindow, Menu, app, shell } from 'electron';
import type { MenuItemConstructorOptions } from 'electron';

/**
 * The docs page (site/docs on the website) opened inside the app.
 *
 * The packaged app carries its own copy under Resources/site, so the docs
 * always describe the version the reader is running and need no network.
 * Unpackaged (electron-vite dev, the test harness) they are read from the
 * checkout's site/ folder. The page borrows the site's icon from
 * ../assets/icon.svg, which is why the whole site folder is the unit here and
 * not just docs/.
 */

const HEADLESS_TEST = process.env['DECKWERK_HEADLESS_TEST'] === '1';
const WEBSITE = 'https://deckwerk.org/';
export const DOCS_TITLE = 'DeckWerk Docs';

/** The folder holding docs/index.html and assets/icon.svg, if there is one. */
export function docsSiteDir(): string | null {
  if (app.isPackaged) {
    const bundled = join(process.resourcesPath, 'site');
    return existsSync(join(bundled, 'docs', 'index.html')) ? bundled : null;
  }
  // app.getAppPath() is the checkout in dev but out/main when Electron is
  // launched on the bundle directly; walk up, as defaultClientDir does.
  let base = app.getAppPath();
  for (let i = 0; i < 4; i++) {
    const site = join(base, 'site');
    if (existsSync(join(site, 'docs', 'index.html'))) return site;
    const parent = dirname(base);
    if (parent === base) break;
    base = parent;
  }
  return null;
}

/** Feature anchors are slugs; anything else opens the page at the top. */
export function docsAnchor(anchor: unknown): string {
  return typeof anchor === 'string' && /^[a-z0-9-]{1,80}$/.test(anchor) ? anchor : '';
}

export type DocsNavigation =
  | { action: 'allow' }
  | { action: 'external'; url: string }
  | { action: 'deny' };

/**
 * What the docs window does with a link. Only pages inside docs/ open in it;
 * web links go to the user's browser, and the wordmark's link back to the
 * site's home (../index.html) goes to the website, which is what it means
 * there. Everything else — other files on disk, other schemes — stays shut.
 */
export function docsNavigation(url: string, siteDir: string): DocsNavigation {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return { action: 'deny' };
  }
  if (target.protocol === 'http:' || target.protocol === 'https:') {
    return { action: 'external', url: target.href };
  }
  if (target.protocol !== 'file:') return { action: 'deny' };
  let file: string;
  try {
    file = fileURLToPath(target);
  } catch {
    return { action: 'deny' };
  }
  const site = resolve(siteDir);
  const inDocs = relative(join(site, 'docs'), file);
  if (!inDocs.startsWith('..') && !isAbsolute(inDocs)) return { action: 'allow' };
  if (resolve(file) === join(site, 'index.html')) return { action: 'external', url: WEBSITE };
  return { action: 'deny' };
}

function follow(decision: DocsNavigation): void {
  if (decision.action === 'external') void shell.openExternal(decision.url).catch(() => {});
}

/**
 * A plain document window: no preload, no Node, sandboxed. The page is ours,
 * but it is still a web page, and it needs nothing from the main process.
 */
export function createDocsWindow(siteDir: string, anchor = '', theme: DocsTheme | null = null): BrowserWindow {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 480,
    minHeight: 360,
    title: DOCS_TITLE,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      backgroundThrottling: !HEADLESS_TEST,
      offscreen: HEADLESS_TEST,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      spellcheck: false,
    },
  });
  // The page calls itself "DeckWerk docs"; the window keeps the app's name.
  win.on('page-title-updated', (event) => event.preventDefault());
  win.webContents.on('will-navigate', (event, url) => {
    const decision = docsNavigation(url, siteDir);
    if (decision.action === 'allow') return;
    event.preventDefault();
    follow(decision);
  });
  // No child windows: a docs page opened that way would escape these rules.
  win.webContents.setWindowOpenHandler(({ url }) => {
    follow(docsNavigation(url, siteDir));
    return { action: 'deny' };
  });
  win.once('ready-to-show', () => { if (!HEADLESS_TEST) win.show(); });
  loadDocs(win, siteDir, anchor, theme);
  return win;
}

/** The editor chrome's resolved appearance, which the docs page takes as ?theme=. */
export type DocsTheme = 'dark' | 'light';

/** docs/index.html in the app's theme, at a feature when there is an anchor. */
function loadDocs(win: BrowserWindow, siteDir: string, hash: string, theme: DocsTheme | null): void {
  void win.loadFile(join(siteDir, 'docs', 'index.html'), {
    ...(theme ? { query: { theme } } : {}),
    ...(hash ? { hash } : {}),
  });
}

let docsWindow: { win: BrowserWindow; siteDir: string } | null = null;
/** Null until an editor window has said which theme it shows. */
let docsTheme: DocsTheme | null = null;

/**
 * The app's theme changed (or an editor window just opened and said which it
 * is). An open docs window is reloaded in it, at the place the reader was.
 */
export function setDocsTheme(theme: unknown): void {
  if ((theme !== 'dark' && theme !== 'light') || theme === docsTheme) return;
  docsTheme = theme;
  if (!docsWindow || docsWindow.win.isDestroyed()) return;
  const { win, siteDir } = docsWindow;
  const contents = win.webContents;
  let hash = '';
  try {
    hash = docsAnchor(new URL(contents.getURL()).hash.slice(1));
  } catch {
    // Not loaded yet: the top of the page.
  }
  void contents.executeJavaScript('scrollY').catch(() => 0).then((y: unknown) => {
    if (win.isDestroyed()) return;
    contents.once('did-finish-load', () => {
      void contents.executeJavaScript(`scrollTo(0, ${Number(y) || 0})`).catch(() => {});
    });
    loadDocs(win, siteDir, hash, theme);
  });
}

/**
 * Open the docs, or bring the open docs window forward. An anchor scrolls to
 * that feature; without one an already open window stays where the reader
 * left it.
 */
export function openDocs(anchor?: unknown): BrowserWindow | null {
  const hash = docsAnchor(anchor);
  if (docsWindow && !docsWindow.win.isDestroyed()) {
    const { win, siteDir } = docsWindow;
    // Same page, new fragment: the page scrolls rather than reloading.
    if (hash) loadDocs(win, siteDir, hash, docsTheme);
    if (win.isMinimized()) win.restore();
    if (!HEADLESS_TEST) win.show();
    win.focus();
    return win;
  }
  const siteDir = docsSiteDir();
  if (!siteDir) {
    // A build without its copy still has somewhere to send the reader.
    const query = docsTheme ? `?theme=${docsTheme}` : '';
    void shell.openExternal(`${WEBSITE}docs/${query}${hash ? `#${hash}` : ''}`).catch(() => {});
    return null;
  }
  const win = createDocsWindow(siteDir, hash, docsTheme);
  docsWindow = { win, siteDir };
  win.on('closed', () => {
    if (docsWindow?.win === win) docsWindow = null;
  });
  return win;
}

/** Cmd+? is the macOS Help shortcut; F1 is everyone else's. */
export const DOCS_ACCELERATOR = process.platform === 'darwin' ? 'Command+?' : 'F1';

/**
 * The Help menu: the docs, on the platform's Help shortcut. Exported on its
 * own so a custom menu bar can end with it.
 */
export function docsHelpMenu(): MenuItemConstructorOptions {
  return {
    role: 'help',
    submenu: [{
      label: DOCS_TITLE,
      accelerator: DOCS_ACCELERATOR,
      click: () => { openDocs(); },
    }],
  };
}

/**
 * Electron's default menu bar with the docs as its Help menu. The default's
 * own Help entries point at electronjs.org, which is no help to a DeckWerk
 * user; every other menu is the same role-built menu Electron would install.
 */
export function installHelpMenu(): void {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' } as const] : []),
    { role: 'fileMenu' },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
    docsHelpMenu(),
  ]));
}
