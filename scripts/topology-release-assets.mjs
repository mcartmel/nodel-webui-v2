import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const forbiddenModules = [
  /(?:^|\/)src\/experiments\/konva-canvas\/demo\.ts$/,
  /(?:^|\/)src\/experiments\/konva-canvas\/test-adapter\.ts$/,
  /(?:^|\/)src\/experiments\/konva-canvas\/preview-entry\.ts$/,
  /(?:^|\/)topology-canvas\.html$/
];
const moduleSources = new Map([
  ['v2/licenses/CC-BY-SA-3.0.txt', 'src/experiments/konva-canvas/licenses/CC-BY-SA-3.0.txt'],
  ['v2/licenses/CodeIgniter-MIT.txt', 'src/experiments/konva-canvas/licenses/CodeIgniter-MIT.txt'],
  ['v2/licenses/Konva-MIT.txt', 'node_modules/konva/LICENSE'],
  ['v2/licenses/MPL-2.0.txt', 'LICENSE'],
  ['v2/licenses/topology-simple-name-NOTICE.txt', 'src/experiments/konva-canvas/licenses/topology-simple-name-NOTICE.txt'],
  ['v2/licenses/topology-simple-name-transliterations.json', 'src/experiments/konva-canvas/local-simple-name-transliterations.json']
]);

export function validateTopologyBundleGraph(graph) {
  if (!graph || graph.schemaVersion !== 1 || !Array.isArray(graph.outputs)) throw new Error('Topology release requires a valid bundle graph');
  const byPath = new Map(graph.outputs.map(output => [output.path, output]));
  const stable = byPath.get('v2/nodel-webui.js');
  if (!stable) throw new Error('Topology release bundle graph is missing the stable entry');
  for (const output of graph.outputs) {
    for (const moduleId of [...(output.modules ?? []), ...(output.facadeModuleId ? [output.facadeModuleId] : [])]) {
      if (forbiddenModules.some(pattern => pattern.test(moduleId))) throw new Error(`Standalone/demo module leaked into release graph: ${moduleId}`);
    }
  }
  // The stable entry backs the core pages. Additional v2/entries outputs (for
  // example the component catalogue) are direct HTML entry roots too.
  const eagerRoots = [stable.path, ...graph.outputs
    .filter(output => output.type === 'chunk' && /^v2\/entries\/[^/]+\.js$/.test(output.path))
    .map(output => output.path)];
  for (const root of eagerRoots) {
    const pending = [root];
    const eager = new Set();
    while (pending.length) {
      const path = pending.pop();
      if (eager.has(path)) continue;
      const output = byPath.get(path);
      if (!output) throw new Error(`Eager page entry references missing graph output: ${root} -> ${path}`);
      eager.add(path);
      pending.push(...output.imports);
    }
    if ([...eager].some(path => (byPath.get(path)?.modules ?? []).some(moduleId => /(?:^|\/)node_modules\/konva\//.test(moduleId)))) {
      throw new Error(`Konva leaked into the eager page entry closure: ${root}`);
    }
  }
  if (!graph.outputs.some(output => output.type === 'chunk' && output.modules.some(moduleId => /(?:^|\/)node_modules\/konva\//.test(moduleId)))) {
    throw new Error('Topology release graph is missing the production Konva dependency');
  }
  return true;
}

export async function verifyTopologyReleaseAssets({ projectRoot, distRoot, graphPath }) {
  const root = resolve(projectRoot);
  const dist = resolve(distRoot);
  const graph = JSON.parse(await readFile(resolve(graphPath), 'utf8'));
  validateTopologyBundleGraph(graph);
  for (const [path, sourcePath] of moduleSources) {
    const [actual, source] = await Promise.all([readFile(join(dist, path)), readFile(resolve(root, sourcePath))]);
    if (!actual.equals(source)) throw new Error(`Topology licence/data asset differs from its source: ${path}`);
  }
  return { assets: moduleSources.size, graphOutputs: graph.outputs.length };
}
