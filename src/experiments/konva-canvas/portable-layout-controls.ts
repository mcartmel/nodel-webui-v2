import { decodePortableLayout, encodePortableLayoutAsync, PORTABLE_LAYOUT_MAX_BYTES } from './portable-layout-codec';
import type { LayoutArea } from './layout-area';
import type { RememberedLayout } from './remembered-map-model';
import type { RememberedCommit, RememberedLayoutExport } from './remembered-map-store';

export interface PortableLayoutSnapshot {
  /** Authoritative in-memory layout, including unflushed/pending positions; never storage-only. */
  readonly layout: RememberedLayout;
  readonly revision: number;
  readonly durable: boolean;
  readonly graphRevision?: number;
}

export interface PortableLayoutControlHost {
  snapshot(): PortableLayoutSnapshot;
  /** Atomically merge file rows at the expected revisions, then publish after success. Omitted areas are retained. */
  apply(expectedRevision: number, imported: RememberedLayout, graphRevision?: number): Promise<RememberedCommit>;
  /** Optional export-only durable reread for recovery after storage rollback; must not write or discover. */
  exportLayout?(): Promise<RememberedLayoutExport | undefined>;
  readonly currentViewPrimary?: boolean;
  currentViewAvailable?(): boolean;
  readonly sourcePage: string;
}

export interface PortableLayoutControls { dispose(): void }

const element = <K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, text: string) => {
  const node = doc.createElement(tag);
  node.textContent = text;
  return node;
};

function areaConflict(doc: Document, current: LayoutArea, incoming: LayoutArea): HTMLLIElement | undefined {
  const changes = [];
  if (current.label !== incoming.label) changes.push('label');
  if (current.colour !== incoming.colour) changes.push('colour');
  if (current.x !== incoming.x || current.y !== incoming.y) changes.push('position');
  if (current.width !== incoming.width || current.height !== incoming.height) changes.push('size');
  if (!changes.length) return;
  const item = element(doc, 'li', '');
  item.append(element(doc, 'bdi', current.label));
  if (current.label !== incoming.label) item.append(' → ', element(doc, 'bdi', incoming.label));
  item.append(` (ID ${incoming.id}; ${changes.join(', ')}).`);
  return item;
}

