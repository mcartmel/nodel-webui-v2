import { faLinkSlash } from '@fortawesome/free-solid-svg-icons';
import { checkHostReachable, getLocalRest, searchNodeUrls } from '../api/nodel-host-client';
import type { NodelLocalNodeEntry, NodelNodeUrlEntry } from '../api/nodel-types';
import { registerNodelPollSource, type NodelSourceState, type NodelSourceSubscription } from '../data/nodel-data-runtime';
import { renderFontAwesomeIcon } from '../icons/fontawesome';
import { bootstrapJsViews, getJQuery } from '../jsviews/jsviews-runtime';
import { JsViewsLinkController } from '../jsviews/jsviews-link-controller';
import { ComponentLifecycle, type ConnectionScope } from '../utils/component-lifecycle';
import { isAbortError } from '../utils/errors';
import { renderComponentError } from '../utils/render-component-error';
import { getHostFromAddress, getSimpleName, isUsableNodeName } from '../utils/node-name';
import { canonicalRemoteNodeHref, localNodePath, remoteNodeDisplayHost, safeHostRestUrl, safeNavigationHref, safeRemoteNodeUrl } from '../utils/urls';
import './nodel-host-icon';

type NodeListScope = 'local' | 'network';
type NodeReachability = 'unknown' | 'reachable' | 'unreachable';

interface DiscoveryRow {
  key: string;
  name: string;
  address: string;
  host: string;
  probeHost: string;
  navigable: boolean;
  sortKey: string;
}

interface DiscoverySnapshot {
  rows: DiscoveryRow[];
  filterRevision: number;
}

interface NodeListStateItem extends DiscoveryRow {
  rowClass: string;
  nameClass: string;
  reachability: NodeReachability;
}

interface NodeListState {
  scope: NodeListScope;
  localHost: string;
  flt: string;
  end: number;
  total: number;
  lst: NodeListStateItem[];
  loading: boolean;
  moreAvailable: boolean;
  error: string;
}

const pageSizes = [10, 20, 50, 100, 99999];
const localRefreshIntervalMs = 2000;
const networkRefreshIntervalMs = 10_000;
const searchDebounceMs = 200;
const reachabilityConcurrency = 4;
const maxRetainedNodeRows = 1000;
const nodeRowClass = 'nodel-node-list-item nodel-link no-underline flex min-h-11 min-w-0 w-full items-center gap-3 rounded-control px-2 py-2';
const unreachableIcon = renderFontAwesomeIcon(faLinkSlash, 'h-4 w-4');

function nodeRowClassName(navigable: boolean, reachability: NodeReachability) {
  return `${nodeRowClass}${navigable ? '' : ' is-disabled text-nodel-muted cursor-not-allowed'}${reachability === 'unreachable' ? ' is-unreachable' : ''}`;
}

function nodeNameClassName(navigable: boolean, reachability: NodeReachability) {
  return `nodel-node-list-name text-sm font-medium${!navigable || reachability === 'unreachable' ? ' text-nodel-muted' : ' text-nodel-fg'}${navigable ? ' underline underline-offset-4' : ''}`;
}

function sameDiscoveryFields(a: DiscoveryRow, b: DiscoveryRow) {
  return a.name === b.name && a.address === b.address && a.host === b.host
    && a.probeHost === b.probeHost && a.navigable === b.navigable && a.sortKey === b.sortKey;
}

interface ReachabilityJob {
  host: string;
  controller: AbortController;
  isCurrent: () => boolean;
  apply: (reachable: boolean) => void;
}

/** One queue per element keeps unresolved probes bounded across refresh generations. */
class ReachabilityScheduler {
  private active = new Set<ReachabilityJob>();
  private queued: ReachabilityJob[] = [];

  submit(jobs: ReachabilityJob[]) {
    this.queued.push(...jobs);
    this.drain();
  }

  cancel(predicate: (job: ReachabilityJob) => boolean) {
    this.queued = this.queued.filter((job) => !predicate(job));
    for (const job of this.active) {
      if (predicate(job)) {
        job.controller.abort();
      }
    }
  }

