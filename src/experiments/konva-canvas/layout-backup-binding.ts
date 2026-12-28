import './portable-layout-controls.css';
import { createPortableLayoutControls } from './portable-layout-controls';
import type { PortableLayoutControlHost } from './portable-layout-controls';

/** The active preview session owns this dialog and its file input together. */
export function bindLayoutBackup(controller: PortableLayoutControlHost, canvas: HTMLElement): () => void {
  const trigger = canvas.querySelector<HTMLButtonElement>('[data-layout-actions] [data-layout-files]');
  const more = canvas.querySelector<HTMLButtonElement>('[data-more-tools]');
  if (!trigger || !more) return () => {};
  const doc = canvas.ownerDocument;
  const dialog = doc.createElement('dialog');
  dialog.dataset.topologyLayoutBackupRoot = '';
  dialog.className = 'portable-layout-dialog';
  dialog.setAttribute('aria-label', 'Import / export layout');
  const title = doc.createElement('h2');
  title.tabIndex = -1;
  title.autofocus = true;
  title.textContent = 'Import / export layout';
  const body = doc.createElement('div');
  body.className = 'portable-layout-body';
  const footer = doc.createElement('div');
  footer.className = 'portable-layout-footer';
  const closeButton = doc.createElement('button');
  closeButton.type = 'button';
  closeButton.className = 'nodel-button nodel-button-ghost';
  closeButton.textContent = 'Close';
  const controls = createPortableLayoutControls(body, controller, {
    isOpen: () => dialog.open,
    applying: busy => { closeButton.disabled = busy; },
    statusMount: footer
  });
  footer.append(closeButton);
  dialog.append(title, body, footer);
  canvas.append(dialog);
  trigger.hidden = false;

  const lifetime = new AbortController();
  const { signal } = lifetime;
  const close = () => {
    if (!dialog.open || closeButton.disabled) return;
    controls.reset();
    dialog.close();
  };
  trigger.addEventListener('click', () => {
    if (trigger.hidden || closeButton.disabled || canvas.querySelector('dialog[open]')) return;
    controls.reset();
    dialog.showModal();
    body.scrollTop = 0;
    title.focus({ preventScroll: true });
  }, { signal });
  closeButton.addEventListener('click', close, { signal });
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    close();
  }, { signal });
  dialog.addEventListener('close', () => {
    // Native close events are queued. An earlier close must not reset a reopened dialog.
    if (dialog.open) return;
    controls.reset();
    // The native dialog usually restores More itself. Do not take focus back
    // from a control the operator reached between close() and this event.
    const focused = doc.activeElement;
    if (more.isConnected && (!focused || focused === doc.body || dialog.contains(focused)) && !canvas.querySelector('dialog[open]')) {
      more.focus({ preventScroll: true });
    }
  }, { signal });

  return () => {
    lifetime.abort();
    trigger.hidden = true;
    // Disposal is not a user dismissal: retire callbacks even if Apply owns
    // a renderer lease, and close the native modal before detaching it.
    controls.dispose();
    if (dialog.open) dialog.close();
    dialog.remove();
  };
}
