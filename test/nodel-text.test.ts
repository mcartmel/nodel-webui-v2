import { flush } from './helpers';

const activityMock = vi.hoisted(() => ({
  listeners: [] as Array<(state: any) => void>,
  dispose: vi.fn()
}));

vi.mock('../src/data/node-activity-source', () => ({
  subscribeNodeActivity: vi.fn((_element: HTMLElement, listener: (state: any) => void) => {
    activityMock.listeners.push(listener);
    return { dispose: activityMock.dispose };
  })
}));

import '../src/components/nodel-text';

describe('nodel-text', () => {
  beforeEach(() => {
    activityMock.listeners = [];
    activityMock.dispose.mockClear();
    document.body.innerHTML = '<nodel-text>Default text</nodel-text>';
  });

  it('renders default body text styling state', async () => {
    await customElements.whenDefined('nodel-text');
    await Promise.resolve();

    const text = document.querySelector('nodel-text') as HTMLElement;
    expect(text.dataset.tone).toBe('muted');
    expect(text.dataset.size).toBe('sm');
    expect(text.dataset.surface).toBe('none');
    expect(text.style.getPropertyValue('--nodel-text-color')).toContain('rgb(var(--nodel-muted))');
    expect(text.textContent).toContain('Default text');
  });

  it('applies card surface and custom tone/size', async () => {
    document.body.innerHTML = '<nodel-text tone="info" size="xl" surface="card">Card text</nodel-text>';
    await customElements.whenDefined('nodel-text');
    await Promise.resolve();

    const text = document.querySelector('nodel-text') as HTMLElement;
    expect(text.dataset.tone).toBe('info');
    expect(text.dataset.size).toBe('xl');
    expect(text.dataset.surface).toBe('card');
    expect(text.style.getPropertyValue('--nodel-text-padding')).toBe('1rem');
    expect(text.style.getPropertyValue('--nodel-text-background')).toContain('var(--nodel-card-background)');
  });

  it('supports warning and danger tones', async () => {
    document.body.innerHTML = '<nodel-text tone="warning">Warning</nodel-text><nodel-text tone="danger">Danger</nodel-text>';
    await customElements.whenDefined('nodel-text');
    await Promise.resolve();

    const texts = Array.from(document.querySelectorAll('nodel-text')) as HTMLElement[];
    expect(texts.map((text) => text.dataset.tone)).toEqual(['warning', 'danger']);
  });

  it('updates text from matching local signal activity', async () => {
    document.body.innerHTML = '<nodel-text signal="Status">Waiting</nodel-text>';
    await customElements.whenDefined('nodel-text');
    await flush();

    activityMock.listeners[0]?.({
      loading: false,
      connected: true,
      error: '',
      batch: {
        items: [
          {
            entry: {
              seq: 1,
              timestamp: '2026-05-30T00:00:00Z',
              source: 'local',
              type: 'event',
              alias: 'Status',
              arg: 'Online'
            },
            changed: true,
            live: true
          }
        ],
        replace: false,
        transport: 'websocket',
        nextSeq: 2
      }
    });

    expect(document.querySelector('nodel-text')?.textContent).toBe('Online');
  });

  it('matches spaced authored aliases like the compact control alias', async () => {
    document.body.innerHTML = '<nodel-text signal="Device Temp">Waiting</nodel-text><nodel-text signal="DeviceTemp">Waiting</nodel-text><nodel-text signal="device temp">Waiting</nodel-text><nodel-text>unbound</nodel-text>';
    await customElements.whenDefined('nodel-text');
    await flush();

    activityMock.listeners.forEach((listener) => listener({
      loading: false,
      connected: true,
      error: '',
      batch: {
        items: [{
          entry: {
            seq: 1,
            timestamp: '2026-05-30T00:00:00Z',
            source: 'local',
            type: 'event',
            alias: 'DeviceTemp',
            arg: 20.5
          },
          changed: true,
          live: false
        }],
        replace: false,
        transport: 'history',
        nextSeq: 2
      }
    }));

    activityMock.listeners.forEach((listener) => listener({
      loading: false,
      connected: true,
      error: '',
      batch: {
        items: [
          { entry: { seq: 2, timestamp: '2026-05-30T00:00:00Z', source: 'local', type: 'event', alias: 'DeviceTemperature', arg: 'wrong' }, changed: true, live: true },
          { entry: { seq: 3, timestamp: '2026-05-30T00:00:00Z', source: 'remote', type: 'event', alias: 'DeviceTemp', arg: 'wrong' }, changed: true, live: true },
          { entry: { seq: 4, timestamp: '2026-05-30T00:00:00Z', source: 'local', type: 'action', alias: 'DeviceTemp', arg: 'wrong' }, changed: true, live: true }
        ],
        replace: false,
        transport: 'websocket',
        nextSeq: 5
      }
    }));

    expect(Array.from(document.querySelectorAll('nodel-text'), (text) => text.textContent)).toEqual(['20.5', '20.5', '20.5', 'unbound']);
    expect(activityMock.listeners).toHaveLength(3);
  });
});
