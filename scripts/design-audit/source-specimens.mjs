import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { adminDensityPath } from './source-density.mjs';

const directoryStyles = 'src/styles/40-core-administration.css';
const foundationStyles = 'src/styles/10-semantic-foundation.css';
const directoryRow = "[data-row]:has(> :only-child[data-span='12'] > [data-column] > :is(nodel-node-list, nodel-add-node))";
const baseStyles = 'src/styles/00-tokens-base.css';
const publicStyles = 'src/styles/20-public-controls.css';
const pilot = 'e2e/design-audit/pilot.spec.ts';
const components = /(?:^|[^\w-])(?:nodel-control-grid|nodel-button|nodel-toggle|nodel-select|nodel-stepper|nodel-pad|nodel-palette|nodel-fader)(?![\w-])/;

function stylesheetCheck(styleRoots, file, selector, property, expected) {
  const entry = styleRoots.find(({ relative }) => relative === file);
  let match;
  entry?.root.walkDecls(property, (decl) => {
    if (!match && decl.parent?.selector === selector) match = decl;
  });
  const observed = match?.value ?? '(not found)';
  return { path: file, line: match?.source.start.line ?? null, selector, property, result: observed === expected ? 'pass' : 'finding', observed, expected };
}

async function templateCheck(rootDir, file, marker) {
  const text = await readFile(path.join(rootDir, file), 'utf8');
  const line = text.split('\n').findIndex((entry) => entry.includes(marker)) + 1;
  return { path: file, line: line || null, property: 'markup marker', result: line ? 'pass' : 'finding', observed: line ? marker : '(not found)', expected: marker };
}

function sourceCase(checks, findings) {
  return { status: findings.length > 0 || checks.some(({ result }) => result === 'finding') ? 'findings' : checks.some(({ result }) => result === 'unverified') ? 'unverified' : 'pass', checks, findings };
}

export async function reportSpecimens(rootDir, styleRoots, sourceChecks, findings) {
  const bindingsChecks = sourceChecks.filter(({ selector }) => selector === 'nodel-bindings');
  const selectors = (finding, pattern) => pattern.test(finding.selector ?? '');
  const specimens = {
    'node-list': sourceCase([
      await templateCheck(rootDir, 'nodes.html', '<nodel-node-list scope="local"'),
      stylesheetCheck(styleRoots, foundationStyles, directoryRow, 'gap', '0'),
      await templateCheck(rootDir, 'src/components/nodel-node-list.ts', '<p class="nodel-node-list-total'),
      await templateCheck(rootDir, 'src/components/nodel-node-list.ts', 'data-link="text{:host}"'),
      await templateCheck(rootDir, 'src/components/nodel-node-list.ts', 'alt="" aria-hidden="true" data-link="host{:host}"'),
      await templateCheck(rootDir, 'src/components/nodel-node-list.ts', 'role="img" aria-label="Unreachable" title="Unreachable"'),
      await templateCheck(rootDir, 'src/components/nodel-node-list.ts', 'flex min-h-11 min-w-0 w-full items-center'),
      await templateCheck(rootDir, 'src/components/nodel-node-list.ts', "aria-disabled{:navigable ? null : 'true'}"),
      stylesheetCheck(styleRoots, directoryStyles, '.nodel-node-list', 'overflow-wrap', 'anywhere'),
      stylesheetCheck(styleRoots, directoryStyles, '.nodel-node-list-items > li + li', 'border-top', '1px solid rgb(var(--nodel-fg) / 0.15)'),
      stylesheetCheck(styleRoots, directoryStyles, '.nodel-node-list-item[href]:is(:hover, :active)', 'background', 'rgb(var(--nodel-fg) / 0.15)'),
      stylesheetCheck(styleRoots, directoryStyles, '.nodel-node-list-item:not(:hover, :focus-visible) .nodel-node-list-name', 'text-decoration-line', 'none')
    ], findings.filter((finding) => finding.path === 'nodes.html' || finding.path === 'src/components/nodel-node-list.ts'
      || (finding.path === directoryStyles && selectors(finding, /\.nodel-node-list(?:-items?)?(?![\w-])/))
      || (finding.path === foundationStyles && finding.selector === directoryRow))),
    'config-bindings': sourceCase([
      await templateCheck(rootDir, 'nodel.html', '<nodel-bindings>'),
      ...bindingsChecks
    ], findings.filter((finding) => finding.path === 'src/components/nodel-bindings.ts' || (finding.path === adminDensityPath && selectors(finding, /nodel-bindings(?![\w-])|\.nodel-bindings-/)))),
    'authored-touch-panel': sourceCase([
      stylesheetCheck(styleRoots, baseStyles, 'nodel-control-grid', 'grid-auto-rows', 'minmax(var(--nodel-control-min-height, 3.5rem), auto)')
    ], findings.filter((finding) => [baseStyles, publicStyles, 'src/styles/10-semantic-foundation.css'].includes(finding.path) && selectors(finding, components)))
  };
  for (const fixture of ['mechanics-specimens-good', 'mechanics-specimens-bad', 'mechanics-specimens-excepted', 'mechanics-specimens-focus', 'forced-color-focus-probe']) {
    specimens[fixture] = {
      status: 'not-applicable',
      checks: [{ path: pilot, property: 'source scope', result: 'not-applicable', observed: 'in-memory rendered calibration fixture', expected: 'not part of the positive production source scan' }],
      findings: []
    };
  }
  return specimens;
}
