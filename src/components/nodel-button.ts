import { hasActionPhase, parseActionBindings, type ActionBinding } from '../data/action-bindings';
import {
  actionErrorMessage,
  actionName,
  buildActionPayload,
  ControlActionController,
  type ControlActionScope,
  dispatchControlActionError,
  executeActionPhases
} from '../data/control-actions';
import { confirmRequestFromAttributes, requestConfirm, shouldConfirm } from '../data/confirm';
import { createSignalBindingController } from '../data/signal-bindings';
import { truthy } from '../utils/control-values';
import { nodelButtonArgTypes, nodelButtonLayouts, nodelButtonSizes, nodelButtonTones, nodelButtonVariants } from '../component-values/nodel-button';

type NodelButtonVariant = (typeof nodelButtonVariants)[number];
type NodelButtonArgType = (typeof nodelButtonArgTypes)[number];
type NodelButtonLayout = (typeof nodelButtonLayouts)[number];
type NodelButtonSize = (typeof nodelButtonSizes)[number];
const aggregatedTrue = '__nodel_aggregate_true__';
const aggregatedFalse = '__nodel_aggregate_false__';

type NodelButtonTone = (typeof nodelButtonTones)[number];

const variantClasses: Record<NodelButtonVariant, string> = {
  default: '',
  primary: 'nodel-button-primary',
  success: 'nodel-button-success',
  info: 'nodel-button-info',
  warning: 'nodel-button-warning',
  danger: 'nodel-button-danger',
  ghost: 'nodel-button-ghost',
  link: 'nodel-button-link'
};

const toneClasses: Record<NodelButtonTone, string> = {
  solid: '',
  soft: 'nodel-button-soft',
  outline: 'nodel-button-outline'
};

function normalizeVariant(value: string | null): NodelButtonVariant {
  return nodelButtonVariants.includes(value as NodelButtonVariant) ? (value as NodelButtonVariant) : 'default';
}

function normalizeTone(value: string | null): NodelButtonTone {
  return nodelButtonTones.includes(value as NodelButtonTone) ? (value as NodelButtonTone) : 'solid';
}

function normalizeArgType(value: string | null): NodelButtonArgType {
  return nodelButtonArgTypes.includes(value as NodelButtonArgType) ? (value as NodelButtonArgType) : 'string';
}

function normalizeLayout(value: string | null): NodelButtonLayout {
  return nodelButtonLayouts.includes(value as NodelButtonLayout) ? (value as NodelButtonLayout) : 'inline';
}

function normalizeSize(value: string | null): NodelButtonSize {
  return nodelButtonSizes.includes(value as NodelButtonSize) ? (value as NodelButtonSize) : 'auto';
}

function valueMatches(value: string, expected: string | null) {
  if (expected === null) {
    return truthy(value);
  }

  return value === expected;
}

export class NodelButton extends HTMLElement {
  static observedAttributes = [
    'variant', 'tone', 'layout', 'size', 'action', 'actions', 'action-on', 'action-off', 'join', 'arg', 'arg-type',
    'disabled', 'active', 'active-value', 'signal', 'signals', 'confirm', 'confirm-title', 'confirm-text',
    'confirm-label', 'cancel-label', 'confirm-tone', 'confirm-mode', 'confirm-code-signal', 'aria-label', 'aria-labelledby', 'title',
    'data-nodel-native-role', 'data-nodel-native-aria-selected', 'data-nodel-native-aria-checked',
    'data-nodel-native-aria-disabled', 'data-nodel-native-tabindex'
  ];

  private shellReady = false;
  private buttonNode: HTMLButtonElement | null = null;
  private contentNode: HTMLElement | null = null;
  private defaultLabel = 'Button';
  private busy = false;
  private momentaryActive = false;
  private momentaryStarting = false;
  private momentaryReleaseRequested = false;
  private ignoreNextClick = false;
  private signalBindings = createSignalBindingController(this);
  private actionController = new ControlActionController();
  private momentaryScope: ControlActionScope | null = null;
  private momentaryActiveWasPresent: boolean | null = null;

  connectedCallback() {
    this.actionController.connect();
    this.ensureShell();
    this.render();
    this.syncSignalSubscription();
    this.addEventListener('click', this.handleClick);
    this.addEventListener('pointerdown', this.handlePointerDown);
    this.addEventListener('keydown', this.handleKeyDown);
    this.addEventListener('keyup', this.handleKeyUp);
  }

  disconnectedCallback() {
    const scope = this.momentaryScope;
    this.actionController.disconnect();
    this.removeEventListener('click', this.handleClick);
    this.removeEventListener('pointerdown', this.handlePointerDown);
    this.removeEventListener('keydown', this.handleKeyDown);
    this.removeEventListener('keyup', this.handleKeyUp);
    this.busy = false;
    this.momentaryActive = false;
    this.clearMomentaryStart(scope);
    this.render();
    this.signalBindings.dispose();
  }

