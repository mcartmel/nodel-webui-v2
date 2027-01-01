import { installControlRuntime, type NodelControlSignalState } from '../src/data/control-runtime';
import '../src/components/nodel-markdown';
import { sanitizeHtml } from '../src/utils/markdown';
import { flush } from './helpers';

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('Expected test fixture value');
  return value;
}

describe('nodel-markdown', () => {
  let listener: ((state: NodelControlSignalState) => void) | null = null;
  let dispose: () => void;
  let restoreRuntime: (() => void) | null = null;

  beforeEach(() => {
    document.body.innerHTML = '';
    dispose = vi.fn<() => void>();
    listener = null;
    restoreRuntime = installControlRuntime({
      callAction: vi.fn(),
      subscribeSignals: (_element, nextListener) => {
        listener = nextListener;
        nextListener({ loading: true, connected: false, error: '', entries: [] });
        return { dispose };
      }
    });
  });

  afterEach(() => {
    document.body.innerHTML = '';
    restoreRuntime?.();
    restoreRuntime = null;
  });

  it('renders sanitized literal Markdown and safe links', async () => {
    document.body.innerHTML = `<nodel-markdown value="# Heading&#10;&#10;[Safe](/docs)&#10;&#10;&lt;a href='javascript:alert(1)' target='_blank'&gt;Unsafe&lt;/a&gt;&#10;&#10;&lt;a href='java&amp;#10;script:alert(1)'&gt;Obfuscated&lt;/a&gt;&#10;&#10;&lt;script&gt;bad()&lt;/script&gt;"></nodel-markdown>`;
    await flush();
    const component = document.querySelector('nodel-markdown')!;

    expect(component.querySelector('h1')?.textContent).toBe('Heading');
    expect(component.querySelector<HTMLAnchorElement>('a[href="/docs"]')).not.toBeNull();
    expect(Array.from(component.querySelectorAll('a')).find((anchor) => anchor.textContent === 'Unsafe')?.hasAttribute('href')).toBe(false);
    expect(Array.from(component.querySelectorAll('a')).find((anchor) => anchor.textContent === 'Obfuscated')?.hasAttribute('href')).toBe(false);
    expect(component.querySelector('script')).toBeNull();
    expect(component.textContent).not.toContain('bad()');
  });

  it('adds opener protections to safe blank-target links', () => {
    const output = document.createElement('div');
    output.innerHTML = sanitizeHtml('<a href="https://example.test/docs" target="_blank" rel="external opener">External</a>');
    const anchor = output.querySelector('a')!;

    expect(anchor.getAttribute('href')).toBe('https://example.test/docs');
    expect(anchor.getAttribute('target')).toBe('_blank');
    expect(anchor.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('strips global styling classes and only keeps constrained code-language classes', async () => {
    document.body.innerHTML = `<nodel-markdown value="&lt;span class='nodel-connectivity-backdrop fixed inset-0'&gt;Overlay&lt;/span&gt;&#10;&#10;&lt;code class='language-typescript'&gt;safe&lt;/code&gt;&#10;&#10;&lt;code class='nodel-panel language-js'&gt;mixed&lt;/code&gt;"></nodel-markdown>`;
    await flush();
    const component = document.querySelector('nodel-markdown')!;
    const span = component.querySelector('span');
    const codes = component.querySelectorAll('code');

    expect(span?.textContent).toBe('Overlay');
    expect(span?.hasAttribute('class')).toBe(false);
    expect(required(codes[0]).getAttribute('class')).toBe('language-typescript');
    expect(required(codes[1]).hasAttribute('class')).toBe(false);
  });

  it('uses constrained overflow tokens and a plain-text empty fallback', async () => {
    document.body.innerHTML = '<nodel-markdown max-height="md"></nodel-markdown>';
    await flush();
    const component = document.querySelector('nodel-markdown')!;

    expect(component.getAttribute('data-max-height')).toBe('md');
    expect(component.querySelector('.nodel-markdown-region')).not.toBeNull();
    expect(component.querySelector('[role="status"]')?.textContent).toBe('No content available.');

    component.setAttribute('max-height', '47rem');
    expect(component.getAttribute('data-max-height')).toBe('none');
  });

  it('shows loading and error text and reflects signal Markdown safely', async () => {
    document.body.innerHTML = '<nodel-markdown signal="PanelContent" max-height="sm"></nodel-markdown>';
    await flush();
    const component = document.querySelector('nodel-markdown')!;
    expect(component.querySelector('[role="status"]')?.textContent).toBe('Loading content...');
    expect(component.querySelector('.nodel-markdown-region')?.getAttribute('aria-busy')).toBe('true');

    listener?.({
      loading: false,
      connected: true,
      error: '',
      entries: [{ seq: 1, timestamp: '', source: 'local', type: 'event', alias: 'PanelContent', arg: '**Ready** <img src=x onerror=alert(1)>' }]
    });
    await flush();
    expect(component.querySelector('strong')?.textContent).toBe('Ready');
    expect(component.querySelector('img')).toBeNull();
    expect(component.querySelector('.nodel-markdown-region')?.getAttribute('aria-busy')).toBe('false');

    listener?.({ loading: false, connected: false, error: 'offline', entries: [] });
    expect(component.querySelector('[role="alert"]')?.textContent).toBe('Content unavailable.');
  });

  it('preserves source state on equivalent bindings but resets it on changes and removal', () => {
    document.body.innerHTML = '<nodel-markdown signal="PanelContent" value="**Fallback**"></nodel-markdown>';
    const component = document.querySelector('nodel-markdown')!;
    const region = component.querySelector('.nodel-markdown-region')!;

    component.setAttribute('signal', 'Panel Content');
    expect(region.getAttribute('aria-busy')).toBe('true');
    expect(component.querySelector('[role="status"]')?.textContent).toBe('Loading content...');

    listener?.({ loading: false, connected: true, error: '', entries: [] });
    component.removeAttribute('value');
    component.setAttribute('signal', 'PanelContent');
    expect(region.getAttribute('aria-busy')).toBe('false');
    expect(component.querySelector('[role="status"]')?.textContent).toBe('No content available.');

    component.setAttribute('value', '**Fallback**');
    listener?.({ loading: false, connected: false, error: 'offline', entries: [] });
    component.setAttribute('signal', 'Panel Content');
    expect(component.querySelector('[role="alert"]')?.textContent).toBe('Content unavailable.');
    expect(dispose).not.toHaveBeenCalled();

    component.setAttribute('signal', 'Other Content');
    expect(region.getAttribute('aria-busy')).toBe('true');
    expect(component.querySelector('[role="alert"]')).toBeNull();
    expect(dispose).toHaveBeenCalledOnce();

    component.removeAttribute('signal');
    expect(region.getAttribute('aria-busy')).toBe('false');
    expect(component.querySelector('strong')?.textContent).toBe('Fallback');
    expect(dispose).toHaveBeenCalledTimes(2);
  });

  it('subscribes to signal names with U+FEFF exactly', async () => {
    document.body.innerHTML = '<nodel-markdown signal=" \u00a0Status\uFEFF\u00a0 "></nodel-markdown>';
    await flush();
    const component = document.querySelector('nodel-markdown')!;

    listener?.({ loading: false, connected: true, error: '', entries: [{ seq: 1, timestamp: '', source: 'local', type: 'event', alias: 'Status', arg: '**Wrong**' }] });
    await flush();
    expect(component.querySelector('strong')).toBeNull();

    listener?.({ loading: false, connected: true, error: '', entries: [{ seq: 2, timestamp: '', source: 'local', type: 'event', alias: 'Status\uFEFF', arg: '**Exact**' }] });
    await flush();
    expect(component.querySelector('strong')?.textContent).toBe('Exact');
  });

  it('renders a value delivered synchronously on initial subscription and on rebind', async () => {
    restoreRuntime?.();
    let replayAlias = 'PanelContent';
    restoreRuntime = installControlRuntime({
      callAction: vi.fn(),
      subscribeSignals: (_element, nextListener) => {
        nextListener({
          loading: false,
          connected: true,
          error: '',
          entries: [{ seq: 1, timestamp: '', source: 'local', type: 'event', alias: replayAlias, arg: `## ${replayAlias} ready` }]
        });
        return { dispose() {} };
      }
    });
    document.body.innerHTML = '<nodel-markdown signal="PanelContent"></nodel-markdown>';
    await flush();

    const component = document.querySelector('nodel-markdown')!;
    expect(component.querySelector('h2')?.textContent).toBe('PanelContent ready');
    expect(document.querySelector('.nodel-markdown-region')?.getAttribute('aria-busy')).toBe('false');

    replayAlias = 'OtherContent';
    component.removeAttribute('value');
    component.setAttribute('signal', 'Other Content');
    expect(component.querySelector('h2')?.textContent).toBe('OtherContent ready');
    expect(document.querySelector('.nodel-markdown-region')?.getAttribute('aria-busy')).toBe('false');

    (component as unknown as { connectedCallback(): void }).connectedCallback();
    expect(component.querySelector('h2')?.textContent).toBe('OtherContent ready');
    expect(document.querySelector('.nodel-markdown-region')?.getAttribute('aria-busy')).toBe('false');
  });

  it('disposes its signal subscription and clears source state when reconnecting without bindings', async () => {
    document.body.innerHTML = '<nodel-markdown signal="PanelContent"></nodel-markdown>';
    await flush();
    const component = document.querySelector('nodel-markdown')!;
    listener?.({ loading: false, connected: false, error: 'offline', entries: [] });
    component.remove();
    expect(dispose).toHaveBeenCalledOnce();

    component.removeAttribute('signal');
    document.body.append(component);
    expect(component.querySelector('[role="status"]')?.textContent).toBe('No content available.');
  });
});
