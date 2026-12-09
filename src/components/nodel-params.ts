import {
  getNodeParams,
  getNodeParamsSchema,
  saveNodeParams
} from '../api/nodel-host-client';
import type { NodelJsonSchema } from '../api/nodel-types';
import {
  beginParamsRestartWatch,
  type NodeRestartDetail,
  type NodeRestartRefreshContext,
  type NodeRestartRefreshResult,
  type ParamsRestartWatch
} from '../data/node-restart-source';
import { bootstrapJsViews, getJQuery } from '../jsviews/jsviews-runtime';
import { JsViewsLinkController } from '../jsviews/jsviews-link-controller';
import { ComponentLifecycle, type ConnectionScope } from '../utils/component-lifecycle';
import {
  createSchemaForm,
  findSchemaField,
  handleSchemaFormClick,
  handleSchemaFormInput,
  handleSchemaFormToggle,
  hydrateSchemaForm,
  registerSchemaFormTemplates,
  revealSchemaValidationIssues,
  serializeSchemaForm,
  type SchemaField,
  type SchemaFormModel,
  validateAndUpdateSchemaForm
} from '../schema/schema-form';
import { apiErrorMessage, isAbortError } from '../utils/errors';
import { captureFocusRestoration } from '../utils/focus-restoration';
import { isRecord } from '../utils/records';
import { renderComponentError } from '../utils/render-component-error';

interface ParamsViewModel {
  loading: boolean;
  error: string;
  saveError: string;
  saveMessage: string;
  saving: boolean;
  refreshing: boolean;
  refreshError: string;
  empty: boolean;
  schemaForm: SchemaFormModel | null;
}

interface PendingParamsReload {
  epoch: number;
  scope: ConnectionScope;
  watch: ParamsRestartWatch;
}

type ParamsRefreshFocus = { control: HTMLElement } & (
  | { selector: 'button[type="submit"]' | '[data-params-outcome]' }
  | { path: string; role: 'data-schema-presence' | 'data-schema-field-input' }
);

const template = `
  <div class="nodel-params" data-link="class{:loading ? 'nodel-params is-loading' : 'nodel-params'}">
    <form class="nodel-params-panel flex flex-col gap-3" data-params-form autocomplete="off" data-link="aria-busy{:refreshing ? 'true' : 'false'}">
      {^{if loading}}
        <div class="nodel-alert nodel-alert-md">Loading parameters...</div>
      {{else error}}
        <div class="nodel-alert nodel-alert-danger nodel-alert-md">{^{>error}}</div>
      {{else empty}}
        <div class="nodel-alert nodel-alert-md">No parameters.</div>
      {{else}}
        <fieldset class="min-w-0" data-link="disabled{:saving}">
          {^{if schemaForm}}
            {{include schemaForm tmpl="nodelSchemaForm"/}}
          {{/if}}
        </fieldset>
        <div class="flex min-w-0 flex-wrap items-center gap-3">
          <button type="submit" class="nodel-button nodel-button-primary" data-link="disabled{:!schemaForm} aria-disabled{:saving ? 'true' : null} aria-busy{:saving}">
            {^{if saving}}Saving...{{else}}Save{{/if}}
          </button>
          <span data-params-outcome role="status" aria-live="polite" aria-atomic="true" tabindex="-1" class="text-sm text-nodel-muted">{^{>saveMessage}}</span>
        </div>
        {^{if saveError}}
          <div class="nodel-alert nodel-alert-danger nodel-alert-sm">{^{>saveError}}</div>
        {{/if}}
      {{/if}}
      {^{if refreshError}}<div class="nodel-alert nodel-alert-danger nodel-alert-sm" role="alert">{^{>refreshError}}</div>{{/if}}
    </form>
  </div>
`;

function hasSchemaFields(schema: NodelJsonSchema | null | undefined) {
  return Boolean(schema && (Object.keys(schema).length === 0 || (schema.properties && Object.keys(schema.properties).length > 0)));
}

