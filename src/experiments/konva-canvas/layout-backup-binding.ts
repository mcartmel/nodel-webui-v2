import './portable-layout-controls.css';
import { createPortableLayoutControls } from './portable-layout-controls';
import type { PortableLayoutControlHost } from './portable-layout-controls';

/** Attach backup controls in a disposable root without coupling renderer or experiment markup to them. */
export function bindLayoutBackup(controller: PortableLayoutControlHost): () => void {
  const root = document.createElement('details');
  root.dataset.topologyLayoutBackupRoot = 'true';
  root.className = 'topology-layout-backup-root';
  const summary = document.createElement('summary');
  summary.textContent = 'Layout backup';
  const panel = document.createElement('div');
  panel.className = 'topology-layout-backup-panel';
  root.append(summary, panel);
  const mount = document.querySelector<HTMLElement>('.view-controls') ?? document.body;
  mount.append(root);
  const controls = createPortableLayoutControls(panel, {
    ...controller,
    sourcePage: window.location.pathname
  });
  return () => {
    controls.dispose();
    root.remove();
  };
}
