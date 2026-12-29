import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const sourceFiles = [
  ['CC-BY-SA-3.0.txt', 'src/experiments/konva-canvas/licenses/CC-BY-SA-3.0.txt'],
  ['CodeIgniter-MIT.txt', 'src/experiments/konva-canvas/licenses/CodeIgniter-MIT.txt'],
  ['topology-simple-name-NOTICE.txt', 'src/experiments/konva-canvas/licenses/topology-simple-name-NOTICE.txt'],
  ['MPL-2.0.txt', 'LICENSE'],
  ['Konva-MIT.txt', 'node_modules/konva/LICENSE'],
  ['topology-simple-name-transliterations.json', 'src/experiments/konva-canvas/local-simple-name-transliterations.json']
];

/** Emit the offline notices and editable SimpleName data identically in every build profile. */
export function topologyLicenseAssetsPlugin(projectRoot) {
  return {
    name: 'nodel-topology-license-assets',
    generateBundle() {
      for (const [fileName, sourcePath] of sourceFiles) {
        this.emitFile({
          type: 'asset',
          fileName: `v2/licenses/${fileName}`,
          source: readFileSync(resolve(projectRoot, sourcePath), 'utf8')
        });
      }
    }
  };
}