export class NodelParams extends HTMLElement {
  private abortController: AbortController | null = null;
  private lifecycle = new ComponentLifecycle();
  private linkController = new JsViewsLinkController(this);
  private linked = false;
  private saveMessageTimer: number | null = null;
  private editRevision = 0;
  private cleanRevision = 0;
  private saveEpoch = 0;
  private inFlightSaveEpoch: number | null = null;
  private pendingReload: PendingParamsReload | null = null;
  private restartStatusAnnounced: NodeRestartDetail | null = null;
  private refreshGeneration = 0;
  private refreshCommittingGeneration: number | null = null;
  private state: ParamsViewModel = {
    loading: true,
    error: '',
    saveError: '',
    saveMessage: '',
    saving: false,
    refreshing: false,
    refreshError: '',
    empty: false,
    schemaForm: null
  };

  connectedCallback() {
    const scope = this.lifecycle.connect();
    if (scope) {
      void scope.run(() => this.initialize(scope), (error) => this.renderInitializationError(error));
    }
  }

  disconnectedCallback() {
    if (this.linked) {
      this.setState({ loading: false, saving: false, refreshing: false });
    }
    this.refreshGeneration += 1;
    this.saveEpoch += 1;
    this.inFlightSaveEpoch = null;
    this.clearPendingReload();
    this.restartStatusAnnounced = null;
    this.lifecycle.disconnect();
    this.abortController?.abort();
    this.abortController = null;
    if (this.saveMessageTimer !== null) {
      window.clearTimeout(this.saveMessageTimer);
      this.saveMessageTimer = null;
    }
    this.linked = false;
  }

  refreshAfterRestart(context?: NodeRestartRefreshContext, restart?: NodeRestartDetail): Promise<NodeRestartRefreshResult> {
    const scope = this.lifecycle.current;
    return scope ? this.refreshParams(scope, context ? undefined : restart) : Promise.resolve({ status: 'aborted', detail: 'Parameters component is disconnected.' });
  }

  private async initialize(scope: ConnectionScope) {
    await bootstrapJsViews();
    if (!scope.isCurrent()) {
      return;
    }
    registerSchemaFormTemplates();
    const linked = await this.linkController.link(scope, template, this.state);
    if (!linked || !scope.isCurrent()) {
      return;
    }
    this.linked = true;
    scope.listen(this, 'submit', this.handleSubmit);
    scope.listen(this, 'input', this.handleInput);
    scope.listen(this, 'change', this.handleInput);
    scope.listen(this, 'click', this.handleClick);
    scope.listen(this, 'toggle', this.handleToggle, true);

    await this.loadParams(scope);
  }

  private async loadParams(scope: ConnectionScope): Promise<NodeRestartRefreshResult> {
    this.abortController?.abort();
    const controller = new AbortController();
    this.abortController = controller;
    const abort = () => controller.abort();
    scope.signal.addEventListener('abort', abort, { once: true });
    this.setState({
      loading: true,
      error: '',
      saveError: '',
      saveMessage: '',
      saving: false,
      refreshing: false,
      refreshError: '',
      empty: false,
      schemaForm: null
    });

    try {
      const [schema, params] = await Promise.all([
        getNodeParamsSchema({ signal: controller.signal }),
        getNodeParams({ signal: controller.signal })
      ]);
      if (!scope.isCurrent() || controller !== this.abortController) {
        return { status: 'superseded', detail: 'Parameters refresh was superseded.' };
      }

      if (!hasSchemaFields(schema)) {
        this.setState({
          loading: false,
          empty: true,
          schemaForm: null
        });
        this.editRevision = 0;
        this.cleanRevision = 0;
        return { status: 'verified' };
      }

      const schemaForm = createSchemaForm(schema);
      hydrateSchemaForm(schemaForm, params);
      this.setState({
        loading: false,
        empty: false,
        schemaForm
      });
      this.editRevision = 0;
      this.cleanRevision = 0;
      return { status: 'verified' };
    } catch (error) {
      if (!scope.isCurrent() || controller !== this.abortController) {
        return { status: 'superseded', detail: 'Parameters refresh was superseded.' };
      }
      if (isAbortError(error)) {
        return { status: 'aborted', detail: 'Parameters refresh was canceled.' };
      }
      const detail = apiErrorMessage(error, 'Failed to load parameters');
      this.setState({
        loading: false,
        error: detail,
        empty: false,
        schemaForm: null
      });
      return { status: 'failed', detail };
    } finally {
      scope.signal.removeEventListener('abort', abort);
      if (this.abortController === controller) {
        this.abortController = null;
      }
    }
  }

