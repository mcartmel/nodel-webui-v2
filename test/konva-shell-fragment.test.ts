// @vitest-environment node
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import konvaConfig from '../vite.konva.config';

describe('shared topology shell fragment', () => {
  it('injects the shared markup into standalone HTML during Vite transform', async () => {
    const source = await readFile(resolve(process.cwd(), 'topology-canvas.html'), 'utf8');
    const shell = await readFile(resolve(process.cwd(), 'src/experiments/konva-canvas/topology-shell.html'), 'utf8');
    const plugins = (konvaConfig as unknown as { plugins?: unknown[] }).plugins ?? [];
    const plugin = plugins.find(candidate => candidate !== null && typeof candidate === 'object'
      && 'name' in candidate && candidate.name === 'konva-local-identity-license') as {
        transformIndexHtml?: (html: string) => string | Promise<string>;
      } | undefined;
    expect(plugin?.transformIndexHtml).toBeTypeOf('function');
    const transform = plugin?.transformIndexHtml;
    const transformed = typeof transform === 'function'
      ? await (transform as (html: string) => string | Promise<string>)(source)
      : '';
    expect(transformed).toContain(shell.trim());
    expect(transformed).not.toContain('<!-- topology-shell -->');
    expect(source).toContain('/src/experiments/konva-canvas/topology-map.css');
  });
});
