export const adminDensityPath = 'src/styles/40-core-administration.css';
export const densityMinimum = '--nodel-admin-control-min-height';
const densityVariable = /--nodel-admin-(?:control|textarea)-[\w-]+/;
const densityReference = new RegExp(`var\\(\\s*${densityVariable.source}\\s*(?=[,)])`);
const geometry = /^(?:(?:(?:min|max)-)?(?:height|width|block-size|inline-size)$|(?:padding|margin|inset|grid|gap|row-gap|column-gap|border)(?:-|$)|(?:font-size|line-height|flex-basis|top|right|bottom|left)$)/;

// A base rule and a mode rule use only element names and one mode class. Recognize
// that contract explicitly instead of treating any substring mentioning a host as valid.
function hostScope(selector, hosts) {
  const match = /^(?:([\w-]+)|:is\(\s*([\w\s,-]+)\s*\))(?:\.nodel-controls-(compact|touch))?$/.exec(selector);
  if (!match) return null;
  const matchedHosts = match[1] ? [match[1]] : match[2].split(',').map((name) => name.trim());
  if (matchedHosts.some((host) => !hosts.includes(host))) return null;
  return { hosts: matchedHosts, mode: match[3] ?? 'base' };
}

export function editorDensityFinding(base) {
  const targetsEditor = /\.cm-editor(?![\w-])/.test(
    base.selector.replace(/:(?:not|has)\((?:[^()]|\([^()]*\))*\)/g, '')
  );
  if (!targetsEditor) return null;
  if (base.property.startsWith('--') && densityVariable.test(base.property)
    || geometry.test(base.property) && densityReference.test(base.value)) {
    return { ...base, rule: 'DS-DENSITY-01', expectedRole: 'CodeMirror geometry remains editor-owned', explanation: 'Selector targets the CodeMirror surface or its contents and declares an admin density token or consumes one in geometry.' };
  }
  return null;
}

export function densityContract(declarations, hosts, splitSelectors, fallback) {
  const records = declarations.filter(({ decl }) => decl.prop === densityMinimum);
  const scoped = [];
  const findings = [];
  const anchor = records[0]?.base ?? fallback;
  for (const [order, { decl, base }] of records.entries()) {
    for (const selector of splitSelectors(base.selector)) {
      const scope = hostScope(selector, hosts);
      if (scope) scoped.push({ ...scope, order, important: Boolean(decl.important), base: { ...base, selector } });
      else findings.push({
        ...base, selector, rule: 'DS-DENSITY-01', property: 'density-host-scope', value: base.value,
        expectedRole: 'Only the six eligible admin hosts', explanation: 'Density minimum is assigned outside a recognized, explicitly eligible host selector.'
      });
    }
  }

  const checks = [];
  const winner = (entries) => entries.findLast((entry) => entry.important) ?? entries.at(-1);
  for (const host of hosts) {
    const matchesHost = scoped.filter((entry) => entry.hosts.includes(host));
    const base = winner(matchesHost.filter((entry) => entry.mode === 'base'));
    const compact = winner(matchesHost.filter((entry) => entry.mode === 'compact'));
    const touch = winner(matchesHost.filter((entry) => entry.mode === 'touch'));
    const compactEffective = base?.important && !compact?.important ? base : compact ?? base;
    const property = 'density-host-contract';
    const seen = `compact=${compactEffective?.base.value ?? '(missing)'};touch=${touch?.base.value ?? '(missing)'}`;
    const expected = 'compact=2.25rem;touch=3.5rem';
    checks.push({ rule: 'DS-DENSITY-01', path: anchor.path, line: compactEffective?.base.line ?? anchor.line, selector: host, property, result: seen === expected ? 'pass' : 'finding', observed: seen, expected });
    if (seen !== expected) findings.push({ ...anchor, rule: 'DS-DENSITY-01', selector: host, property, value: seen, expectedRole: expected, explanation: 'Admin host is missing its compact baseline or touch override, or has an unexpected value.' });
    if (!touch || !compactEffective || !compact && !compactEffective.important) continue; // A normal compact base is less specific than a touch class.

    const comparable = matchesHost.every((entry) => entry.base.layer === touch.base.layer && JSON.stringify(entry.base.conditions) === JSON.stringify(touch.base.conditions));
    const touchLast = touch.order > compactEffective.order;
    const tied = compactEffective.mode === 'compact' && touch.important === compactEffective.important;
    const touchWins = comparable && (touch.important === compactEffective.important ? !tied || touchLast : touch.important);
    const observed = comparable ? `touch-last=${touchLast};touch-wins=${touchWins}` : 'different layer or conditions';
    const note = { ...touch.base, rule: 'DS-DENSITY-01', selector: host, property: 'density-precedence-boundary' };
    const expectation = 'Touch wins and is declared last for equal specificity and importance';
    const passes = touchWins && (!tied || touchLast);
    checks.push({ rule: note.rule, path: note.path, line: note.line, selector: host, property: note.property, result: passes ? 'pass' : comparable ? 'finding' : 'unverified', observed, expected: expectation });
    if (!passes) findings.push({ ...note, ...(comparable ? {} : { classification: 'unverified' }), value: observed, expectedRole: expectation,
      explanation: comparable ? 'Touch must win when compact and touch classes are both present on this eligible host.' : 'Cannot compare compact and touch declarations locally when their layer or conditions differ.' });
  }
  return { findings, checks };
}