  private async refreshParams(scope: ConnectionScope, restart?: NodeRestartDetail): Promise<NodeRestartRefreshResult> {
    const generation = ++this.refreshGeneration;
    this.abortController?.abort();
    const controller = new AbortController();
    this.abortController = controller;
    const abort = () => controller.abort();
    scope.signal.addEventListener('abort', abort, { once: true });
    const revisionAtStart = this.editRevision;
    const saveEpochAtStart = this.saveEpoch;
    const pendingReloadAtStart = this.pendingReload;
    if (!restart || !pendingReloadAtStart?.watch.matches(restart)) this.clearPendingReload();
    let scroll: ScrollSnapshot | null = null;
    let focusRevision: FocusRevisionSnapshot | null = null;
    this.setState({ refreshing: true, refreshError: '' });

    const current = () => scope.isCurrent() && controller === this.abortController && generation === this.refreshGeneration;
    try {
      if (this.inFlightSaveEpoch !== null) {
        this.setState({ refreshing: false });
        return { status: 'dirty-preserved', detail: 'A parameter save was in progress during the restart refresh.' };
      }
      const [schema, params] = await Promise.all([
        getNodeParamsSchema({ signal: controller.signal }),
        getNodeParams({ signal: controller.signal })
      ]);
      if (!current()) return { status: 'superseded', detail: 'Parameters refresh was superseded.' };

      if (this.saveEpoch !== saveEpochAtStart || this.inFlightSaveEpoch !== null) {
        this.setState({ refreshing: false, refreshError: '' });
        return { status: 'dirty-preserved', detail: 'A parameter save overlapped the restart refresh; local values were preserved.' };
      }

      if (this.editRevision !== revisionAtStart || this.editRevision > this.cleanRevision) {
        this.setState({ refreshing: false, refreshError: '' });
        this.clearPendingReloadIf(pendingReloadAtStart);
        return { status: 'dirty-preserved', detail: 'Unsaved parameter edits were preserved.' };
      }

      const originalForm = this.state.schemaForm;
      const formElement = this.querySelector<HTMLFormElement>('[data-params-form]');
      const focus = this.captureRefreshFocus(formElement, originalForm);
      scroll = captureScroll(this);
      focusRevision = captureFocusRevision(this.ownerDocument);
      const openByPath = new Map<string, boolean>();
      for (const field of walkSchemaFields(originalForm?.fields ?? [])) openByPath.set(field.pointer, field.open);

      if (!hasSchemaFields(schema)) {
        this.setState({ loading: false, refreshing: false, empty: true, schemaForm: null, error: '', refreshError: '' });
        scroll.restore(!focusRevision.changed());
        this.completeRefreshReload(pendingReloadAtStart, scope, saveEpochAtStart, restart);
        return { status: 'verified' };
      }

      const schemaForm = createSchemaForm(schema, { idPrefix: `params-refresh-${generation}` });
      hydrateSchemaForm(schemaForm, params);
      for (const field of walkSchemaFields(schemaForm.fields)) {
        const open = openByPath.get(field.pointer);
        if (open !== undefined) field.open = open;
      }
      this.setState({ loading: false, refreshing: true, empty: false, error: '', refreshError: '', schemaForm });
      this.cleanRevision = this.editRevision;
      this.refreshCommittingGeneration = generation;
      try {
        if (!await this.linkController.link(scope, template, this.state) || !current()) {
          return { status: 'superseded', detail: 'Parameters refresh was superseded.' };
        }
      } finally {
        if (this.refreshCommittingGeneration === generation) this.refreshCommittingGeneration = null;
      }
      if (this.saveEpoch !== saveEpochAtStart || this.inFlightSaveEpoch !== null) {
        this.setState({ refreshing: false });
        return { status: 'dirty-preserved', detail: 'A parameter save overlapped the restart refresh; local values were preserved.' };
      }
      if (this.editRevision !== revisionAtStart || this.editRevision > this.cleanRevision) {
        this.setState({ refreshing: false });
        this.clearPendingReloadIf(pendingReloadAtStart);
        return { status: 'dirty-preserved', detail: 'Unsaved parameter edits were preserved.' };
      }
      this.setState({ refreshing: false });
      this.completeRefreshReload(pendingReloadAtStart, scope, saveEpochAtStart, restart);
      this.restoreRefreshPosition(focus, scroll, focusRevision);
      return { status: 'verified' };
    } catch (error) {
      if (!current()) return { status: 'superseded', detail: 'Parameters refresh was superseded.' };
      if (isAbortError(error)) return { status: 'aborted', detail: 'Parameters refresh was canceled.' };
      const detail = apiErrorMessage(error, 'Failed to load parameters');
      this.setState({ refreshing: false, refreshError: detail, error: '', loading: false });
      this.clearPendingReloadIf(pendingReloadAtStart);
      return { status: 'failed', detail };
    } finally {
      this.clearPendingReloadIf(pendingReloadAtStart);
      scroll?.dispose();
      focusRevision?.dispose();
      scope.signal.removeEventListener('abort', abort);
      if (this.abortController === controller) this.abortController = null;
    }
  }

