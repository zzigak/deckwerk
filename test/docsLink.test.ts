import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../src/shared/ipc.js';
import { closePopover } from '../src/renderer/editor/ui.js';
import { createDeckWerkButton } from '../src/renderer/editor/aboutDialog.js';
import {
  docsLinkButton, docsShortcut, docsToolbarButton, followUiThemeForDocs, isDocsShortcut,
} from '../src/renderer/editor/docsLink.js';
import { installNetApi } from '../src/renderer/collab/netApi.js';

/**
 * The docs from the editor: the DeckWerk menu's "DeckWerk Docs", the Build
 * panel's "?", and what each door does underneath — an IPC to the main
 * process on the desktop, a new tab on the collab server's /docs/ in a
 * browser.
 */

const electron = vi.hoisted(() => ({
  invoke: vi.fn(async () => undefined),
  exposed: {} as Record<string, unknown>,
}));

vi.mock('electron', () => ({
  ipcRenderer: {
    invoke: electron.invoke,
    sendSync: () => 'no-deck',
    send: () => {},
    on: () => {},
    off: () => {},
  },
  contextBridge: {
    exposeInMainWorld: (name: string, api: unknown) => { electron.exposed[name] = api; },
  },
  webUtils: { getPathForFile: () => '' },
}));

let dom: JSDOM;

beforeEach(() => {
  dom = new JSDOM('<!doctype html><body></body>', { pretendToBeVisual: true, url: 'http://localhost/' });
  Object.assign(globalThis, {
    window: dom.window,
    localStorage: dom.window.localStorage,
    document: dom.window.document,
    Node: dom.window.Node,
    HTMLElement: dom.window.HTMLElement,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
  });
});

afterEach(() => {
  closePopover();
  electron.invoke.mockClear();
});

function menuItem(label: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    .find((item) => item.textContent === label);
}

describe('DeckWerk Docs in the editor', () => {
  it('lists DeckWerk Docs in the DeckWerk menu, right after About, and opens the docs at the top', () => {
    const openDocs = vi.fn();
    Object.assign(window, { api: { openDocs } });
    const brand = createDeckWerkButton();
    document.body.appendChild(brand);
    brand.querySelector<HTMLButtonElement>('.brand-button')!.click();

    const labels = [...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent);
    expect(labels.slice(0, 2)).toEqual(['About DeckWerk', 'DeckWerk Docs']);
    menuItem('DeckWerk Docs')!.click();
    expect(openDocs).toHaveBeenCalledWith(undefined);
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });

  it('offers the docs from the About dialog too, closing it first', () => {
    const openDocs = vi.fn();
    Object.assign(window, { api: { openDocs } });
    const brand = createDeckWerkButton();
    document.body.appendChild(brand);
    brand.querySelector<HTMLButtonElement>('.brand-button')!.click();
    menuItem('About DeckWerk')!.click();
    const docs = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
      .find((button) => button.textContent === 'DeckWerk Docs')!;
    docs.click();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(openDocs).toHaveBeenCalledOnce();
  });

  it('asks the main process for the docs window over docs:open', async () => {
    await import('../src/preload/index.js');
    const api = electron.exposed.api as Window['api'];
    await api.openDocs();
    await api.openDocs('rulers');
    expect(IPC.docsOpen).toBe('docs:open');
    expect(electron.invoke.mock.calls).toEqual([[IPC.docsOpen, undefined], [IPC.docsOpen, 'rulers']]);
  });

  it('opens the server\'s /docs/ in a new tab in the browser editor', async () => {
    const open = vi.fn();
    Object.assign(window, { open });
    installNetApi({ deckId: 'talk', saveTheme: () => {} });
    await window.api.openDocs();
    await window.api.openDocs('animations');
    expect(open.mock.calls).toEqual([
      ['/docs/', '_blank', 'noopener'],
      ['/docs/#animations', '_blank', 'noopener'],
    ]);
    // In the editor's theme, once it has one.
    document.documentElement.dataset.uiTheme = 'light';
    await window.api.openDocs('rulers');
    expect(open).toHaveBeenLastCalledWith('/docs/?theme=light#rulers', '_blank', 'noopener');
  });

  it('tells the desktop docs window the editor\'s theme, and every change of it', async () => {
    const setDocsTheme = vi.fn();
    Object.assign(window, { api: { setDocsTheme } });
    Object.assign(globalThis, { MutationObserver: dom.window.MutationObserver });
    document.documentElement.dataset.uiTheme = 'dark';
    followUiThemeForDocs();
    expect(setDocsTheme.mock.calls).toEqual([['dark']]);
    document.documentElement.dataset.uiTheme = 'light';
    await vi.waitFor(() => expect(setDocsTheme.mock.calls).toEqual([['dark'], ['light']]));
  });

  it('puts a Docs button in both editors\' toolbars, just before Present', () => {
    const openDocs = vi.fn();
    Object.assign(window, { api: { openDocs } });
    const button = docsToolbarButton();
    expect(button.getAttribute('aria-label')).toBe('DeckWerk Docs');
    expect(button.title).toBe(`DeckWerk Docs (${docsShortcut().label})`);
    expect(button.querySelector('svg')).not.toBeNull();
    button.click();
    expect(openDocs).toHaveBeenCalledWith(undefined);

    expect(docsShortcut('MacIntel')).toEqual({ label: 'Cmd+?', keys: 'Meta+Shift+?' });
    expect(docsShortcut('Linux x86_64')).toEqual({ label: 'F1', keys: 'F1' });
    for (const file of ['src/renderer/editor/main.ts', 'src/renderer/collab/main.ts']) {
      const source = readFileSync(join(process.cwd(), file), 'utf8');
      expect(source, file).toMatch(/docsToolbarButton\(\),\s*createToolbarSplitButton\(\s*'Present'/);
    }
  });

  it('deep-links the Build panel\'s "?" to the animations', () => {
    const openDocs = vi.fn();
    Object.assign(window, { api: { openDocs } });
    const link = docsLinkButton('animations', 'Builds');
    expect(link.getAttribute('aria-label')).toBe('Open the DeckWerk docs on builds');
    link.click();
    expect(openDocs).toHaveBeenCalledWith('animations');
  });

  it('takes Cmd+? and F1 as the docs shortcut, and nothing near them', () => {
    const key = (init: KeyboardEventInit) => new dom.window.KeyboardEvent('keydown', init);
    expect(isDocsShortcut(key({ key: '?', code: 'Slash', metaKey: true, shiftKey: true }))).toBe(true);
    expect(isDocsShortcut(key({ key: '/', code: 'Slash', metaKey: true, shiftKey: true }))).toBe(true);
    expect(isDocsShortcut(key({ key: 'F1', code: 'F1' }))).toBe(true);
    expect(isDocsShortcut(key({ key: '?', code: 'Slash', shiftKey: true }))).toBe(false);
    expect(isDocsShortcut(key({ key: '/', code: 'Slash', metaKey: true }))).toBe(false);
    expect(isDocsShortcut(key({ key: 'F1', code: 'F1', ctrlKey: true }))).toBe(false);
  });
});
