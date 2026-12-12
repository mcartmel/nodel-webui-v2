const SOURCE_RULES = new Set([
  'DS-TOKEN-01', 'DS-COLOR-01', 'DS-SPACE-01', 'DS-TYPE-01', 'DS-SHAPE-01', 'DS-ELEVATION-01',
  'DS-DENSITY-01', 'DS-STATE-01', 'DS-MEDIA-01', 'DS-SCOPE-01', 'DS-AES-BOUNDARY',
  'DS-AES-CHROMA', 'DS-AES-NEUTRAL', 'DS-AES-EMPHASIS', 'DS-AES-SELECTION',
  'DS-AES-DISABLED', 'DS-AES-NESTING', 'DS-AES-LABEL', 'DS-AES-RADIUS', 'DS-AES-RAWCOLOR'
]);
const RUNTIME_RULES = new Set(['DS-A11Y-HIT', 'DS-A11Y-GEOMETRY', 'DS-A11Y-CONTRAST', 'DS-A11Y-FOCUS']);
const PATH_GLOB = /[*?{}[\]]/;
const REQUIRED = ['id', 'rule', 'scope', 'property', 'value', 'reason', 'owner', 'evidence', 'reviewDate', 'removalCondition'];

function fail(message) { throw new Error(`Invalid design-audit exception: ${message}`); }
function exactString(value, field) {
  if (typeof value !== 'string' || value.trim() === '') fail(`${field} must be a non-empty string`);
}
function exactScope(value, field, { path = false } = {}) {
  exactString(value, field);
  if (PATH_GLOB.test(value)) fail(`${field} must be exact; wildcards are not allowed`);
  if (path && (value.startsWith('/') || value.split(/[\\/]/).includes('..'))) fail(`${field} must be a repository-relative exact path`);
}

/** Validate the shared bounded source/runtime exception list and return it unchanged. */
export function validateAuditExceptions(exceptions) {
  if (!Array.isArray(exceptions)) fail('top-level value must be an array');
  const ids = new Set();
  for (const item of exceptions) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) fail('each entry must be an object');
    for (const field of REQUIRED) if (item[field] == null || item[field] === '') fail(`missing ${field}`);
    if (!item.scope || typeof item.scope !== 'object' || Array.isArray(item.scope)) fail(`${item.id}.scope must be an object`);
    exactString(item.id, 'id');
    if (ids.has(item.id)) fail(`duplicate id ${item.id}`);
    ids.add(item.id);
    exactString(item.rule, 'rule');
    const source = typeof item.scope.path === 'string';
    const runtime = typeof item.scope.fixture === 'string';
    if (source === runtime) fail(`${item.id} scope must contain exactly one of path or fixture`);
    if (source) {
      if (!SOURCE_RULES.has(item.rule)) fail(`${item.id} uses unsupported source rule ${item.rule}`);
      exactScope(item.scope.path, `${item.id}.scope.path`, { path: true });
      if (Object.hasOwn(item.scope, 'fixture')) fail(`${item.id} source scope cannot include fixture`);
      if (item.scope.selector != null) exactString(item.scope.selector, `${item.id}.scope.selector`);
    } else {
      if (!RUNTIME_RULES.has(item.rule) && !SOURCE_RULES.has(item.rule)) fail(`${item.id} uses unsupported runtime rule ${item.rule}`);
      exactScope(item.scope.fixture, `${item.id}.scope.fixture`);
      if (Object.hasOwn(item.scope, 'path')) fail(`${item.id} runtime scope cannot include path`);
      if (item.scope.theme != null) exactString(item.scope.theme, `${item.id}.scope.theme`);
      exactString(item.selector, `${item.id}.selector`);
    }
    exactString(item.property, `${item.id}.property`);
    exactString(item.value, `${item.id}.value`);
    exactString(item.reason, `${item.id}.reason`);
    exactString(item.owner, `${item.id}.owner`);
    exactString(item.evidence, `${item.id}.evidence`);
    exactString(item.removalCondition, `${item.id}.removalCondition`);
    if (typeof item.reviewDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(item.reviewDate)
      || Number.isNaN(Date.parse(`${item.reviewDate}T00:00:00Z`))
      || new Date(`${item.reviewDate}T00:00:00Z`).toISOString().slice(0, 10) !== item.reviewDate) fail(`${item.id}.reviewDate must be a valid YYYY-MM-DD date`);
  }
  return exceptions;
}

/** Return an exact, correctly discriminated exception match or null. */
export function matchAuditException(finding, exceptions) {
  if (!Array.isArray(exceptions)) return null;
  if (typeof finding.path === 'string') {
    return exceptions.find((item) => item.scope?.path === finding.path && item.rule === finding.rule
      && (item.scope.selector == null || item.scope.selector === finding.selector)
      && item.property === finding.property && item.value === finding.value) ?? null;
  }
  if (typeof finding.fixture === 'string') {
    return exceptions.find((item) => item.scope?.fixture === finding.fixture
      && (item.scope.theme == null || item.scope.theme === finding.theme)
      && item.rule === finding.rule && item.selector === finding.selector
      && item.property === finding.property && item.value === finding.value) ?? null;
  }
  return null;
}

export const auditExceptionRuleIds = Object.freeze({ source: [...SOURCE_RULES], runtime: [...RUNTIME_RULES] });
