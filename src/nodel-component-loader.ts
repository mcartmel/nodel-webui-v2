const componentLoaders = {
  'nodel-description': () => import('./components/nodel-description'),
  'nodel-node-list': () => import('./components/nodel-node-list'),
  'nodel-add-node': () => import('./components/nodel-add-node'),
  'nodel-node-menu': () => import('./components/nodel-node-menu'),
  'nodel-diagnostics': () => import('./components/nodel-diagnostics'),
  'nodel-host-log': () => import('./components/nodel-host-log'),
  'nodel-diagnostic-charts': () => import('./components/nodel-diagnostic-charts'),
  'nodel-toolkit': () => import('./components/nodel-toolkit'),
  'nodel-console': () => import('./components/nodel-console'),
  'nodel-log': () => import('./components/nodel-log'),
  'nodel-actsig': () => import('./components/nodel-actsig'),
  'nodel-params': () => import('./components/nodel-params'),
  'nodel-bindings': () => import('./components/nodel-bindings'),
  'nodel-editor': () => import('./components/nodel-editor'),
  'nodel-link': () => import('./components/nodel-link'),
  'nodel-topology': () => import('./components/nodel-topology')
} as const;

export const NODEL_COMPONENT_LOAD_ERROR = 'nodel-component-load-error';
export interface NodelComponentLoadErrorDetail {
  tagName: string;
  message: string;
  attemptGeneration: number;
}
export type NodelComponentLoadErrorEvent = CustomEvent<NodelComponentLoadErrorDetail>;

export function isNodelComponentTag(tagName: string): tagName is keyof typeof componentLoaders {
  return typeof tagName === 'string' && Object.prototype.hasOwnProperty.call(componentLoaders, tagName);
}

type ComponentLoader = () => Promise<unknown>;
type LoadState = 'idle' | 'loading' | 'failed' | 'loaded';

export interface NodelComponentLoaderOptions {
  loaders?: Record<string, ComponentLoader>;
  customElements?: CustomElementRegistry;
  document?: Document;
  window?: Window;
  reload?: () => void;
}

export interface NodelComponentLoaderInstance {
  loadNodelComponent(tagName: string): Promise<void>;
  bootstrapNodelComponentLoader(root?: ParentNode): void;
  dispose(): void;
}

const maxTextLength = 200;
const fallbackText = 'This Nodel component could not be loaded.';

function boundText(value: string, fallback: string, limit = maxTextLength) {
  const text = value.trim();
  if (!text) return fallback;
  return text.length <= limit ? text : `${text.slice(0, limit - 3)}...`;
}

function errorForTag(tagName: string, error?: unknown) {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const cause = boundText(message, 'unknown component load error');
  return new Error(boundText(
    `Failed to load Nodel component "${tagName}": ${cause}`,
    'Component load failed.'
  ));
}

function normalizeTagName(tagName: string, loaders: Map<string, ComponentLoader>) {
  if (typeof tagName !== 'string') throw new Error('Nodel component tag name must be a string');
  const normalized = tagName.trim().toLowerCase();
  if (!normalized.startsWith('nodel-') || !loaders.has(normalized)) {
    throw new Error(boundText(`Unknown Nodel component "${normalized}"`, 'Unknown Nodel component.'));
  }
  return normalized;
}