  attributeChangedCallback() {
    if (this.isConnected) {
      this.render();
      this.syncSignalSubscription();
    }
  }

  private render(label = this.currentLabel()) {
    this.ensureShell();
    const variant = normalizeVariant(this.getAttribute('variant'));
    const tone = normalizeTone(this.getAttribute('tone'));
    const layout = normalizeLayout(this.getAttribute('layout'));
    const size = normalizeSize(this.getAttribute('size'));
    const active = this.hasAttribute('active');
    const disabled = this.hasAttribute('disabled');
    const variantClass = variantClasses[variant] ? ` ${variantClasses[variant]}` : '';
    const toneClass = toneClasses[tone] ? ` ${toneClasses[tone]}` : '';
    const stateClass = active ? ' is-active' : '';
    const busyClass = this.busy ? ' is-busy' : '';

    this.dataset.variant = variant;
    this.dataset.tone = tone;
    this.dataset.layout = layout;
    this.dataset.size = size;
    this.dataset.active = String(active);
    this.buttonNode!.className = `nodel-button nodel-button-touch${variantClass}${toneClass}${stateClass}${busyClass}`;
    this.buttonNode!.disabled = disabled;
    this.syncNativeButtonMetadata();
    if (this.busy && !disabled) this.buttonNode!.setAttribute('aria-disabled', 'true');

    const nativeRole = this.getAttribute('data-nodel-native-role');
    if (active && nativeRole !== 'option' && nativeRole !== 'radio') {
      this.buttonNode!.setAttribute('aria-pressed', 'true');
    } else {
      this.buttonNode!.removeAttribute('aria-pressed');
    }

    if (!this.contentNode?.querySelector('[data-button-label]') && !this.contentNode?.hasChildNodes()) {
      this.setLabel(label);
    }
  }

  private syncNativeButtonMetadata() {
    for (const attribute of ['aria-label', 'aria-labelledby', 'title']) {
      const value = this.getAttribute(attribute);
      if (value) {
        this.buttonNode?.setAttribute(attribute, value);
      } else {
        this.buttonNode?.removeAttribute(attribute);
      }
    }

    const nativeMappings = [
      ['data-nodel-native-role', 'role'],
      ['data-nodel-native-aria-selected', 'aria-selected'],
      ['data-nodel-native-aria-checked', 'aria-checked'],
      ['data-nodel-native-aria-disabled', 'aria-disabled'],
      ['data-nodel-native-tabindex', 'tabindex']
    ] as const;

    for (const [source, target] of nativeMappings) {
      const value = this.getAttribute(source);
      if (value !== null) {
        this.buttonNode?.setAttribute(target, value);
      } else {
        this.buttonNode?.removeAttribute(target);
      }
    }
  }

  private currentLabel() {
    return this.contentNode?.querySelector('[data-button-label]')?.textContent ?? this.defaultLabel;
  }

  private ensureShell() {
    if (this.shellReady) {
      return;
    }

    const children = Array.from(this.childNodes);
    const textLabel = children.map((child) => child.nodeType === Node.TEXT_NODE ? child.textContent?.trim() ?? '' : '').filter(Boolean).join(' ').trim();
    this.defaultLabel = textLabel || this.getAttribute('aria-label') || 'Button';

    this.innerHTML = '<button type="button"><span data-button-content class="nodel-button-content"></span></button>';
    this.buttonNode = this.querySelector('button');
    this.contentNode = this.querySelector('[data-button-content]');
    this.shellReady = true;

    for (const child of children) {
      this.appendContentChild(child);
    }

    if (!this.contentNode?.hasChildNodes()) {
      this.setLabel(this.defaultLabel);
    }
  }

  private appendContentChild(child: Node) {
    if (!this.contentNode) {
      return;
    }

    if (child.nodeType === Node.TEXT_NODE) {
      const text = child.textContent ?? '';
      if (!text.trim()) {
        return;
      }

      const label = document.createElement('span');
      label.dataset.buttonLabel = '';
      label.textContent = text.trim();
      this.contentNode.appendChild(label);
      return;
    }

    this.contentNode.appendChild(child);
  }

  private payload() {
    return buildActionPayload(this.hasAttribute('arg') ? this.getAttribute('arg') ?? '' : null, normalizeArgType(this.getAttribute('arg-type')));
  }

  private actionBindings() {
    return parseActionBindings({
      action: this.getAttribute('action'),
      actions: this.getAttribute('actions'),
      join: this.getAttribute('join'),
      defaultPhase: 'click',
      aliases: [
        { action: this.getAttribute('action-on'), phase: 'press' },
        { action: this.getAttribute('action-off'), phase: 'release' }
      ]
    });
  }