  private captureRefreshFocus(form: HTMLFormElement | null, model: SchemaFormModel | null): ParamsRefreshFocus | null {
    const active = this.ownerDocument.activeElement;
    if (!form || !(active instanceof HTMLElement) || !form.contains(active)) return null;
    for (const selector of ['button[type="submit"]', '[data-params-outcome]'] as const) {
      if (active.matches(selector)) return { selector, control: active };
    }
    const role = active.hasAttribute('data-schema-presence') ? 'data-schema-presence'
      : active.hasAttribute('data-schema-field-input') ? 'data-schema-field-input' : null;
    if (!role) return null;
    const id = active.closest<HTMLElement>('[data-schema-field-id]')?.dataset.schemaFieldId;
    const field = id ? findSchemaField(model?.fields ?? [], id) : null;
    return field ? { path: field.pointer, role, control: active } : null;
  }

  private restoreRefreshPosition(focus: ParamsRefreshFocus | null, scroll: ScrollSnapshot, focusRevision: FocusRevisionSnapshot) {
    if (focus && !focus.control.isConnected && !focusRevision.changed() && this.ownerDocument.activeElement === this.ownerDocument.body) {
      const target = 'selector' in focus
        ? this.querySelector<HTMLElement>(`[data-params-form] ${focus.selector}`)
        : this.findRefreshFieldControl(focus.path, focus.role);
      target?.focus({ preventScroll: true });
    }
    scroll.restore(!focusRevision.changed());
  }

  private findRefreshFieldControl(path: string, role: 'data-schema-presence' | 'data-schema-field-input') {
    const field = walkSchemaFields(this.state.schemaForm?.fields ?? []).find((candidate) => candidate.pointer === path);
    const container = field && Array.from(this.querySelectorAll<HTMLElement>('[data-schema-field-id]'))
      .find((element) => element.dataset.schemaFieldId === field.id);
    return container && Array.from(container.querySelectorAll<HTMLElement>(`[${role}]`))
      .find((control) => control.closest('[data-schema-field-id]') === container);
  }

  private completeRefreshReload(association: PendingParamsReload | null, scope: ConnectionScope, epoch: number, restart: NodeRestartDetail | undefined) {
    if (!restart || !association || this.pendingReload !== association || association.scope !== scope || association.epoch !== epoch
      || epoch !== this.saveEpoch || !association.watch.matches(restart)) return;
    this.clearPendingReload();
    this.restartStatusAnnounced = restart;
    this.setState({ saveMessage: 'Saved · node reloaded' });
    this.armSaveMessageTimer();
  }