function download(raw: string, doc: Document, win: Window, filename: string): void {
  const blob = new Blob([raw], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = doc.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.hidden = true;
  doc.body.append(anchor);
  anchor.click();
  anchor.remove();
  win.setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** Accessible import/export panel. File contents are parsed as inert JSON; no field is treated as a URL. */
export function createPortableLayoutControls(root: HTMLElement, host: PortableLayoutControlHost): PortableLayoutControls {
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  if (!win) throw new Error('Portable layout controls require a window');
  const section = element(doc, 'section', '');
  section.className = 'portable-layout-controls';
  section.setAttribute('aria-label', 'Portable layout backup');
  const help = element(doc, 'p', 'Backups may be sensitive. They include positions, sizes and any retained legacy connection hints with SHA-256 identity fingerprints, but no raw binding names, addresses, credentials, activity or history. Legacy hints do not affect wires. Fingerprints are not anonymisation or authentication.');
  if (host.exportLayout) help.append(' The saved device layout and this tab’s current view are separate backups. The current view includes settled tab edits that may not be on disk yet.');
  const savedPrimary = !!host.exportLayout && !host.currentViewPrimary;
  const exportButton = element(doc, 'button', savedPrimary ? 'Export saved device layout' : 'Export layout');
  exportButton.type = 'button';
  const viewExport = element(doc, 'button', savedPrimary ? 'Export current view only' : 'Export saved device layout');
  viewExport.type = 'button';
  viewExport.hidden = !host.exportLayout;
  const fileLabel = element(doc, 'label', 'Import layout file');
  const file = doc.createElement('input');
  file.type = 'file';
  file.accept = '.json,application/json';
  fileLabel.append(file);
  const status = element(doc, 'p', '');
  status.className = 'portable-layout-status';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  status.setAttribute('aria-atomic', 'true');
  const preview = element(doc, 'div', '');
  preview.hidden = true;
  preview.setAttribute('aria-label', 'Layout merge preview');
  preview.setAttribute('role', 'region');
  const summary = element(doc, 'p', '');
  summary.tabIndex = -1;
  const sourceWarning = element(doc, 'p', '');
  const storageWarning = element(doc, 'p', '');
  const areaSummary = element(doc, 'p', '');
  areaSummary.hidden = true;
  const conflictWarning = element(doc, 'p', 'Apply merge will replace these areas with the versions in the file:');
  conflictWarning.hidden = true;
  const areaConflicts = element(doc, 'ul', '');
  areaConflicts.className = 'portable-layout-area-conflicts';
  areaConflicts.setAttribute('aria-label', 'Area conflicts');
  areaConflicts.tabIndex = 0;
  areaConflicts.hidden = true;
  const beforeApply = element(doc, 'button', savedPrimary ? 'Export saved device layout before applying' : 'Export current layout before applying');
  beforeApply.type = 'button';
  const apply = element(doc, 'button', 'Apply merge');
  apply.type = 'button';
  const cancel = element(doc, 'button', 'Cancel import');
  cancel.type = 'button';
  const actions = element(doc, 'div', '');
  actions.append(beforeApply, apply, cancel);
  preview.append(summary, areaSummary, conflictWarning, areaConflicts, sourceWarning, storageWarning, actions);
  const privacy = element(doc, 'button', 'About backup contents');
  privacy.type = 'button';
  privacy.className = 'nodel-menu-item';
  help.hidden = true;
  privacy.setAttribute('aria-expanded', 'false');
  privacy.addEventListener('click', () => {
    help.hidden = !help.hidden;
    privacy.setAttribute('aria-expanded', String(!help.hidden));
  });
  exportButton.className = viewExport.className = 'nodel-menu-item';
  const areaPrivacy = element(doc, 'p', 'Area labels may contain site information. Review them before sharing. Backups with areas use version 3, which older clients cannot open.');
  section.append(exportButton, viewExport, areaPrivacy, fileLabel, preview, privacy, help);
  root.append(section);
  const statusMount = root.closest<HTMLElement>('.view-controls') ?? root;
  statusMount.append(status);
  const clearImportError = () => {
    if (status.textContent?.startsWith('Import rejected:')) showError('');
  };
  const retryClick = (event: Event) => {
    if (event.target instanceof Element && event.target.closest('[data-clear-slot] button')?.textContent?.trim() === 'Retry saving device map') clearImportError();
  };
  statusMount.addEventListener('click', retryClick);

  let staged: { layout: RememberedLayout; revision: number; graphRevision?: number } | undefined;
  let disposed = false;
  let applying = false;
  let fileGeneration = 0;
  let exportGeneration = 0;
  let applyGeneration = 0;
  const showError = (message: string) => { status.textContent = message; };
  const clearAreaPreview = () => {
    areaSummary.textContent = '';
    areaSummary.hidden = conflictWarning.hidden = areaConflicts.hidden = true;
    areaConflicts.replaceChildren();
  };
  const isFileReadCurrent = (generation: number) => !disposed && !applying && generation === fileGeneration;
  const isExportCurrent = (generation: number) => !disposed && !applying && generation === exportGeneration;
  const exportCurrent = async (saved: boolean) => {
    if (applying) return;
    if (!saved && host.currentViewAvailable?.() === false) { showError('Finish the current gesture or save before exporting the current view.'); return; }
    const generation = ++exportGeneration;
    exportButton.disabled = true;
    beforeApply.disabled = true;
    viewExport.disabled = true;
    showError('Preparing layout export…');
    try {
      const current: RememberedLayoutExport | undefined = saved && host.exportLayout ? await host.exportLayout() : host.snapshot().layout;
      if (!isExportCurrent(generation)) return;
      if (!current) {
        showError('No saved device layout for this page. Use Export current view only for this tab’s layout.');
        return;
      }
      const raw = await encodePortableLayoutAsync(current, host.sourcePage);
      if (!isExportCurrent(generation)) return;
      const partial = saved && current.partialRecovery === 'invalid-areas';
      download(raw, doc, win, partial ? 'topology-layout-partial-recovery.json' : 'topology-layout.json');
      showError(partial ? 'Partial recovery layout downloaded. Unreadable saved area data was omitted. Saved data was not changed.'
        : !saved && host.exportLayout ? 'Current-view-only layout exported.' : 'Layout export downloaded.');
    } catch (error) {
      if (isExportCurrent(generation)) {
        showError(error instanceof RangeError
          ? 'Export exceeds the portable layout limits; no file was created.'
          : saved ? 'Durable layout could not be read. You can still export the current view.' : 'Unable to export the current view.');
      }
    } finally {
      if (isExportCurrent(generation)) {
        exportButton.disabled = false;
        beforeApply.disabled = false;
        viewExport.disabled = false;
      }
    }
  };
  const dismiss = (message = 'Import cancelled.') => {
    ++fileGeneration;
    ++exportGeneration;
    ++applyGeneration;
    staged = undefined;
    preview.hidden = true;
    clearAreaPreview();
    file.value = '';
    apply.disabled = false;
    cancel.disabled = false;
    if (!applying) {
      exportButton.disabled = false;
      beforeApply.disabled = false;
      viewExport.disabled = false;
    }
    showError(message);
    file.focus();
  };
  exportButton.addEventListener('click', () => { void exportCurrent(savedPrimary); });
  beforeApply.addEventListener('click', () => { void exportCurrent(savedPrimary); });
  viewExport.addEventListener('click', () => { void exportCurrent(!savedPrimary); });
  cancel.addEventListener('click', () => dismiss());
  file.addEventListener('change', () => {
    if (applying || disposed) return;
    const generation = ++fileGeneration;
    ++exportGeneration;
    staged = undefined;
    exportButton.disabled = false;
    beforeApply.disabled = false;
    viewExport.disabled = false;
    preview.hidden = false;
    clearImportError();
    summary.textContent = 'Reading selected layout file…';
    sourceWarning.textContent = '';
    storageWarning.textContent = '';
    clearAreaPreview();
    apply.disabled = true;
    showError('Reading layout file. Nothing has changed.');
    const selected = file.files?.[0];
    if (!selected) {
      dismiss('No layout file selected.');
      return;
    }
    if (selected.size > PORTABLE_LAYOUT_MAX_BYTES) {
      dismiss('Import rejected: file exceeds the size limit.');
      return;
    }
    void selected.text().then(raw => {
      if (!isFileReadCurrent(generation)) return;
      const result = decodePortableLayout(raw);
      if (!result.ok) {
        dismiss(`Import rejected: ${result.error.replaceAll('-', ' ')}.`);
        return;
      }
      const baseline = host.snapshot();
      if (!Number.isSafeInteger(baseline.revision) || baseline.revision < 0) {
        dismiss('Import preview unavailable: remembered layout revision is not ready.');
        return;
      }
      let matching = 0;
      let conflicts = 0;
      let pinsChanged = 0;
      let unmatched = 0;
      for (const [key, incoming] of result.layout.cards) {
        const current = baseline.layout.cards.get(key);
        if (!current) ++unmatched;
        else {
          ++matching;
          if (current.x !== incoming.x || current.y !== incoming.y || current.pinned !== incoming.pinned) ++conflicts;
          if (current.pinned !== incoming.pinned) ++pinsChanged;
        }
      }
      const routeCount = result.layout.pendingRoutes?.size ?? 0;
      const representationCount = result.layout.pendingRepresentations?.size ?? 0;
      staged = { layout: result.layout, revision: baseline.revision, ...(baseline.graphRevision === undefined ? {} : { graphRevision: baseline.graphRevision }) };
      const sizes = result.layout.sizes?.size ?? 0;
      summary.textContent = `Version ${result.version ?? 2} backup: ${matching} matching placement${matching === 1 ? '' : 's'}; ${conflicts} changed placement${conflicts === 1 ? '' : 's'}; ${pinsChanged} pin change${pinsChanged === 1 ? '' : 's'}; ${unmatched} unmatched placement${unmatched === 1 ? '' : 's'} will wait for discovery; ${sizes} manual size overrides. Unrelated current layout is retained.`;
      if (routeCount || representationCount) summary.textContent += ` Legacy connection hints are kept for backup only (${routeCount} route hints, ${representationCount} representation hints).`;
      if (result.wireStyle) summary.textContent += ' The legacy wire style in this file is ignored.';
      if (result.version || baseline.layout.areas?.size) {
        let additions = 0, updates = 0, unchanged = 0;
        for (const [id, incoming] of result.layout.areas ?? []) {
          const current = baseline.layout.areas?.get(id);
          if (!current) ++additions;
          else {
            const conflict = areaConflict(doc, current, incoming);
            if (conflict) { ++updates; areaConflicts.append(conflict); }
            else ++unchanged;
          }
        }
        areaSummary.textContent = `Areas: ${additions} to add; ${updates} to update; ${unchanged} unchanged. Existing areas not listed in the file will stay.`;
        areaSummary.hidden = false;
        conflictWarning.hidden = areaConflicts.hidden = updates === 0;
      }
      sourceWarning.textContent = result.sourcePage && result.sourcePage !== host.sourcePage
        ? `This file names a different source page (${result.sourcePage}). Positions match only by canonical logical identity; no network address or page from the file will be opened.`
        : '';
      storageWarning.textContent = baseline.durable
        ? (result.layout.camera ? 'The imported camera will be restored only after Apply.' : 'The current camera will be retained; this file has no camera.')
        : 'Persistent storage is unavailable. Export remains available, but import cannot be applied transactionally.';
      apply.disabled = !baseline.durable;
      preview.hidden = false;
      showError('Review the merge preview. Nothing has changed yet.');
      summary.focus();
    }).catch(() => { if (isFileReadCurrent(generation)) dismiss('Import rejected: the file could not be read.'); });
  });
  apply.addEventListener('click', () => {
    const current = staged;
    if (!current || apply.disabled || applying) return;
    ++fileGeneration;
    ++exportGeneration;
    const generation = ++applyGeneration;
    applying = true;
    file.disabled = true;
    exportButton.disabled = true;
    beforeApply.disabled = true;
    viewExport.disabled = true;
    apply.disabled = true;
    cancel.disabled = true;
    showError('Applying layout merge…');
    const saving = current.graphRevision === undefined ? host.apply(current.revision, current.layout) : host.apply(current.revision, current.layout, current.graphRevision);
    void saving.then(result => {
      if (disposed || generation !== applyGeneration) return;
      if (result.status === 'committed') dismiss('Layout merge applied.');
      else if (result.status === 'conflict') dismiss('Layout changed in another tab. Reload the map and preview this file again; no import was applied.');
      else if (result.status === 'obsolete') dismiss('Layout changed while the preview was open. Nothing was applied; preview the file again.');
      else if (result.status === 'failed' && result.warning.section === 'areas' && result.warning.code === 'limit') dismiss('The merged layout exceeds the area limit. Nothing was applied.');
      else dismiss('Layout merge failed. The previous layout remains intact.');
    }).catch(() => { if (!disposed && generation === applyGeneration) dismiss('Layout merge failed. The previous layout remains intact.'); })
      .finally(() => {
        if (disposed) return;
        applying = false;
        file.disabled = false;
        exportButton.disabled = false;
        beforeApply.disabled = false;
        viewExport.disabled = false;
        apply.disabled = !staged;
        cancel.disabled = false;
      });
  });

  return { dispose() { disposed = true; ++fileGeneration; ++exportGeneration; ++applyGeneration; staged = undefined; statusMount.removeEventListener('click', retryClick); section.remove(); status.remove(); } };
}