  private async submitActions(phase: string, bindings: ActionBinding[], options: { confirm?: boolean; busy?: boolean; scope?: ControlActionScope } = {}) {
    const scope = options.scope ?? this.actionController.captureScope();
    const singleFlight = options.busy;
    if (!scope || !scope.isCurrent() || (singleFlight && !this.actionController.startSingleFlight(scope))) {
      return;
    }

    try {
      const payloadResult = this.payload();
      const action = actionName(bindings);
      const committed = phase !== 'press';
      const live = phase === 'press';
      if (!payloadResult.ok) {
        dispatchControlActionError(this, {
          eventName: 'nodel-button-error',
          action,
          phase,
          payload: {},
          committed,
          live,
          error: payloadResult.error
        });
        return;
      }

      const payload = payloadResult.payload;
      if (options.confirm && shouldConfirm(this)) {
        const confirmed = await requestConfirm(this, confirmRequestFromAttributes(this, {
          title: 'Confirm action',
          text: `Run ${this.currentLabel() || 'action'}?`,
          tone: 'warning'
        }), this.buttonNode, scope.signal);
        if (!confirmed || !scope.isCurrent()) {
          return;
        }
      }

      if (options.busy && scope.isCurrent()) {
        this.busy = true;
        this.render();
      }

      try {
        const execution = await executeActionPhases(bindings, [phase], payload, scope);
        if (!scope.isCurrent()) {
          return;
        }
        if (execution.failures.length > 0) {
          dispatchControlActionError(this, {
            eventName: 'nodel-button-error',
            action,
            phase,
            payload,
            arg: payloadResult.arg,
            committed,
            live,
            results: execution.results,
            failures: execution.failures
          });
          return;
        }
        this.dispatchEvent(new CustomEvent('nodel-button-submitted', {
          bubbles: true,
          detail: { action, phase, phases: [phase], arg: payloadResult.arg, payload, results: execution.results, failures: [], committed, live }
        }));
      } catch (error) {
        if (!scope.isCurrent()) {
          return;
        }
        dispatchControlActionError(this, {
          eventName: 'nodel-button-error',
          action,
          phase,
          payload,
          arg: payloadResult.arg,
          committed,
          live,
          error: actionErrorMessage(error)
        });
      } finally {
        if (options.busy && scope.isCurrent()) {
          this.busy = false;
        }
        if (scope.isCurrent() && options.busy) {
          this.render();
        }
      }
    } finally {
      if (singleFlight) {
        this.actionController.finishSingleFlight(scope);
      }
    }
  }

  private setActiveFromValue(value: string) {
    if (value === aggregatedTrue) {
      this.setAttribute('active', '');
      return;
    }
    if (value === aggregatedFalse) {
      this.removeAttribute('active');
      return;
    }

    const expected = this.getAttribute('active-value') ?? this.getAttribute('arg');
    if (valueMatches(value, expected)) {
      this.setAttribute('active', '');
    } else {
      this.removeAttribute('active');
    }
  }

  private setDisabledFromValue(value: string) {
    if (valueMatches(value, null)) {
      this.setAttribute('disabled', '');
    } else {
      this.removeAttribute('disabled');
    }
  }

  private setLabel(value: string) {
    this.ensureShell();
    const label = value || this.defaultLabel;
    const labels = Array.from(this.contentNode?.querySelectorAll<HTMLElement>('[data-button-label]') ?? []);

    if (labels.length === 0) {
      const labelNode = document.createElement('span');
      labelNode.dataset.buttonLabel = '';
      labelNode.textContent = label;
      this.contentNode?.appendChild(labelNode);
      return;
    }

    const firstLabel = labels[0];
    if (firstLabel) firstLabel.textContent = label;
    for (const extra of labels.slice(1)) {
      extra.textContent = '';
    }
  }

  private syncSignalSubscription() {
    this.signalBindings.sync(this.getAttribute('signal'), this.getAttribute('signals'), 'active', {
      active: (value) => this.setActiveFromValue(value),
      disabled: (value) => this.setDisabledFromValue(value),
      label: (value) => this.setLabel(value)
    }, {
      join: this.getAttribute('join'),
      aggregators: {
        active: {
          evaluate: (value) => {
            const expected = this.getAttribute('active-value') ?? this.getAttribute('arg');
            return valueMatches(value, expected);
          },
          format: (value) => value ? aggregatedTrue : aggregatedFalse
        },
        disabled: { evaluate: (value) => valueMatches(value, null) }
      }
    });
  }

