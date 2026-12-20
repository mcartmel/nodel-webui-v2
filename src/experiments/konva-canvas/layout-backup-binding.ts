import './portable-layout-controls.css';
import { createPortableLayoutControls } from './portable-layout-controls';
import type { PortableLayoutControlHost } from './portable-layout-controls';

/** Attach backup controls in a disposable root without coupling renderer or experiment markup to them. */
export function bindLayoutBackup(controller: PortableLayoutControlHost, canvas: ParentNode = document): () => void {
  const root = document.createElement('div');
  root.dataset.topologyLayoutBackupRoot = 'true';
  root.className = 'topology-layout-backup-root';
  const group = canvas.querySelector<HTMLElement>('[data-device-map]');
  if (group) group.hidden = false;
  const mount = canvas.querySelector<HTMLElement>('[data-backup-slot]') ?? canvas.querySelector('.view-controls') ?? canvas;
  mount.append(root);
  const controls = createPortableLayoutControls(root, controller);
  return () => {
    controls.dispose();
    root.remove();
  };
}
