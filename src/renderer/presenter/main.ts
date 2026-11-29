import '../player/player.css';
import '../appChrome.css';
import './presenter.css';
import '../lightTheme.css';
import { applyUiTheme } from '../uiTheme.js';
import type { DeckSession } from '@shared/ipc.js';
import { bindSpeakerKeys, createSpeakerView } from './speakerView.js';
import { installWindowApiPosterProvider } from '../player/previewPosterProvider.js';
import { createPhoneRemoteControl } from './phoneRemoteDialog.js';

applyUiTheme();

// Thumbnails in Speaker View take their frames from the main process, so this
// window never opens a video pipeline for a preview (see posterCache.ts).
installWindowApiPosterProvider();

/**
 * The desktop Speaker View window. The view itself is shared with the browser
 * collaboration client; this file is only the Electron transport for it.
 */

const phoneRemote = createPhoneRemoteControl(() => window.api.startPhoneRemote());
window.api.onPhoneRemoteClients((count) => phoneRemote.setClients(count));

const view = createSpeakerView({
  host: document.getElementById('root')!,
  resolveSrc: (src) => window.api.assetUrl(src),
  onCommand: (command) => window.api.sendPresentCommand(command),
  onNotesChange: (slideId, notes) => window.api.editPresentNotes(slideId, notes),
  extraActions: [phoneRemote.button],
});

async function load(session: DeckSession): Promise<void> {
  view.setTheme(await window.api.loadTheme());
  view.setDeck(session.deck);
}

window.api.onDeckState((session) => void load(session));
window.api.onPresentState((state) => view.setState(state));
window.addEventListener('resize', () => view.refresh());
bindSpeakerKeys(window, (command) => window.api.sendPresentCommand(command), view);
window.addEventListener('keydown', (event) => {
  if ((event.key === 'p' || event.key === 'P') && !event.metaKey && !event.ctrlKey && !event.altKey
    && !(event.target instanceof HTMLTextAreaElement)) {
    phoneRemote.button.click();
  }
});

void window.api.getDeck().then((session) => session && load(session));