  private drain() {
    while (this.active.size < reachabilityConcurrency && this.queued.length > 0) {
      const job = this.queued.shift()!;
      if (!job.isCurrent()) {
        continue;
      }
      this.active.add(job);
      void Promise.resolve()
        .then(() => checkHostReachable(job.host, 3000, job.controller.signal))
        .then((result) => {
          if (job.isCurrent()) {
            job.apply(result.reachable);
          }
        })
        .catch((error) => {
          if (!isAbortError(error) && job.isCurrent()) {
            job.apply(false);
          }
        })
        .finally(() => {
          this.active.delete(job);
          this.drain();
        });
    }
  }
}

const template = `
  <div class="nodel-node-list space-y-4">
    <form class="nodel-node-list-controls flex flex-wrap items-center gap-3">
      <input class="nodel-node-list-filter nodel-field flex-1" type="text" placeholder="Filter nodes" data-link="value{:flt}" />
      <select class="nodel-node-list-show nodel-field" aria-label="Rows per page" data-link="value{:end}">
        <option value="10">10</option>
        <option value="20">20</option>
        <option value="50">50</option>
        <option value="100">100</option>
        <option value="99999">All</option>
      </select>
    </form>
    <p class="nodel-node-list-total min-w-0 max-w-full text-sm text-nodel-muted"><span>{^{:total === 1 ? '1 node' : total + ' nodes'}}</span><span class="nodel-node-list-local-host" data-link="text{:localHost}"></span></p>

    {^{if loading}}
      <div class="nodel-alert nodel-alert-md">Loading nodes...</div>
    {{else}}
      {^{if error}}
        <div class="nodel-alert nodel-alert-danger nodel-alert-md" role="alert" data-link="text{:error}"></div>
      {{else}}
        <div class="nodel-node-list-results">
          {^{if total}}
            <ul class="nodel-node-list-items m-0 min-w-0 p-0">
              {^{for lst}}
                <li class="min-w-0 w-full">
                  <a class="${nodeRowClass}" data-link="class{:rowClass} href{:navigable ? address : null} aria-disabled{:navigable ? null : 'true'} tabindex{:navigable ? null : '0'} data-reachability{:reachability}">
                    {^{if ~root.scope === 'network'}}<nodel-host-icon class="h-8 w-8" alt="" aria-hidden="true" data-link="host{:host}"></nodel-host-icon>{{/if}}
                    <span class="nodel-node-list-label min-w-0 flex-1">
                      <span class="nodel-node-list-name block" data-link="class{:nameClass}">{^{:~highlight(name, ~root.flt)}}</span>
                      {^{if ~root.scope === 'network'}}<span class="nodel-node-list-host block text-xs text-nodel-muted" data-link="text{:host}"></span>{{/if}}
                    </span>
                    {^{if reachability === 'unreachable'}}<span class="nodel-node-list-reachability shrink-0 text-nodel-muted" role="img" aria-label="Unreachable" title="Unreachable">${unreachableIcon}</span>{{/if}}
                  </a>
                </li>
              {{/for}}
            </ul>
            {^{if moreAvailable}}
              <button type="button" class="nodel-node-list-more nodel-button nodel-button-ghost" data-node-list-more>Load more</button>
            {{/if}}
          {{else flt}}
            <div class="nodel-node-list-empty text-sm text-nodel-muted" role="status">No nodes match this filter.</div>
          {{else}}
            <div class="nodel-node-list-empty text-sm text-nodel-muted" role="status">No nodes available.</div>
          {{/if}}
        </div>
      {{/if}}
    {{/if}}
  </div>
`;

function normalizeScope(value: string | null): NodeListScope {
  return value === 'network' ? 'network' : 'local';
}

function nextPageSize(current: number): number {
  const index = pageSizes.indexOf(current);
  if (index === -1 || index === pageSizes.length - 1) {
    return current;
  }
  return pageSizes[index + 1] ?? current;
}

export class NodelNodeList extends HTMLElement {
  static observedAttributes = ['scope', 'poll-interval', 'page-size', 'query-param'];

  private static nextSourceId = 0;

