// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

const mounts = vi.hoisted(() => ({ mountTopology: vi.fn(() => ({
  storagePathname: '/nodes.html', activate: vi.fn(), suspend: vi.fn(), dispose: vi.fn()
})) }));
vi.mock('../src/experiments/konva-canvas/topology-host', () => mounts);
import '../src/components/nodel-topology';

describe('nodel-topology host adapter', () => {
  afterEach(() => { document.body.replaceChildren(); mounts.mountTopology.mockClear(); });

  it('delegates connect/disconnect lifecycle directly to mountTopology', async () => {
    await customElements.whenDefined('nodel-topology');
    const element = document.createElement('nodel-topology');
    document.body.append(element);
    expect(mounts.mountTopology).toHaveBeenCalledTimes(1);
    expect(mounts.mountTopology).toHaveBeenCalledWith(element);

    element.remove();
    expect(mounts.mountTopology.mock.results[0]?.value.dispose).toHaveBeenCalledTimes(1);
  });

  it('creates one mount per connection and remounts after a real disconnect', () => {
    const element = document.createElement('nodel-topology');
    document.body.append(element);
    element.remove();
    document.body.append(element);
    expect(mounts.mountTopology).toHaveBeenCalledTimes(2);
    expect(mounts.mountTopology.mock.results[0]?.value.dispose).toHaveBeenCalledTimes(1);
  });
});
