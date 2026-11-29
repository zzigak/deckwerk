import '../player/player.css';
import '../appChrome.css';
import '../presenter/presenter.css';
import '../collab/remote.css';
import '../lightTheme.css';
import './phone.css';
import { applyUiTheme } from '../uiTheme.js';
import type { PresentationCommand } from '@shared/ipc.js';
import type { DesktopToPhone, PhoneToDesktop } from '@shared/phoneRemote.js';
import { createSpeakerView } from '../presenter/speakerView.js';
import { bindSwipe } from '../collab/remoteControl.js';
import { setPreviewPosterProvider } from '../player/previewPosterProvider.js';

/**
 * The phone page of the desktop app's remote (src/main/phoneRemote.ts).
 *
 * The desktop serves this page under a secret token; everything it fetches —
 * the deck's files, poster frames, the socket — lives under the same token,
 * so every URL here is relative to the page. What the phone shows is the
 * shared Speaker View in the remote layout the collaboration client uses on
 * phones; what it sends is the Speaker View's own clicks.
 */

applyUiTheme();

const token = location.pathname.split('/').filter(Boolean)[0] ?? '';
const base = `/${token}/`;
const deckUrl = (src: string): string =>
  `${base}deck/${src.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/')}`;

// Video previews: a frame the desktop cuts with ffmpeg, never the clip itself.
// A phone that loads the next slide's video to paint a thumbnail holds up the
// clicks behind it.
setPreviewPosterProvider(async (resolvedSrc, time) => {
  const path = decodeURIComponent(new URL(resolvedSrc, location.href).pathname);
  const marker = `${base}deck/`;
  if (!path.startsWith(marker)) return null;
  const url = `${base}poster?src=${encodeURIComponent(path.slice(marker.length))}&time=${time}`;
  try {
    return (await fetch(url, { method: 'HEAD' })).ok ? url : null;
  } catch {
    return null;
  }
});

const status = document.querySelector<HTMLElement>('.phone-remote-status')!;
const showStatus = (text: string | null): void => {
  status.hidden = text === null;
  status.textContent = text ?? '';
};

let socket: WebSocket | null = null;
let ended = false;
let retry = 500;

function send(command: PresentationCommand): void {
  if (command.type === 'exit' || command.type === 'swapDisplays') return;
  if (socket?.readyState !== WebSocket.OPEN) return;
  const message: PhoneToDesktop = { kind: 'command', command };
  socket.send(JSON.stringify(message));
  // A buzz confirms the press before the slide across the room moves.
  navigator.vibrate?.(12);
}

const host = document.getElementById('root')!;
const view = createSpeakerView({
  host,
  resolveSrc: deckUrl,
  onCommand: send,
  canSwapDisplays: false,
  endLabel: 'Close',
});
// "Close" here leaves the remote; it never ends the show on the laptop.
host.querySelector<HTMLButtonElement>('.speaker-end')?.addEventListener('click', (event) => {
  event.stopImmediatePropagation();
  ended = true;
  socket?.close();
  showStatus('Remote closed. Reload the page to use it again.');
}, true);
bindSwipe(host.querySelector<HTMLElement>('.speaker-current') ?? host, (type) => send({ type }));
// Notes are read here, edited on the laptop.
const notesBox = host.querySelector<HTMLTextAreaElement>('.speaker-notes');
if (notesBox) notesBox.readOnly = true;
window.addEventListener('resize', () => view.refresh());

function connect(): void {
  const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${base}ws`;
  const ws = new WebSocket(url);
  socket = ws;
  ws.addEventListener('open', () => {
    retry = 500;
    showStatus(null);
  });
  ws.addEventListener('message', (event) => {
    let message: DesktopToPhone;
    try {
      message = JSON.parse(String(event.data)) as DesktopToPhone;
    } catch {
      return;
    }
    if (message.kind === 'deck') view.setDeck(message.deck);
    else if (message.kind === 'theme') view.setTheme(message.css);
    else if (message.kind === 'state') view.setState(message.state);
    else if (message.kind === 'ended') {
      ended = true;
      showStatus('The presentation ended.');
    }
  });
  ws.addEventListener('close', () => {
    if (socket !== ws || ended) return;
    showStatus('Reconnecting to the laptop…');
    setTimeout(connect, retry);
    retry = Math.min(retry * 2, 5000);
  });
}
connect();

// A phone that dims and locks mid-talk is a remote that stopped working. The
// browser grants the lock only to secure pages, so on a plain LAN address this
// may do nothing; the screen then follows the phone's own auto-lock setting.
async function holdScreenAwake(): Promise<void> {
  const lock = (navigator as Navigator & {
    wakeLock?: { request: (type: 'screen') => Promise<unknown> };
  }).wakeLock;
  try {
    await lock?.request('screen');
  } catch {
    // Refused: insecure origin or battery saver.
  }
}
void holdScreenAwake();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    void holdScreenAwake();
    if (!ended && socket?.readyState !== WebSocket.OPEN) connect();
  }
});
