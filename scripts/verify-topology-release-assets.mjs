import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyTopologyReleaseAssets } from './topology-release-assets.mjs';

export async function main({ projectRoot = process.cwd(), distRoot, profile = 'free' } = {}) {
  if (!['free', 'pro-local'].includes(profile)) throw new Error('Topology release profile must be free or pro-local');
  const root = resolve(projectRoot);
  return verifyTopologyReleaseAssets({
    projectRoot: root,
    distRoot: resolve(root, distRoot ?? (profile === 'pro-local' ? 'build/pro-dist' : 'dist')),
    graphPath: resolve(root, profile === 'pro-local' ? 'build/pro-reports/bundle-graph.json' : 'build/bundle-graph.json')
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const options = {};
  for (let index = 0; index < args.length; index += 1) {
    const key = args[index];
    if (!['--dist', '--profile'].includes(key) || !args[index + 1]) throw new Error(`Invalid topology asset check argument: ${key}`);
    if (key === '--dist') options.distRoot = args[++index];
    else options.profile = args[++index];
  }
  main(options).then(report => console.log(`Verified ${report.assets} topology licence/data assets and ${report.graphOutputs} release graph outputs.`)).catch(error => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
