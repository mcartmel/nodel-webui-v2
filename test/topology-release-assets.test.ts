import { describe, expect, it } from 'vitest';
import { validateTopologyBundleGraph, type TopologyBundleGraph, type TopologyGraphOutput } from '../scripts/topology-release-assets.mjs';

function graph(outputs: TopologyGraphOutput[]): TopologyBundleGraph {
  return { schemaVersion: 1, outputs };
}
const chunk = (path: string, modules: string[], imports: string[] = [], dynamicImports: string[] = []): TopologyGraphOutput => ({
  path, type: 'chunk', bytes: 100, facadeModuleId: null, modules, imports, dynamicImports
});

describe('topology release asset graph', () => {
  it('keeps Konva lazy and allows the shared real geometry module', () => {
    expect(validateTopologyBundleGraph(graph([
      chunk('v2/nodel-webui.js', ['src/features/topology/entry.ts', 'src/experiments/konva-canvas/fixture.ts'], [], ['v2/chunks/topology.js']),
      chunk('v2/chunks/topology.js', ['src/components/nodel-topology.ts'], [], ['v2/chunks/konva.js']),
      chunk('v2/chunks/konva.js', ['node_modules/konva/lib/index.js'])
    ]))).toBe(true);
  });

  it.each([
    'src/experiments/konva-canvas/demo.ts',
    'src/experiments/konva-canvas/test-adapter.ts',
    'src/experiments/konva-canvas/preview-entry.ts',
    'topology-canvas.html'
  ])('rejects standalone-only module %s', (moduleId) => {
    expect(() => validateTopologyBundleGraph(graph([
      chunk('v2/nodel-webui.js', ['src/main.ts']),
      chunk('v2/chunks/topology.js', [moduleId])
    ]))).toThrow(/Standalone\/demo module leaked/);
  });

  it('rejects Konva in the stable eager entry closure', () => {
    expect(() => validateTopologyBundleGraph(graph([
      chunk('v2/nodel-webui.js', ['src/main.ts'], ['v2/chunks/eager.js']),
      chunk('v2/chunks/eager.js', ['node_modules/konva/lib/index.js'])
    ]))).toThrow(/Konva leaked into the eager page entry closure: v2\/nodel-webui\.js/);
  });

  it('checks extra HTML entry roots for eager Konva leakage', () => {
    expect(() => validateTopologyBundleGraph(graph([
      chunk('v2/nodel-webui.js', ['src/main.ts']),
      chunk('v2/entries/components.js', ['src/catalogue/component-reference.ts'], ['v2/chunks/shared.js']),
      chunk('v2/chunks/shared.js', ['node_modules/konva/lib/index.js'])
    ]))).toThrow(/Konva leaked into the eager page entry closure: v2\/entries\/components.js/);
  });
});