  private appliedQueryParam: string | undefined;
  private debounceTimer: number | null = null;
  private connectionLifecycle = new ComponentLifecycle();
  private initializeToken = 0;
  private lifecycle = Promise.resolve();
  private linked = false;
  private linkController = new JsViewsLinkController(this);
  private acceptedSnapshot: DiscoverySnapshot | null = null;
  private lastSourceActive: boolean | null = null;
  private reachabilityGeneration = 0;
  private reachabilityScheduler = new ReachabilityScheduler();
  private currentReachabilityGeneration: number | null = null;
  private filterRevision = 0;
  private discoveryFilterRevision: number | null = null;
  private rows: NodeListStateItem[] = [];
  private source: NodelSourceSubscription<DiscoverySnapshot> | null = null;
  private state: NodeListState = {
    scope: 'local',
    localHost: window.location.host,
    flt: '',
    end: 20,
    total: 0,
    lst: [],
    loading: true,
    moreAvailable: false,
    error: ''
  };

  connectedCallback() {
    const scope = this.connectionLifecycle.connect();
    if (!scope) {
      return;
    }
    this.appliedQueryParam = undefined;
    this.queueInitialize();
  }

  disconnectedCallback() {
    this.initializeToken += 1;
    this.appliedQueryParam = undefined;
    this.clearDebounceTimer();
    this.disposeSource();
    this.connectionLifecycle.disconnect();
    this.linked = false;
    this.rows = [];
    this.discoveryFilterRevision = null;
    Object.assign(this.state, { lst: [], total: 0, loading: true, moreAvailable: false, error: '' });
  }

  attributeChangedCallback() {
    if (this.isConnected) {
      this.cancelReachability();
      this.queueInitialize();
    }
  }

  private clearDebounceTimer() {
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  private get pollInterval() {
    const fallback = normalizeScope(this.getAttribute('scope')) === 'network' ? networkRefreshIntervalMs : localRefreshIntervalMs;
    const value = Number(this.getAttribute('poll-interval') ?? fallback);
    return Number.isFinite(value) && value > 0 ? value : fallback;
  }

  private get pageSize() {
    const value = Number(this.getAttribute('page-size') ?? this.state.end);
    return pageSizes.includes(value) ? value : this.state.end;
  }

  private queueInitialize() {
    const token = ++this.initializeToken;
    const scope = this.connectionLifecycle.current;
    if (!scope) {
      return;
    }
    this.lifecycle = this.lifecycle.catch(() => undefined).then(() => scope.run(
      () => this.initialize(token, scope),
      (error) => {
        const message = error instanceof Error ? error.message : 'Failed to initialize node list';
        if (this.linked) {
          this.setError(message);
        } else {
          this.dataset.state = 'error';
          renderComponentError(this, message);
        }
      }
    ));
  }

  private async initialize(token: number, scope: ConnectionScope) {
    if (!scope.isCurrent() || token !== this.initializeToken) {
      return;
    }
    if (!this.linked) {
      this.state.scope = normalizeScope(this.getAttribute('scope'));
      this.state.localHost = this.state.scope === 'local' ? ` on ${window.location.host}` : '';
      this.state.end = this.pageSize;
    }
    this.applyQueryFilter();
    if (!this.linked) {
      this.innerHTML = `<div class="nodel-node-list-shell"></div>`;
      await bootstrapJsViews();
      if (!scope.isCurrent() || token !== this.initializeToken) {
        return;
      }
      const linked = await this.linkController.link(scope, template, this.state);
      if (!linked || !scope.isCurrent() || token !== this.initializeToken) {
        return;
      }
      this.linked = true;
      this.bindEvents();
    }

    if (!scope.isCurrent() || token !== this.initializeToken) {
      return;
    }
    this.syncStateFromAttributes();
    this.rebuildSource();
  }

  private bindEvents() {
    const filterInput = this.querySelector<HTMLInputElement>('.nodel-node-list-filter');
    const showSelect = this.querySelector<HTMLSelectElement>('.nodel-node-list-show');

    filterInput?.removeEventListener('input', this.handleFilterInput);
    filterInput?.addEventListener('input', this.handleFilterInput);
    showSelect?.removeEventListener('change', this.handleShowChange);
    showSelect?.addEventListener('change', this.handleShowChange);
    this.removeEventListener('click', this.handleClick);
    this.addEventListener('click', this.handleClick);
  }

  private syncStateFromAttributes() {
    const $ = getJQuery();
    const scope = normalizeScope(this.getAttribute('scope'));
    const state = $.observable(this.state);
    if (scope !== this.state.scope) {
      this.clearDiscovery();
      state.setProperty('scope', scope);
      state.setProperty('localHost', scope === 'local' ? ` on ${window.location.host}` : '');
    }
    this.setPageSize(this.pageSize);
  }

  private applyQueryFilter() {
    const queryParam = this.getAttribute('query-param')?.trim() ?? '';
    if (this.appliedQueryParam === queryParam) {
      return;
    }
    this.appliedQueryParam = queryParam;
    if (!queryParam) {
      return;
    }
    const value = new URLSearchParams(window.location.search).get(queryParam) ?? '';
    if (this.linked) {
      this.setFilter(value);
    } else {
      this.state.flt = value;
    }
  }

  private setFilter(value: string) {
    this.filterRevision += 1;
    this.cancelReachability();
    getJQuery().observable(this.state).setProperty('flt', value);
  }

  private handleFilterInput = (event: Event) => {
    this.setFilter((event.currentTarget as HTMLInputElement).value);
    this.scheduleRefresh();
  };

  private setPageSize(size: number) {
    getJQuery().observable(this.state).setProperty('end', size);
    if (this.discoveryFilterRevision === this.filterRevision) {
      this.applyRows();
    }
  }

  private handleShowChange = (event: Event) => {
    const value = Number((event.currentTarget as HTMLSelectElement).value);
    this.setPageSize(pageSizes.includes(value) ? value : 20);
    this.restartReachability();
    void this.source?.refresh();
  };

  private handleMoreClick = () => {
    this.setPageSize(nextPageSize(this.state.end));
    this.restartReachability();
    this.scheduleRefresh();
  };

  private handleClick = (event: MouseEvent) => {
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }

    if (target.closest('[data-node-list-more]')) {
      event.preventDefault();
      this.handleMoreClick();
    }
  };

