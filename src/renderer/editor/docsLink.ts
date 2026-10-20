/**
 * The DeckWerk docs, opened from the editor. The desktop app shows them in a
 * window of their own; the browser editor (netApi) opens the collab server's
 * /docs/ in a new tab. `anchor` is a feature id on the docs page, such as
 * `rulers` or `animations`.
 */
export function openDocs(anchor?: string): void {
  void (window.api as Partial<Window['api']> | undefined)?.openDocs?.(anchor);
}

/**
 * Keep the docs window in the editor chrome's theme. uiTheme.ts sets the
 * resolved theme on <html> whichever way it changes — the DeckWerk menu,
 * another window, the OS appearance under System — so that attribute is what
 * is followed. The desktop bridge alone listens; the browser editor passes
 * the theme on the tab's URL when it opens one (netApi).
 */
export function followUiThemeForDocs(): void {
  const report = (window.api as Partial<Window['api']>).setDocsTheme;
  if (!report) return;
  const root = document.documentElement;
  const send = (): void => {
    const theme = root.dataset.uiTheme;
    if (theme === 'dark' || theme === 'light') report(theme);
  };
  send();
  new MutationObserver(send).observe(root, { attributes: true, attributeFilter: ['data-ui-theme'] });
}

/** Cmd+? (Shift+Cmd+/) as on macOS, or F1 as everywhere else. */
export function isDocsShortcut(event: KeyboardEvent): boolean {
  if (event.key === 'F1') return !event.metaKey && !event.ctrlKey && !event.altKey;
  return (event.metaKey || event.ctrlKey) && !event.altKey
    && (event.key === '?' || (event.shiftKey && event.code === 'Slash'));
}

/**
 * The browser editor's shortcut. The desktop app has none here: its Help
 * menu carries the same accelerator for every window.
 */
export function bindDocsShortcut(): void {
  window.addEventListener('keydown', (event) => {
    if (!isDocsShortcut(event)) return;
    event.preventDefault();
    openDocs();
  });
}

const DOCS_ICON =
  '<svg class="bar-icon" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">'
  + '<circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" stroke-width="1.4"/>'
  + '<path d="M6.2 6.3a1.9 1.9 0 0 1 3.7.5c0 1.3-1.9 1.6-1.9 2.8" fill="none" stroke="currentColor"'
  + ' stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>'
  + '<circle cx="8" cy="11.6" r=".85" fill="currentColor"/></svg>';

/** The docs shortcut as this platform writes it, and as aria-keyshortcuts. */
export function docsShortcut(platform = navigator.platform ?? ''): { label: string; keys: string } {
  return /Mac|iPhone|iPad/.test(platform)
    ? { label: 'Cmd+?', keys: 'Meta+Shift+?' }
    : { label: 'F1', keys: 'F1' };
}

/** The toolbar's own way to the docs, beside Present: a "?" in a circle. */
export function docsToolbarButton(): HTMLButtonElement {
  const shortcut = docsShortcut();
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'bar-icon-button docs-toolbar-button';
  button.innerHTML = DOCS_ICON;
  button.title = `DeckWerk Docs (${shortcut.label})`;
  button.setAttribute('aria-label', 'DeckWerk Docs');
  button.setAttribute('aria-keyshortcuts', shortcut.keys);
  button.addEventListener('click', () => openDocs());
  return button;
}

/** A small "?" that opens the docs at one feature, for a panel header. */
export function docsLinkButton(anchor: string, topic: string): HTMLButtonElement {
  const link = document.createElement('button');
  link.type = 'button';
  link.className = 'icon-button docs-link';
  link.textContent = '?';
  link.title = `${topic} in the DeckWerk docs`;
  link.setAttribute('aria-label', `Open the DeckWerk docs on ${topic.toLowerCase()}`);
  link.addEventListener('click', () => openDocs(anchor));
  return link;
}

/**
 * "DeckWerk Docs" as a dialog's own button (About, Settings). `before` runs
 * first, typically the dialog's dismiss, so the docs do not open behind it.
 */
export function docsDialogButton(before?: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'DeckWerk Docs';
  button.setAttribute('aria-keyshortcuts', docsShortcut().keys);
  button.addEventListener('click', () => {
    before?.();
    openDocs();
  });
  return button;
}