  private handleClick = (event: Event) => {
    if (event.target !== this.buttonNode && !this.buttonNode?.contains(event.target as Node)) {
      return;
    }

    const bindings = this.actionBindings();
    if (this.hasAttribute('disabled') || this.busy || bindings.length === 0) {
      return;
    }

    const hasMomentary = hasActionPhase(bindings, 'press') || hasActionPhase(bindings, 'release');
    if (this.ignoreNextClick) {
      this.ignoreNextClick = false;
      if (!hasActionPhase(bindings, 'click')) {
        event.preventDefault();
        return;
      }
    }

    if (hasMomentary && !hasActionPhase(bindings, 'click')) {
      event.preventDefault();
      return;
    }

    event.preventDefault();
    const scope = this.actionController.captureScope();
    if (scope) {
      void this.submitActions('click', bindings, { confirm: true, busy: true, scope });
    }
  };

  private isMomentary(bindings = this.actionBindings()) {
    return hasActionPhase(bindings, 'press') || hasActionPhase(bindings, 'release');
  }

  private async startMomentary(event?: Event) {
    const bindings = this.actionBindings();
    if (!this.isMomentary(bindings) || this.momentaryActive || this.momentaryStarting || this.hasAttribute('disabled') || this.busy) {
      return;
    }
    if (!hasActionPhase(bindings, 'click')) {
      event?.preventDefault();
    }
    const scope = this.actionController.captureScope();
    if (!scope) {
      return;
    }
    this.ignoreNextClick = true;
    this.momentaryStarting = true;
    this.momentaryReleaseRequested = false;
    this.momentaryScope = scope;
    document.addEventListener('pointerup', this.handleDocumentPointerUp);
    document.addEventListener('pointercancel', this.handleDocumentPointerUp);
    window.addEventListener('blur', this.handleWindowBlur);

    try {
      if (shouldConfirm(this)) {
        const confirmed = await requestConfirm(this, confirmRequestFromAttributes(this, {
          title: 'Confirm action',
          text: `Run ${this.currentLabel() || 'action'}?`,
          tone: 'warning'
        }), this.buttonNode, scope.signal);
        if (!confirmed || !scope.isCurrent()) {
          this.clearMomentaryStart(scope);
          return;
        }
      }

      if (!scope.isCurrent()) {
        this.clearMomentaryStart(scope);
        return;
      }
      this.momentaryStarting = false;
      this.momentaryActive = true;
      this.momentaryActiveWasPresent = this.hasAttribute('active');
      this.setAttribute('active', '');
      void this.actionController.runSerial(scope, () => this.submitActions('press', bindings, { scope })).catch(() => undefined);
      if (this.momentaryReleaseRequested) {
        this.finishMomentary(scope);
      }
    } catch {
      this.clearMomentaryStart(scope);
      return;
    }
  }

  private finishMomentary(scope = this.momentaryScope) {
    if (scope !== this.momentaryScope) {
      return;
    }
    if (this.momentaryStarting && !this.momentaryActive) {
      this.momentaryReleaseRequested = true;
      return;
    }
    if (!this.momentaryActive) {
      return;
    }
    this.momentaryActive = false;
    this.clearMomentaryStart(scope);
    if (scope?.isCurrent()) {
      void this.actionController.runSerial(scope, () => this.submitActions('release', this.actionBindings(), { scope })).catch(() => undefined);
    }
  }

  private clearMomentaryStart(scope?: ControlActionScope | null) {
    if (scope && this.momentaryScope !== scope) {
      return;
    }
    this.restoreMomentaryActive(scope);
    this.momentaryStarting = false;
    this.momentaryReleaseRequested = false;
    this.momentaryScope = null;
    document.removeEventListener('pointerup', this.handleDocumentPointerUp);
    document.removeEventListener('pointercancel', this.handleDocumentPointerUp);
    window.removeEventListener('blur', this.handleWindowBlur);
  }

  private restoreMomentaryActive(scope?: ControlActionScope | null) {
    if (scope && this.momentaryScope !== scope) {
      return;
    }
    if (this.momentaryActiveWasPresent === null) {
      return;
    }

    const wasPresent = this.momentaryActiveWasPresent;
    this.momentaryActiveWasPresent = null;
    if (wasPresent) {
      this.setAttribute('active', '');
    } else {
      this.removeAttribute('active');
    }
  }

  private handlePointerDown = (event: PointerEvent) => {
    if (!this.busy && (event.target === this.buttonNode || this.buttonNode?.contains(event.target as Node))) {
      void this.startMomentary(event);
    }
  };

  private handleDocumentPointerUp = () => this.finishMomentary();
  private handleWindowBlur = () => this.finishMomentary();

  private handleKeyDown = (event: KeyboardEvent) => {
    if (!this.busy && (event.key === ' ' || event.key === 'Enter') && !event.repeat) {
      void this.startMomentary(event);
    }
  };

  private handleKeyUp = (event: KeyboardEvent) => {
    if (event.key === ' ' || event.key === 'Enter') {
      this.finishMomentary();
    }
  };
}

if (!customElements.get('nodel-button')) {
  customElements.define('nodel-button', NodelButton);
}