  private clearPendingReloadIf(association: PendingParamsReload | null) {
    if (association && this.pendingReload === association) this.clearPendingReload();
  }

  private clearPendingReload() {
    this.pendingReload?.watch.cancel();
    this.pendingReload = null;
  }

  /** Internal app hook: a separate successful write owns the next reload instead. */
  cancelPendingReload() {
    this.clearPendingReload();
  }

  consumeRestartStatusAnnouncement(restart?: NodeRestartDetail) {
    if (!restart || this.restartStatusAnnounced !== restart) return false;
    this.restartStatusAnnounced = null;
    return true;
  }

  private handleSubmit = (event: Event) => {
    const target = event.target;
    if (!(target instanceof HTMLFormElement) || !target.hasAttribute('data-params-form')) {
      return;
    }

    event.preventDefault();
    if (!this.state.schemaForm || this.state.saving || this.refreshCommittingGeneration === this.refreshGeneration || this.state.error || this.state.empty) {
      return;
    }

    if (validateAndUpdateSchemaForm(this.state.schemaForm).length > 0) {
      revealSchemaValidationIssues(this.state.schemaForm, this);
      return;
    }

    void this.saveParams(target);
  };

  private handleInput = (event: Event) => {
    this.clearSaveMessage();
    if (handleSchemaFormInput(event, this, (fieldId) => this.findField(fieldId))) this.markEdited();
  };

  private handleClick = (event: MouseEvent) => {
    if (handleSchemaFormClick(event, this, (fieldId) => this.findField(fieldId))) {
      this.clearSaveMessage();
      this.markEdited();
    }
  };

  private clearSaveMessage() {
    if (this.state.saveMessage) this.setState({ saveMessage: '' });
    if (this.saveMessageTimer !== null) {
      window.clearTimeout(this.saveMessageTimer);
      this.saveMessageTimer = null;
    }
  }

  private handleToggle = (event: Event) => {
    handleSchemaFormToggle(event, this, (fieldId) => this.findField(fieldId));
  }

  private markEdited() {
    this.editRevision += 1;
  }

  private findField(fieldId: string): SchemaField | null {
    return this.state.schemaForm ? findSchemaField(this.state.schemaForm.fields, fieldId) : null;
  }

  private async saveParams(form: HTMLFormElement) {
    const scope = this.lifecycle.current;
    if (!scope) {
      return;
    }
    const payload = serializeSchemaForm(this.state.schemaForm!);
    if (!isRecord(payload)) {
      this.setState({ saveError: 'The parameter values could not be serialized.' });
      return;
    }
    const restoreFocus = captureFocusRestoration(form, form.ownerDocument.activeElement);
    const saveRevision = this.editRevision;
    const saveEpoch = ++this.saveEpoch;
    this.inFlightSaveEpoch = saveEpoch;
    const watch = beginParamsRestartWatch(scope.signal);
    this.clearPendingReload();
    const pendingReload = watch ? { epoch: saveEpoch, scope, watch } : null;
    this.pendingReload = pendingReload;
    this.restartStatusAnnounced = null;
    this.setState({
      saving: true,
      saveError: '',
      saveMessage: ''
    });

    try {
      await saveNodeParams(payload, { signal: scope.signal });
      if (!scope.isCurrent()) {
        return;
      }
      this.setState({ saveMessage: 'Saved' });
      void watch?.commit();
      if (this.editRevision === saveRevision) this.cleanRevision = saveRevision;
      this.dispatchEvent(new CustomEvent('nodel-params-saved', {
        bubbles: true,
        detail: { payload }
      }));
      this.armSaveMessageTimer(scope);
    } catch (error) {
      this.clearPendingReloadIf(pendingReload);
      if (!scope.isCurrent()) {
        return;
      }
      const message = apiErrorMessage(error, 'Failed to save parameters');
      this.setState({ saveError: message });
      this.dispatchEvent(new CustomEvent('nodel-params-error', {
        bubbles: true,
        detail: { error: message, payload }
      }));
    } finally {
      if (this.inFlightSaveEpoch === saveEpoch) this.inFlightSaveEpoch = null;
      if (scope.isCurrent()) {
        this.setState({ saving: false });
        if (this.contains(form)) restoreFocus?.();
      }
    }
  }

