import type { PhoneRemoteInfo } from '@shared/ipc.js';

/**
 * Speaker View's "Phone remote" control in the desktop app: starts the
 * presentation's phone remote (src/main/phoneRemote.ts) and shows the QR code
 * and address a phone on the same network opens to get it.
 */

export interface PhoneRemoteControl {
  button: HTMLButtonElement;
  setClients(count: number): void;
}

export function createPhoneRemoteControl(start: () => Promise<PhoneRemoteInfo>): PhoneRemoteControl {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'speaker-phone-remote';
  button.textContent = 'Phone remote';
  button.title = 'Step through the slides from your phone (P)';
  let clients = 0;
  let dialog: { overlay: HTMLElement; count: HTMLElement } | null = null;

  const label = (): string => {
    if (clients === 0) return 'No phone connected yet.';
    return clients === 1 ? 'A phone is connected.' : `${clients} phones are connected.`;
  };

  const close = (): void => {
    dialog?.overlay.remove();
    dialog = null;
    button.focus();
  };

  const open = async (): Promise<void> => {
    if (dialog) return close();
    let info: PhoneRemoteInfo;
    try {
      info = await start();
    } catch (error) {
      button.textContent = 'Phone remote unavailable';
      button.title = error instanceof Error ? error.message : String(error);
      return;
    }
    clients = info.clients;
    const overlay = document.createElement('div');
    overlay.className = 'workflow-overlay phone-remote-overlay';
    const box = document.createElement('section');
    box.className = 'workflow-dialog phone-remote-dialog';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-label', 'Phone remote');

    const title = document.createElement('h2');
    title.textContent = 'Phone remote';
    const lead = document.createElement('p');
    lead.textContent = 'Scan with the phone’s camera, or open the address in its browser. '
      + 'The phone has to be on the same Wi-Fi or tailnet as this computer.';
    const qr = document.createElement('div');
    qr.className = 'phone-remote-qr';
    if (info.qrSvg) qr.innerHTML = info.qrSvg;
    const urls = document.createElement('ul');
    urls.className = 'phone-remote-urls';
    if (info.urls.length === 0) {
      const li = document.createElement('li');
      li.textContent = 'This computer is not on a network a phone can reach.';
      urls.append(li);
    }
    for (const url of info.urls) {
      const li = document.createElement('li');
      li.textContent = url;
      urls.append(li);
    }
    const count = document.createElement('p');
    count.className = 'phone-remote-count';
    count.textContent = label();
    const actions = document.createElement('div');
    actions.className = 'workflow-actions';
    const done = document.createElement('button');
    done.type = 'button';
    done.className = 'primary';
    done.textContent = 'Done';
    done.addEventListener('click', close);
    actions.append(done);

    box.append(title, lead, qr, urls, count, actions);
    overlay.append(box);
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) close();
    });
    // Keys here belong to the dialog: an arrow must not move the show behind it.
    box.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Escape') close();
    });
    document.body.append(overlay);
    dialog = { overlay, count };
    done.focus();
  };

  for (const type of ['pointerdown', 'dblclick'] as const) button.addEventListener(type, (event) => event.stopPropagation());
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    void open();
  });

  return {
    button,
    setClients(count: number): void {
      clients = count;
      button.textContent = count > 0 ? `Phone remote · ${count}` : 'Phone remote';
      if (dialog) dialog.count.textContent = label();
    },
  };
}