  private scheduleRefresh() {
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
    }

    this.debounceTimer = window.setTimeout(() => {
      this.debounceTimer = null;
      void this.source?.refresh();
    }, searchDebounceMs);
  };

  private rebuildSource() {
    this.disposeSource();

    const scope = this.state.scope;
    const source = registerNodelPollSource<DiscoverySnapshot>({
      key: `nodel-node-list-${NodelNodeList.nextSourceId += 1}`,
      intervalMs: this.pollInterval,
      visibleOnly: true,
      fetcher: async (signal) => {
        const filter = this.state.flt;
        const revision = this.filterRevision;
        const rows = await (scope === 'network' ? this.loadNetworkRows(filter, signal) : this.loadLocalRows(filter, signal));
        if (signal.aborted || scope !== this.state.scope || revision !== this.filterRevision) {
          throw new DOMException('The discovery snapshot was superseded', 'AbortError');
        }
        return { rows, filterRevision: revision };
      }
    });

    this.source = source.subscribe(this, (state: NodelSourceState<DiscoverySnapshot>) => {
      // A source becoming inactive invalidates component-owned asynchronous work immediately.
      const becameActive = state.active && this.lastSourceActive === false;
      this.lastSourceActive = state.active;

      if (!state.active) {
        this.cancelReachability();
        return;
      }

      if (state.error) {
        this.cancelReachability();
        this.setError(state.error);
        this.clearDiscovery();
        this.setLoading(false);
        return;
      }

      // The runtime freezes each emitted snapshot. Reference equality avoids conflating
      // distinct results that happen to share the same millisecond timestamp.
      if (state.data && state.data !== this.acceptedSnapshot && state.data.filterRevision === this.filterRevision) {
        this.acceptedSnapshot = state.data;
        this.acceptDiscoveryRows(state.data.rows);
        this.setError('');
        this.setLoading(false);
      } else if (becameActive && this.acceptedSnapshot) {
        this.restartReachability();
      } else if (state.loading && this.discoveryFilterRevision === null && !this.state.error) {
        this.setLoading(true);
      }
    });
  }

  private disposeSource() {
    this.cancelReachability();
    this.source?.dispose();
    this.source = null;
    this.lastSourceActive = null;
    this.acceptedSnapshot = null;
  }

  private setLoading(loading: boolean) {
    const $ = getJQuery();
    $.observable(this.state).setProperty('loading', loading);
  }

  private setError(error: string) {
    const $ = getJQuery();
    $.observable(this.state).setProperty('error', error);
  }

  private clearDiscovery() {
    this.discoveryFilterRevision = null;
    this.rows = [];
    this.applyRows();
  }

  private applyRows() {
    const $ = getJQuery();
    const current = this.state.lst;
    const desired = this.rows.slice(0, this.state.end);
    const retained = new Set(desired);
    const observable = $.observable(current);
    const collection = this.querySelector('.nodel-node-list-items');
    const rowItem = this.ownerDocument.activeElement?.closest('.nodel-node-list-item')?.parentElement;
    const focused = collection && rowItem?.parentElement === collection
      ? current[Array.from(collection.children).indexOf(rowItem)] : undefined;
    const pivot = focused ? desired.indexOf(focused) : -1;

    for (let index = current.length - 1; index >= 0; index -= 1) {
      if (!retained.has(current[index]!)) observable.remove(index);
    }
    for (let index = 0; index < (pivot < 0 ? desired.length : pivot); index += 1) {
      const row = desired[index]!;
      const existing = current.indexOf(row, index);
      if (existing < 0) observable.insert(index, row);
      else if (existing !== index) observable.move(existing, index);
    }
    if (pivot >= 0) {
      // JsViews moves existing DOM but the browser can blur a detached focused node.
      // Place the rows around the focused anchor instead of moving the anchor itself.
      for (let index = desired.length - 1; index > pivot; index -= 1) {
        const row = desired[index]!;
        const after = current.length - (desired.length - 1 - index);
        const existing = current.indexOf(row);
        if (existing < 0) observable.insert(after, row);
        else if (existing !== after - 1) observable.move(existing, after - 1);
      }
    }
    const state = $.observable(this.state);
    state.setProperty('total', this.rows.length);
    state.setProperty('moreAvailable', this.rows.length > this.state.end);
  }

  private async loadLocalRows(filter: string, signal: AbortSignal): Promise<DiscoveryRow[]> {
    const rest = await getLocalRest({ signal });
    const filtered = Object.entries(rest.nodes ?? {}).filter(([, entry]) => (
      entry.name.toLocaleLowerCase().includes(filter.toLocaleLowerCase())
    ));

    return filtered
      .map(([key, entry]) => this.toLocalRow(key, entry))
      .sort((a, b) => a.sortKey.localeCompare(b.sortKey, undefined, { sensitivity: 'base' }))
      .slice(0, maxRetainedNodeRows);
  }

  private async loadNetworkRows(filter: string, signal: AbortSignal): Promise<DiscoveryRow[]> {
    const entries = await searchNodeUrls(filter, { signal });
    return entries
      .map((entry) => this.toNetworkRow(entry))
      .sort((a, b) => a.sortKey.localeCompare(b.sortKey, undefined, { sensitivity: 'base' }))
      .slice(0, maxRetainedNodeRows);
  }

  private acceptDiscoveryRows(rows: readonly DiscoveryRow[]) {
    this.cancelReachability();
    this.discoveryFilterRevision = this.filterRevision;
    const byKey = new Map<string, NodeListStateItem[]>();
    for (const row of this.rows) {
      const matches = byKey.get(row.key);
      if (matches) matches.push(row);
      else byKey.set(row.key, [row]);
    }
    // Discovery can return multiple rows for one endpoint. Reserve the unchanged
    // occurrences before matching edited occurrences in their prior relative order.
    const reuse = rows.map((row) => {
      const matches = byKey.get(row.key);
      const index = matches?.findIndex((match) => sameDiscoveryFields(match, row)) ?? -1;
      return index < 0 ? undefined : matches?.splice(index, 1)[0];
    });
    this.rows = rows.map((row, index) => {
      const previous = reuse[index] ?? byKey.get(row.key)?.shift();
      const reachability = this.state.scope === 'local' ? 'reachable'
        : previous?.probeHost === row.probeHost ? previous.reachability : 'unknown';
      const next = {
        ...row,
        reachability,
        rowClass: nodeRowClassName(row.navigable, reachability),
        nameClass: nodeNameClassName(row.navigable, reachability)
      };
      if (!previous) return next;
      const view = getJQuery().observable(previous);
      for (const key of Object.keys(next) as (keyof NodeListStateItem)[]) {
        if (previous[key] !== next[key]) view.setProperty(key, next[key]);
      }
      return previous;
    });
    this.applyRows();
    if (this.state.scope === 'network') {
      this.startReachability();
    }
  }

  private restartReachability() {
    if (!this.lastSourceActive || this.state.scope !== 'network' || this.discoveryFilterRevision !== this.filterRevision) {
      return;
    }
    this.cancelReachability();
    this.startReachability();
  }

  private cancelReachability() {
    if (this.currentReachabilityGeneration !== null) {
      this.reachabilityScheduler.cancel(() => true);
    }
    this.currentReachabilityGeneration = null;
  }

  private startReachability() {
    const scope = this.connectionLifecycle.current;
    if (!scope || !this.isConnected || !this.lastSourceActive) {
      return;
    }
    const generation = ++this.reachabilityGeneration;
    const filterRevision = this.filterRevision;
    const controller = new AbortController();
    this.currentReachabilityGeneration = generation;
    const isCurrent = () => this.currentReachabilityGeneration === generation
      && !controller.signal.aborted
      && scope.isCurrent()
      && this.isConnected
      && this.state.scope === 'network'
      && this.filterRevision === filterRevision;
    // Rows are already sorted, so unique hosts of the visible slice appear first.
    const hosts = new Set(this.rows.map((row) => row.probeHost).filter(Boolean));
    this.reachabilityScheduler.submit(Array.from(hosts, (host) => ({
      host,
      controller,
      isCurrent,
      apply: (reachable) => this.applyReachabilityResult(generation, host, reachable)
    })));
  }

  private applyReachabilityResult(generation: number, host: string, reachable: boolean) {
    if (generation !== this.currentReachabilityGeneration) {
      return;
    }
    const reachability = reachable ? 'reachable' : 'unreachable';
    for (const row of this.rows) {
      if (row.probeHost !== host || row.reachability === reachability) continue;
      const view = getJQuery().observable(row);
      view.setProperty('rowClass', nodeRowClassName(row.navigable, reachability));
      view.setProperty('nameClass', nodeNameClassName(row.navigable, reachability));
      view.setProperty('reachability', reachability);
    }
  }

  private toLocalRow(key: string, entry: NodelLocalNodeEntry): DiscoveryRow {
    const name = entry.name || entry.node || '';
    const nodeName = getSimpleName(name);
    const address = safeNavigationHref(entry.address ?? '')
      ?? (isUsableNodeName(name) ? safeNavigationHref(localNodePath(name)) : null);

    return {
      key,
      name,
      address: address ?? '',
      host: '',
      probeHost: '',
      navigable: address !== null,
      sortKey: nodeName,
    };
  }

  private toNetworkRow(entry: NodelNodeUrlEntry): DiscoveryRow {
    const url = safeRemoteNodeUrl(entry.address);
    const address = url?.href ?? canonicalRemoteNodeHref(entry.address);
    if (!address) {
      throw new Error('Network node address is invalid');
    }
    const host = entry.host || remoteNodeDisplayHost(address) || url?.host || getHostFromAddress(address);
    const name = entry.name || entry.node || getSimpleName(address);

    return {
      key: address,
      name,
      address,
      host,
      probeHost: url ? safeHostRestUrl(host)?.host ?? '' : '',
      navigable: url !== null,
      sortKey: entry.node || getSimpleName(name),
    };
  }

}

if (!customElements.get('nodel-node-list')) {
  customElements.define('nodel-node-list', NodelNodeList);
}