  private armSaveMessageTimer(scope = this.lifecycle.current) {
    if (!scope) return;
    if (this.saveMessageTimer !== null) window.clearTimeout(this.saveMessageTimer);
    this.saveMessageTimer = scope.setTimeout(() => {
      this.setState({ saveMessage: '' });
      this.saveMessageTimer = null;
    }, 4000);
  }

  private renderInitializationError(error: unknown) {
    const message = apiErrorMessage(error, 'Failed to initialize parameters');
    if (this.linked) {
      this.setState({ loading: false, error: message });
    } else {
      this.dataset.state = 'error';
      renderComponentError(this, message);
    }
  }

  private setState(values: Partial<ParamsViewModel>) {
    getJQuery().observable(this.state).setProperty(values);
  }
}

interface ScrollSnapshot {
  restore(allowRestore?: boolean): void;
  dispose(): void;
}

interface FocusRevisionSnapshot {
  changed(): boolean;
  dispose(): void;
}

function captureFocusRevision(doc: Document): FocusRevisionSnapshot {
  let revision = 0;
  const onFocus = () => { revision += 1; };
  doc.addEventListener('focusin', onFocus, true);
  const snapshot = revision;
  return {
    changed: () => revision !== snapshot,
    dispose: () => doc.removeEventListener('focusin', onFocus, true)
  };
}

function captureScroll(root: HTMLElement): ScrollSnapshot {
  const view = root.ownerDocument.defaultView;
  const doc = root.ownerDocument;
  const x = view?.scrollX ?? 0;
  const y = view?.scrollY ?? 0;
  let operatorMoved = false;
  const onUserInput = () => { operatorMoved = true; };
  const onKeyDown = (event: KeyboardEvent) => {
    if (['ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'End', 'Home', 'PageDown', 'PageUp', ' '].includes(event.key)) onUserInput();
  };
  view?.addEventListener('wheel', onUserInput, { passive: true });
  view?.addEventListener('touchmove', onUserInput, { passive: true });
  view?.addEventListener('pointerdown', onUserInput, { passive: true });
  doc.addEventListener('keydown', onKeyDown, true);
  const ancestors: HTMLElement[] = [];
  let ancestor = root.parentElement;
  while (ancestor) {
    ancestors.push(ancestor);
    ancestor = ancestor.parentElement;
  }
  const elements = [...ancestors, root, ...Array.from(root.querySelectorAll<HTMLElement>('*'))]
    .map((element) => ({ element, top: element.scrollTop, left: element.scrollLeft }));
  return {
    restore(allowRestore = true) {
      if (!allowRestore || operatorMoved) return;
      if (view && (view.scrollX !== x || view.scrollY !== y)) view.scrollTo({ left: x, top: y, behavior: 'instant' as ScrollBehavior });
      for (const entry of elements) {
        if (entry.element.isConnected) {
          entry.element.scrollTop = entry.top;
          entry.element.scrollLeft = entry.left;
        }
      }
    },
    dispose() {
      view?.removeEventListener('wheel', onUserInput);
      view?.removeEventListener('touchmove', onUserInput);
      view?.removeEventListener('pointerdown', onUserInput);
      doc.removeEventListener('keydown', onKeyDown, true);
    }
  };
}

function walkSchemaFields(fields: readonly SchemaField[]): SchemaField[] {
  const result: SchemaField[] = [];
  const visit = (field: SchemaField) => {
    result.push(field);
    field.children.forEach(visit);
    field.mapEntries.forEach((entry) => visit(entry.field));
    field.entries.forEach((entry) => {
      entry.fields.forEach(visit);
      if (entry.valueField) visit(entry.valueField);
    });
  };
  fields.forEach(visit);
  return result;
}

if (!customElements.get('nodel-params')) {
  customElements.define('nodel-params', NodelParams);
}
