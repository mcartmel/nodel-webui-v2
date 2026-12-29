import postcss from 'postcss';
import tailwindcss from 'tailwindcss';
import { expect, it } from 'vitest';
import config from '../tailwind.config';

it('scans markup and complete TypeScript strings without treating code as utilities', async () => {
  const { css } = await postcss([tailwindcss({
    ...config,
    content: {
      ...config.content,
      files: [
        { extension: 'html', raw: '<div class="grid"></div>' },
        { extension: 'ts', raw: [
          '// Position this relative to the item.',
          'const ordinal = 0;',
          'const classes = { muted: "text-nodel-muted", emphasis: "!text-left" };',
          'const row = `<div class="p-4 ${!hidden ? "text-sm" : ""} sm:grid-cols-[1fr_2fr]"></div>`;'
        ].join('\n') }
      ]
    }
  })]).process('@tailwind utilities;', { from: undefined });

  for (const selector of ['.grid', '.text-nodel-muted', '.\\!text-left', '.p-4', '.text-sm', '.sm\\:grid-cols-\\[1fr_2fr\\]']) {
    expect(css).toContain(selector);
  }
  for (const selector of ['.relative', '.ordinal', '.\\!hidden']) {
    expect(css).not.toContain(selector);
  }
});
