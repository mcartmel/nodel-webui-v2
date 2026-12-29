import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { topologyLicenseAssetsPlugin } from './scripts/topology-license-assets.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const portWindowMode = process.env.KONVA_PORT_WINDOW_MODE ?? 'chooser';
if (!['chooser', 'B', 'C', 'D'].includes(portWindowMode)) throw new Error('KONVA_PORT_WINDOW_MODE must be chooser, B, C or D.');

export default defineConfig({
  root,
  base: './',
  define: { __KONVA_PORT_WINDOW_MODE__: JSON.stringify(portWindowMode) },
  // Publish only explicit offline attribution/licence data, not the
  // application's general public tree.
  publicDir: false,
  server: { host: '0.0.0.0' },
  preview: { host: '0.0.0.0' },
  plugins: [{
    name: 'konva-local-identity-license',
    transformIndexHtml(html) {
      const shell = readFileSync(resolve(root, 'src/experiments/konva-canvas/topology-shell.html'), 'utf8');
      return html.replace('<!-- topology-shell -->', shell.trimEnd());
    },
  }, topologyLicenseAssetsPlugin(root)],
  build: {
    outDir: resolve(root, 'build/experiments/konva-canvas'),
    emptyOutDir: true,
    rollupOptions: { input: resolve(root, 'topology-canvas.html') }
  }
});