export function createNodelComponentLoader(options: NodelComponentLoaderOptions = {}): NodelComponentLoaderInstance {
  const registry = options.customElements ?? customElements;
  const ownerDocument = options.document ?? document;
  const ownerWindow = options.window ?? window;
  const reload = options.reload ?? (() => ownerWindow.location.reload());
  const loaders = new Map(Object.entries(options.loaders ?? componentLoaders));
  const selector = Array.from(loaders.keys()).join(',');
  const states = new Map<string, {
    status: LoadState;
    attemptGeneration: number;
    promise?: Promise<void>;
    // Every unresolved instance is tracked, with a fallback only after a failure.
    instances: Map<HTMLElement, HTMLElement | undefined>;
  }>();
  let observer: MutationObserver | null = null;
  let disposed = false;

  const getState = (tagName: string) => {
    let state = states.get(tagName);
    if (!state) {
      state = { status: 'idle', attemptGeneration: 0, instances: new Map() };
      states.set(tagName, state);
    }
    return state;
  };

  const clearInstances = (state: ReturnType<typeof getState>) => {
    for (const fallback of state.instances.values()) fallback?.remove();
    state.instances.clear();
  };

  const renderFallback = (tagName: string, state: ReturnType<typeof getState>, element: HTMLElement) => {
    if (!element.isConnected) return;
    const existingFallback = state.instances.get(element);
    if (existingFallback) {
      if (existingFallback.previousElementSibling !== element) {
        element.insertAdjacentElement('afterend', existingFallback);
      }
      return;
    }
    const fallback = ownerDocument.createElement('div');
    fallback.className = 'nodel-component-fallback nodel-alert nodel-alert-danger nodel-alert-md';
    fallback.setAttribute('role', 'alert');
    fallback.dataset.nodelComponentFallback = tagName;
    fallback.dataset.nodelComponentAttempt = String(state.attemptGeneration);
    const message = ownerDocument.createElement('span');
    message.textContent = boundText(`${tagName}: ${fallbackText}`, 'Nodel component could not be loaded.', 160);
    const actions = ownerDocument.createElement('span');
    actions.className = 'nodel-component-fallback-actions';
    const addButton = (label: string, variant: string, action: () => void) => {
      const button = ownerDocument.createElement('button');
      button.type = 'button';
      button.className = `nodel-button ${variant}`;
      button.textContent = label;
      button.addEventListener('click', action);
      actions.append(button);
      return button;
    };
    const retry = addButton('Retry', 'nodel-button-danger', () => { void retryLoad(tagName).catch(() => undefined); });
    retry.dataset.nodelComponentRetry = tagName;
    const reloadButton = addButton('Reload', 'nodel-button-ghost', () => reload());
    reloadButton.dataset.nodelComponentReload = tagName;
    fallback.append(message, actions);
    element.insertAdjacentElement('afterend', fallback);
    state.instances.set(element, fallback);
  };

  const markLoaded = (state: ReturnType<typeof getState>) => {
    state.status = 'loaded';
    delete state.promise;
    clearInstances(state);
  };

  const setRetryDisabled = (state: ReturnType<typeof getState>, disabled: boolean) => {
    for (const fallback of state.instances.values()) {
      const retry = fallback?.querySelector<HTMLButtonElement>('[data-nodel-component-retry]');
      if (retry) retry.disabled = disabled;
    }
  };

  const reportFailure = (tagName: string, attemptGeneration: number, cause: unknown) => {
    const error = errorForTag(tagName, cause);
    ownerWindow.dispatchEvent(new CustomEvent<NodelComponentLoadErrorDetail>(NODEL_COMPONENT_LOAD_ERROR, {
      detail: { tagName, message: error.message, attemptGeneration }
    }));
    return error;
  };

  const startLoad = (tagName: string) => {
    const state = getState(tagName);
    if (registry.get(tagName)) {
      markLoaded(state);
      return Promise.resolve();
    }
    if (state.promise) return state.promise;
    state.status = 'loading';
    const generation = ++state.attemptGeneration;
    for (const fallback of state.instances.values()) {
      if (fallback) fallback.dataset.nodelComponentAttempt = String(generation);
    }
    const promise = Promise.resolve().then(async () => {
      await loaders.get(tagName)?.();
      if (!registry.get(tagName)) throw new Error('Component definition missing');
      await registry.whenDefined(tagName);
    }).then(() => {
      markLoaded(state);
    }).catch((cause: unknown) => {
      state.status = 'failed';
      delete state.promise;
      if (disposed) throw errorForTag(tagName, cause);
      for (const element of state.instances.keys()) renderFallback(tagName, state, element);
      throw reportFailure(tagName, generation, cause);
    });
    state.promise = promise;
    return promise;
  };

  const retryLoad = (tagName: string) => {
    const state = getState(tagName);
    setRetryDisabled(state, true);
    return startLoad(tagName).catch((error: unknown) => {
      setRetryDisabled(state, false);
      throw error;
    }).finally(() => {
      if (state.status === 'loaded') setRetryDisabled(state, false);
    });
  };

  const requestAutomaticLoad = (element: HTMLElement) => {
    const tagName = element.localName;
    if (!loaders.has(tagName) || !element.isConnected) return;
    const state = getState(tagName);
    if (!state.instances.has(element)) state.instances.set(element, undefined);
    if (state.status === 'failed') {
      renderFallback(tagName, state, element);
      return;
    }
    void startLoad(tagName).catch(() => undefined);
  };

  const scanRoot = (root: ParentNode) => {
    if (root instanceof Element && loaders.has(root.localName)) requestAutomaticLoad(root as HTMLElement);
    for (const element of root.querySelectorAll<HTMLElement>(selector)) requestAutomaticLoad(element);
  };

  const scanRemoved = () => {
    for (const state of states.values()) {
      for (const [element, fallback] of state.instances) {
        if (!element.isConnected) {
          fallback?.remove();
          state.instances.delete(element);
        } else if (fallback && !fallback.isConnected) {
          state.instances.set(element, undefined);
        }
      }
    }
  };

  const bootstrap = (root: ParentNode = ownerDocument) => {
    if (disposed || observer) return;
    scanRoot(root);
    observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (node instanceof Element || node instanceof Document || node instanceof DocumentFragment) scanRoot(node);
        }
      }
      scanRemoved();
    });
    observer.observe(root, { childList: true, subtree: true });
  };

  return {
    loadNodelComponent: async (tagName: string) => {
      if (disposed) throw new Error('Nodel component loader is disposed.');
      const normalized = normalizeTagName(tagName, loaders);
      if (registry.get(normalized)) {
        markLoaded(getState(normalized));
        return;
      }
      await (getState(normalized).status === 'failed' ? retryLoad(normalized) : startLoad(normalized));
    },
    bootstrapNodelComponentLoader: bootstrap,
    dispose: () => {
      disposed = true;
      observer?.disconnect();
      observer = null;
      for (const state of states.values()) clearInstances(state);
      states.clear();
    }
  };
}

const productionLoader = createNodelComponentLoader();
export const loadNodelComponent = productionLoader.loadNodelComponent.bind(productionLoader);
export const bootstrapNodelComponentLoader = productionLoader.bootstrapNodelComponentLoader.bind(productionLoader);
