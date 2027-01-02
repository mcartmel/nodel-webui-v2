const tagName = /^nodel-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const attributeName = /^(?:[a-z0-9][a-z0-9-]*|data-\*)$/;
const eventName = /^[a-z][a-z0-9]+(?:-[a-z0-9]+)+$/;
const semanticVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const audiences = new Set(['custom', 'core', 'internal']);
const registrations = new Set(['eager', 'lazy', 'auto-host']);
const completions = new Set(['recommended', 'advanced', 'hidden']);
const consumptions = new Set(['observed', 'initialization', 'parent', 'contextual-child', 'wildcard']);
const lifecycles = new Set(['dynamic', 'initialization']);
const valueTypes = new Set(['boolean', 'presence-or-text', 'string', 'binding', 'enum', 'enum-or-string', 'number', 'integer', 'template-data']);
const aggregations = new Set(['any', 'all']);
const payloadAttributeName = /^[a-z0-9][a-z0-9-]*$/;
const argumentTypes = ['string', 'number', 'boolean', 'json'];
const textAttributes = ['string', 'enum', 'enum-or-string'];

function record(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function exactKeys(value, required, optional = []) {
  if (!record(value)) return false;
  const keys = Object.keys(value);
  return required.every((key) => keys.includes(key)) && keys.every((key) => required.includes(key) || optional.includes(key));
}
function unique(values) { return new Set(values).size === values.length; }
function fail(path, message) { throw new Error(`Component contract ${path}: ${message}`); }
function requireCondition(condition, path, message) { if (!condition) fail(path, message); }
function stringArray(value, path) {
  requireCondition(Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === 'string' && item.length > 0) && unique(value), path, 'must be a unique non-empty string array');
}

function validateNumeric(value, path) {
  requireCondition(exactKeys(value, [], ['integer', 'normalizesToInteger', 'min', 'exclusiveMin', 'max', 'unit', 'clamp']), path, 'has invalid numeric keys');
  for (const key of ['integer', 'normalizesToInteger', 'exclusiveMin', 'clamp']) if (value[key] !== undefined) requireCondition(typeof value[key] === 'boolean', `${path}.${key}`, 'must be boolean');
  for (const key of ['min', 'max']) if (value[key] !== undefined) requireCondition(typeof value[key] === 'number' && Number.isFinite(value[key]), `${path}.${key}`, 'must be finite');
  if (value.unit !== undefined) requireCondition(typeof value.unit === 'string' && value.unit.length > 0, `${path}.unit`, 'must be non-empty');
  if (value.min !== undefined && value.max !== undefined) requireCondition(value.min < value.max || (value.min === value.max && !value.exclusiveMin), path, 'has an invalid range');
}

function attributeRef(name, path, attributes, types) {
  requireCondition(typeof name === 'string' && payloadAttributeName.test(name), path, 'must be an attribute name');
  if (attributes) {
    requireCondition(attributes.has(name), path, 'references an absent attribute');
    if (types) requireCondition(types.includes(attributes.get(name).valueType), path, 'references an attribute of the wrong type');
  }
}
function metadataList(value, path) {
  stringArray(value, path);
  requireCondition(value.every((item) => item.trim()), path, 'must not contain whitespace-only strings');
}
function attributeList(value, path, attributes, types) {
  metadataList(value, path);
  for (const name of value) attributeRef(name, path, attributes, types);
}
function attributeMatch(match, path, attributes) {
  requireCondition(exactKeys(match, ['attribute', 'values'], ['normalize']), path, 'invalid attribute match');
  attributeRef(match.attribute, `${path}.attribute`, attributes, textAttributes);
  metadataList(match.values, `${path}.values`);
  requireCondition(match.normalize === undefined || match.normalize === 'trim-lowercase', `${path}.normalize`, 'invalid mode');
}

function validatePayloadRule(rule, path, attributes, allowArgType = true, depth = 0, elements, element) {
  requireCondition(record(rule) && depth <= 12, path, 'must be a payload rule object');
  if (rule.kind === 'boolean') {
    requireCondition(exactKeys(rule, ['kind']), path, 'has invalid keys');
    return;
  }
  if (rule.kind === 'scalar') {
    requireCondition(exactKeys(rule, ['kind', 'valueType']), path, 'has invalid keys');
    requireCondition(['string', 'number', 'boolean', 'json'].includes(rule.valueType), `${path}.valueType`, 'is invalid');
    return;
  }
  if (rule.kind === 'structured') {
    requireCondition(exactKeys(rule, ['kind', 'valueType']), path, 'has invalid keys');
    requireCondition(rule.valueType === 'object' || rule.valueType === 'array', `${path}.valueType`, 'is invalid');
    return;
  }
  if (rule.kind === 'default') {
    requireCondition(exactKeys(rule, ['kind', 'rule'], ['unlessPresent']), path, 'has invalid keys');
    requireCondition(!allowArgType, `${path}.kind`, 'default is only valid for signal payloads');
    requireCondition(record(rule.rule) && (rule.rule.kind === 'argument' || rule.rule.kind === 'choice'), `${path}.rule`, 'must be an argument or choice rule');
    validatePayloadRule(rule.rule, `${path}.rule`, attributes, true, depth + 1, elements, element);
    if (rule.unlessPresent !== undefined) attributeList(rule.unlessPresent, `${path}.unlessPresent`, attributes);
    return;
  }
  if (rule.kind === 'none' || rule.kind === 'ambiguous') {
    requireCondition(exactKeys(rule, ['kind', 'reason']), path, 'has invalid keys');
    requireCondition(typeof rule.reason === 'string' && rule.reason.trim().length > 0, `${path}.reason`, 'is required');
    return;
  }
  if (rule.kind === 'choice') {
    requireCondition(exactKeys(rule, ['kind', 'source', 'open'], ['childTag', 'valueAttribute', 'fallbackAttributes', 'textFallback', 'argTypeAttribute', 'optionsAttribute', 'dynamicTarget', 'deselectAttribute', 'formatAttribute', 'picker']), path, 'has invalid keys');
    requireCondition(rule.source === 'options' || rule.source === 'children', `${path}.source`, 'is invalid');
    requireCondition(typeof rule.open === 'boolean', `${path}.open`, 'must be boolean');
    if (rule.childTag !== undefined) requireCondition(rule.source === 'children' && typeof rule.childTag === 'string' && tagName.test(rule.childTag) && (!elements || elements.has(rule.childTag)), `${path}.childTag`, 'invalid child reference');
    const child = elements?.get(rule.childTag);
    const childAttributes = child && new Map(child.attributes.map((attribute) => [attribute.name, attribute]));
    requireCondition(rule.childTag || (rule.valueAttribute === undefined && rule.fallbackAttributes === undefined), path, 'child value attributes require childTag');
    if (rule.textFallback !== undefined) requireCondition(rule.textFallback === 'static-unless-bound' && rule.source === 'children' && rule.childTag, `${path}.textFallback`, 'invalid child text fallback');
    if (rule.valueAttribute !== undefined) attributeRef(rule.valueAttribute, `${path}.valueAttribute`, childAttributes, textAttributes);
    if (rule.fallbackAttributes !== undefined) attributeList(rule.fallbackAttributes, `${path}.fallbackAttributes`, childAttributes, textAttributes);
    for (const field of ['argTypeAttribute', 'formatAttribute', 'optionsAttribute', 'deselectAttribute']) if (rule[field] !== undefined) attributeRef(rule[field], `${path}.${field}`, attributes, field === 'optionsAttribute' ? ['binding'] : field === 'deselectAttribute' ? ['boolean'] : textAttributes);
    if (rule.dynamicTarget !== undefined) {
      requireCondition(typeof rule.dynamicTarget === 'string' && payloadAttributeName.test(rule.dynamicTarget), `${path}.dynamicTarget`, 'invalid target');
      if (element) {
        const matches = ({ targets }) => targets.some(({ name, aggregations, payload }) => name === rule.dynamicTarget && !aggregations.length && payload?.kind === 'structured' && payload.valueType === 'array');
        requireCondition(element.signalBindings.some(matches), `${path}.dynamicTarget`, 'must reference an unaggregated array target');
        if (rule.optionsAttribute !== undefined) requireCondition(element.signalBindings.some((binding) => binding.attribute === rule.optionsAttribute && (binding.defaultTarget === undefined || binding.defaultTarget === rule.dynamicTarget) && matches(binding)), `${path}.optionsAttribute`, 'must default to the dynamic target');
      }
    }
    if (rule.picker !== undefined) {
      requireCondition(exactKeys(rule.picker, ['attribute', 'value'], ['excludesAny']), `${path}.picker`, 'invalid picker');
      attributeRef(rule.picker.attribute, `${path}.picker.attribute`, attributes, textAttributes);
      requireCondition(typeof rule.picker.value === 'string' && rule.picker.value.trim(), `${path}.picker.value`, 'is required');
      if (rule.picker.excludesAny !== undefined) attributeList(rule.picker.excludesAny, `${path}.picker.excludesAny`, attributes);
    }
    return;
  }
  if (rule.kind === 'argument') {
    requireCondition(exactKeys(rule, ['kind', 'attribute'], ['argTypeAttribute', 'defaultValue', 'alternatives']), path, 'has invalid keys');
    requireCondition(allowArgType, path, 'argument is only valid for actions');
    attributeRef(rule.attribute, `${path}.attribute`, attributes, textAttributes);
    if (rule.argTypeAttribute !== undefined) attributeRef(rule.argTypeAttribute, `${path}.argTypeAttribute`, attributes, textAttributes);
    requireCondition(rule.defaultValue === undefined || typeof rule.defaultValue === 'string', `${path}.defaultValue`, 'must be a string');
    if (rule.alternatives !== undefined) {
      requireCondition(Array.isArray(rule.alternatives) && rule.alternatives.length, `${path}.alternatives`, 'must be a non-empty list');
      const seen = new Set([rule.attribute]);
      for (const option of rule.alternatives) {
        requireCondition(exactKeys(option, ['attribute'], ['defaultValue']), `${path}.alternatives`, 'invalid argument source');
        attributeRef(option.attribute, `${path}.alternatives.attribute`, attributes, textAttributes);
        requireCondition(option.defaultValue === undefined || typeof option.defaultValue === 'string', `${path}.alternatives.defaultValue`, 'must be a string');
        requireCondition(!seen.has(option.attribute), `${path}.alternatives.attribute`, 'duplicate argument source');
        seen.add(option.attribute);
      }
    }
    return;
  }
  if (rule.kind === 'conditional') {
    requireCondition(exactKeys(rule, ['kind', 'when', 'then', 'otherwise']), path, 'has invalid keys');
    attributeMatch(rule.when, `${path}.when`, attributes);
    validatePayloadRule(rule.then, `${path}.then`, attributes, allowArgType, depth + 1, elements, element);
    validatePayloadRule(rule.otherwise, `${path}.otherwise`, attributes, allowArgType, depth + 1, elements, element);
    return;
  }
  requireCondition(rule.kind === 'number', `${path}.kind`, 'is invalid');
  requireCondition(exactKeys(rule, ['kind', 'min', 'max'], ['step', 'rangeDefaults', ...(allowArgType ? ['argType', 'argTypes'] : [])]), path, 'has invalid keys');
  for (const field of ['min', 'max', ...(rule.step === undefined ? [] : ['step'])]) attributeRef(rule[field], `${path}.${field}`, attributes, ['number', 'integer']);
  if (rule.argType !== undefined) attributeRef(rule.argType, `${path}.argType`, attributes, textAttributes);
  if (rule.argTypes !== undefined) {
    metadataList(rule.argTypes, `${path}.argTypes`);
    requireCondition(rule.argType && rule.argTypes.every((type) => argumentTypes.includes(type)), `${path}.argTypes`, 'requires argType and supported types');
  }
  if (rule.rangeDefaults !== undefined) {
    const defaults = rule.rangeDefaults;
    const range = (value, label) => requireCondition(exactKeys(value, ['min', 'max']) && Number.isFinite(value.min) && Number.isFinite(value.max) && value.min < value.max, label, 'invalid finite range');
    requireCondition(exactKeys(defaults, ['attribute', 'values', 'fallback']), `${path}.rangeDefaults`, 'invalid defaults');
    attributeRef(defaults.attribute, `${path}.rangeDefaults.attribute`, attributes, textAttributes);
    requireCondition(record(defaults.values) && Object.keys(defaults.values).length, `${path}.rangeDefaults.values`, 'invalid mapping');
    for (const [value, limits] of Object.entries(defaults.values)) {
      requireCondition(value.trim(), `${path}.rangeDefaults.values`, 'invalid selector');
      range(limits, `${path}.rangeDefaults.values.${value}`);
    }
    range(defaults.fallback, `${path}.rangeDefaults.fallback`);
  }
}

function validateAttribute(attribute, path) {
  const optional = ['values', 'syntax', 'numeric', 'defaultValue', 'defaultDescription', 'common', 'legacy', 'consumer', 'signalReference'];
  requireCondition(exactKeys(attribute, ['name', 'description', 'valueType', 'completion', 'consumption', 'lifecycle'], optional), path, 'has invalid keys');
  requireCondition(attributeName.test(attribute.name), `${path}.name`, 'is invalid');
  requireCondition(typeof attribute.description === 'string' && attribute.description.length > 0, `${path}.description`, 'is required');
  requireCondition(valueTypes.has(attribute.valueType), `${path}.valueType`, 'is invalid');
  requireCondition(completions.has(attribute.completion), `${path}.completion`, 'is invalid');
  requireCondition(consumptions.has(attribute.consumption), `${path}.consumption`, 'is invalid');
  requireCondition(lifecycles.has(attribute.lifecycle), `${path}.lifecycle`, 'is invalid');
  if (attribute.consumer !== undefined) requireCondition(typeof attribute.consumer === 'string' && attribute.consumer.length > 0, `${path}.consumer`, 'is invalid');
  if (attribute.signalReference !== undefined) {
    const reference = attribute.signalReference;
    requireCondition(record(reference), `${path}.signalReference`, 'must be an object');
    if (reference.kind === 'visibility') {
      requireCondition(exactKeys(reference, ['kind'], ['payload', 'bindingAttributes']), `${path}.signalReference`, 'has invalid keys');
      requireCondition(attribute.name === 'visibility' && attribute.valueType === 'binding', `${path}.signalReference`, 'visibility references require a binding visibility attribute');
      if (reference.bindingAttributes !== undefined) {
        metadataList(reference.bindingAttributes, `${path}.signalReference.bindingAttributes`);
        requireCondition(reference.bindingAttributes.every((name) => name === 'signal' || name === 'signals'), `${path}.signalReference.bindingAttributes`, 'invalid visibility input');
      }
    }
    else if (reference.kind === 'confirmation') {
      requireCondition(exactKeys(reference, ['kind', 'defaultAlias'], ['payload']), `${path}.signalReference`, 'has invalid keys');
      requireCondition(attribute.name === 'confirm-code-signal' && attribute.valueType === 'string', `${path}.signalReference`, 'confirmation references require a string confirm-code-signal attribute');
      requireCondition(typeof reference.defaultAlias === 'string' && reference.defaultAlias.trim().length > 0, `${path}.signalReference.defaultAlias`, 'is required');
    } else fail(`${path}.signalReference.kind`, 'is invalid');
    if (reference.payload !== undefined) {
      requireCondition(record(reference.payload) && ['boolean', 'scalar', 'structured', 'none', 'ambiguous'].includes(reference.payload.kind), `${path}.signalReference.payload`, 'requires a context-free rule');
      validatePayloadRule(reference.payload, `${path}.signalReference.payload`, undefined, false);
    }
  }
  if (attribute.consumption === 'parent' || attribute.consumption === 'contextual-child') requireCondition(Boolean(attribute.consumer), `${path}.consumer`, 'is required');
  requireCondition((attribute.name === 'data-*') === (attribute.consumption === 'wildcard'), `${path}.consumption`, 'wildcard must be bounded to data-*');
  if (attribute.values !== undefined) {
    stringArray(attribute.values, `${path}.values`);
    requireCondition(attribute.valueType === 'enum' || attribute.valueType === 'enum-or-string', `${path}.valueType`, 'values require an enum type');
    if (attribute.defaultValue !== undefined) requireCondition(attribute.values.includes(attribute.defaultValue), `${path}.defaultValue`, 'is not accepted');
  }
  if (attribute.defaultValue !== undefined && attribute.valueType === 'boolean') requireCondition(attribute.defaultValue === 'true' || attribute.defaultValue === 'false', `${path}.defaultValue`, 'must be true or false');
  if (attribute.defaultValue !== undefined && attribute.valueType === 'number') requireCondition(Number.isFinite(Number(attribute.defaultValue)), `${path}.defaultValue`, 'must be a finite number');
  if (attribute.defaultValue !== undefined && attribute.valueType === 'integer') requireCondition(Number.isInteger(Number(attribute.defaultValue)), `${path}.defaultValue`, 'must be an integer');
  if (attribute.numeric !== undefined) {
    requireCondition(attribute.values === undefined, path, 'cannot combine enum values and numeric constraints');
    requireCondition(attribute.valueType === 'number' || attribute.valueType === 'integer', `${path}.valueType`, 'numeric constraints require a numeric type');
    validateNumeric(attribute.numeric, `${path}.numeric`);
    if (attribute.defaultValue !== undefined) {
      const number = Number(attribute.defaultValue);
      requireCondition(Number.isFinite(number), `${path}.defaultValue`, 'must be numeric');
      if (attribute.numeric.min !== undefined) requireCondition(attribute.numeric.exclusiveMin ? number > attribute.numeric.min : number >= attribute.numeric.min, `${path}.defaultValue`, 'is below the minimum');
      if (attribute.numeric.max !== undefined) requireCondition(number <= attribute.numeric.max, `${path}.defaultValue`, 'is above the maximum');
    }
  }
  for (const key of ['syntax', 'defaultValue', 'defaultDescription', 'legacy']) if (attribute[key] !== undefined) requireCondition(typeof attribute[key] === 'string', `${path}.${key}`, 'must be a string');
  if (attribute.common !== undefined) requireCondition(attribute.common === true, `${path}.common`, 'must be true when present');
}

function validateDispatch(element, path, attributes, names) {
  const actionAttributes = new Set(element.actionBindings.map(({ attribute }) => attribute));
  const supported = new Set(element.actionBindings.flatMap(({ phases }) => phases));
  const phases = (value, allowed, at) => {
    metadataList(value, at);
    requireCondition(value.every((phase) => allowed.has(phase)), at, 'invalid or unsupported phase');
  };
  if (element.actionGuards !== undefined) {
    const at = `${path}.actionGuards`;
    requireCondition(Array.isArray(element.actionGuards) && element.actionGuards.length && supported.size, at, 'must be a non-empty list on an action-bearing element');
    for (const guard of element.actionGuards) {
      requireCondition(exactKeys(guard, [], ['phases', 'when', 'notWhen', 'requiresAll', 'excludesAny', 'nonEmpty', 'strictBindings']), at, 'invalid guard');
      if (guard.phases !== undefined) phases(guard.phases, supported, `${at}.phases`);
      for (const name of ['when', 'notWhen']) if (guard[name] !== undefined) attributeMatch(guard[name], `${at}.${name}`, attributes);
      for (const name of ['requiresAll', 'excludesAny', 'nonEmpty']) if (guard[name] !== undefined) attributeList(guard[name], `${at}.${name}`, attributes, name === 'nonEmpty' ? textAttributes : undefined);
      requireCondition(guard.strictBindings === undefined || typeof guard.strictBindings === 'boolean', `${at}.strictBindings`, 'must be boolean');
      requireCondition(['when', 'notWhen', 'requiresAll', 'excludesAny', 'nonEmpty'].some((name) => guard[name] !== undefined) || guard.strictBindings === true, at, 'requires at least one constraint');
    }
  }
  if (element.ownedChildActions !== undefined) {
    const at = `${path}.ownedChildActions`;
    requireCondition(Array.isArray(element.ownedChildActions) && element.ownedChildActions.length, at, 'must be a non-empty list');
    const seen = new Set();
    for (const owner of element.ownedChildActions) {
      requireCondition(exactKeys(owner, ['tag', 'phases'], ['mode']) && names.has(owner.tag) && !seen.has(owner.tag), at, 'invalid or duplicate child');
      seen.add(owner.tag);
      phases(owner.phases, new Set(names.get(owner.tag).actionBindings.flatMap((binding) => binding.phases)), `${at}.phases`);
      if (owner.mode !== undefined) attributeMatch(owner.mode, `${at}.mode`, attributes);
    }
  }
  if (element.actionContexts !== undefined) {
    const at = `${path}.actionContexts`;
    requireCondition(Array.isArray(element.actionContexts) && element.actionContexts.length, at, 'must be a non-empty list');
    for (const context of element.actionContexts) {
      requireCondition(exactKeys(context, ['defaultPhase', 'phases'], ['when', 'alsoWhen', 'requiresAny', 'excludesAny']) && supported.has(context.defaultPhase), at, 'invalid context or default phase');
      phases(context.phases, supported, `${at}.phases`);
      for (const key of ['when', 'alsoWhen']) if (context[key] !== undefined) attributeMatch(context[key], `${at}.${key}`, attributes);
      for (const key of ['requiresAny', 'excludesAny']) if (context[key] !== undefined) attributeList(context[key], `${at}.${key}`, attributes);
    }
  }
  if (element.directionalActions !== undefined) {
    const at = `${path}.directionalActions`;
    const dispatch = element.directionalActions;
    requireCondition(exactKeys(dispatch, ['action', 'actions', 'modeAttribute', 'modes', 'defaultMode', 'directions']), at, 'invalid dispatch');
    const used = new Set();
    const pair = (entry, label) => {
      for (const key of ['action', 'actions']) {
        requireCondition(actionAttributes.has(entry[key]) && !used.has(entry[key]), `${label}.${key}`, 'absent or duplicate binding');
        used.add(entry[key]);
      }
    };
    pair(dispatch, at);
    attributeRef(dispatch.modeAttribute, `${at}.modeAttribute`, attributes, textAttributes);
    requireCondition(record(dispatch.modes) && typeof dispatch.defaultMode === 'string' && Object.hasOwn(dispatch.modes, dispatch.defaultMode), `${at}.modes`, 'invalid mode or default');
    for (const [key, activePhases] of Object.entries(dispatch.modes)) phases(activePhases, supported, `${at}.modes.${key}`);
    requireCondition(Array.isArray(dispatch.directions) && dispatch.directions.length, `${at}.directions`, 'must be a non-empty list');
    for (const direction of dispatch.directions) {
      const label = `${at}.directions`;
      requireCondition(exactKeys(direction, ['action', 'actions', 'argument'], ['availability']), label, 'invalid direction');
      pair(direction, label);
      requireCondition(record(direction.argument) && direction.argument.kind === 'argument', `${label}.argument`, 'invalid directional argument');
      validatePayloadRule(direction.argument, `${label}.argument`, attributes);
      if (direction.availability !== undefined) {
        const flags = direction.availability;
        const flagPath = `${label}.availability`;
        requireCondition(exactKeys(flags, ['attribute', 'excludedValues', 'includedValues', 'anyAttributes']), flagPath, 'invalid availability');
        attributeRef(flags.attribute, `${flagPath}.attribute`, attributes, textAttributes);
        for (const key of ['excludedValues', 'includedValues']) metadataList(flags[key], `${flagPath}.${key}`);
        requireCondition(!flags.includedValues.some((value) => flags.excludedValues.includes(value)), flagPath, 'overlapping included/excluded values');
        attributeList(flags.anyAttributes, `${flagPath}.anyAttributes`, attributes);
      }
    }
  }
}

function validateElement(element, index, names) {
  const path = `elements[${index}]`;
  requireCondition(exactKeys(element, ['name', 'description', 'audience', 'registration', 'completion', 'attributes', 'actionBindings', 'signalBindings', 'events'], ['snippet', 'catalogue', 'composition', 'ownedChildActions', 'directionalActions', 'actionContexts', 'actionGuards']), path, 'has invalid keys');
  requireCondition(tagName.test(element.name), `${path}.name`, 'is invalid');
  requireCondition(typeof element.description === 'string' && element.description.length > 0, `${path}.description`, 'is required');
  requireCondition(audiences.has(element.audience), `${path}.audience`, 'is invalid');
  requireCondition(registrations.has(element.registration), `${path}.registration`, 'is invalid');
  requireCondition(completions.has(element.completion), `${path}.completion`, 'is invalid');
  if (element.snippet !== undefined) requireCondition(typeof element.snippet === 'string', `${path}.snippet`, 'must be a string');
  if (element.catalogue !== undefined) requireCondition(typeof element.catalogue === 'boolean', `${path}.catalogue`, 'must be boolean');
  if (element.registration === 'auto-host') requireCondition(element.audience === 'internal' && element.completion === 'hidden' && element.catalogue !== true, path, 'auto-host must be internal, hidden, and outside the catalogue');
  requireCondition(Array.isArray(element.attributes), `${path}.attributes`, 'must be an array');
  requireCondition(unique(element.attributes.map((attribute) => attribute.name)), `${path}.attributes`, 'contains duplicate names');
  const attributes = new Map(element.attributes.map((attribute) => [attribute.name, attribute]));
  element.attributes.forEach((attribute, attributeIndex) => validateAttribute(attribute, `${path}.attributes[${attributeIndex}]`));

  requireCondition(Array.isArray(element.actionBindings), `${path}.actionBindings`, 'must be an array');
  requireCondition(unique(element.actionBindings.map((binding) => binding.attribute)), `${path}.actionBindings`, 'contains duplicate attributes');
  element.actionBindings.forEach((binding, bindingIndex) => {
    const bindingPath = `${path}.actionBindings[${bindingIndex}]`;
    requireCondition(exactKeys(binding, ['attribute', 'phases'], ['defaultPhase', 'payloads']), bindingPath, 'has invalid keys');
    attributeRef(binding.attribute, `${bindingPath}.attribute`, attributes, ['string']);
    metadataList(binding.phases, `${bindingPath}.phases`);
    if (binding.defaultPhase !== undefined) requireCondition(binding.phases.includes(binding.defaultPhase), `${bindingPath}.defaultPhase`, 'is absent from phases');
    if (binding.payloads !== undefined) {
      requireCondition(record(binding.payloads), `${bindingPath}.payloads`, 'must be an object');
      for (const [phase, rule] of Object.entries(binding.payloads)) {
        requireCondition(binding.phases.includes(phase), `${bindingPath}.payloads.${phase}`, 'is absent from phases');
        validatePayloadRule(rule, `${bindingPath}.payloads.${phase}`, attributes, true, 0, names, element);
      }
    }
  });

  requireCondition(Array.isArray(element.signalBindings), `${path}.signalBindings`, 'must be an array');
  requireCondition(unique(element.signalBindings.map((binding) => binding.attribute)), `${path}.signalBindings`, 'contains duplicate attributes');
  element.signalBindings.forEach((binding, bindingIndex) => {
    const bindingPath = `${path}.signalBindings[${bindingIndex}]`;
    requireCondition(exactKeys(binding, ['attribute', 'targets'], ['defaultTarget']), bindingPath, 'has invalid keys');
    attributeRef(binding.attribute, `${bindingPath}.attribute`, attributes, ['binding', 'string']);
    requireCondition(Array.isArray(binding.targets) && binding.targets.length > 0, `${bindingPath}.targets`, 'must not be empty');
    requireCondition(unique(binding.targets.map((target) => target.name)), `${bindingPath}.targets`, 'contains duplicate names');
    binding.targets.forEach((target, targetIndex) => {
      const targetPath = `${bindingPath}.targets[${targetIndex}]`;
      requireCondition(exactKeys(target, ['name', 'aggregations'], ['payload']), targetPath, 'has invalid keys');
      if (target.payload !== undefined) validatePayloadRule(target.payload, `${targetPath}.payload`, attributes, false, 0, names, element);
      requireCondition(typeof target.name === 'string' && target.name.trim().length > 0, `${targetPath}.name`, 'is required');
      requireCondition(Array.isArray(target.aggregations) && target.aggregations.every((aggregation) => aggregations.has(aggregation)) && unique(target.aggregations), `${targetPath}.aggregations`, 'is invalid');
    });
    if (binding.defaultTarget !== undefined) requireCondition(typeof binding.defaultTarget === 'string' && binding.defaultTarget.trim() && binding.targets.some((target) => target.name === binding.defaultTarget), `${bindingPath}.defaultTarget`, 'is absent from targets');
  });

  requireCondition(Array.isArray(element.events), `${path}.events`, 'must be an array');
  requireCondition(unique(element.events.map((event) => event.name)), `${path}.events`, 'contains duplicate names');
  element.events.forEach((componentEvent, eventIndex) => {
    const eventPath = `${path}.events[${eventIndex}]`;
    requireCondition(exactKeys(componentEvent, ['name', 'description', 'bubbles', 'composed', 'detailFields']), eventPath, 'has invalid keys');
    requireCondition(eventName.test(componentEvent.name), `${eventPath}.name`, 'is invalid');
    requireCondition(typeof componentEvent.description === 'string' && componentEvent.description.length > 0, `${eventPath}.description`, 'is required');
    requireCondition(typeof componentEvent.bubbles === 'boolean' && typeof componentEvent.composed === 'boolean', eventPath, 'has invalid propagation flags');
    stringArray(componentEvent.detailFields, `${eventPath}.detailFields`);
  });

  if (element.composition !== undefined) {
    requireCondition(exactKeys(element.composition, [], ['requiredParent', 'requiredDirectChildren', 'advisoryDirectChildren']), `${path}.composition`, 'has invalid keys');
    if (element.composition.requiredParent !== undefined) requireCondition(names.has(element.composition.requiredParent), `${path}.composition.requiredParent`, 'is unknown');
    for (const key of ['requiredDirectChildren', 'advisoryDirectChildren']) if (element.composition[key] !== undefined) {
      stringArray(element.composition[key], `${path}.composition.${key}`);
      requireCondition(element.composition[key].every((name) => name === 'template' || names.has(name)), `${path}.composition.${key}`, 'contains an unknown element');
    }
  }
  validateDispatch(element, path, attributes, names);
  for (const attribute of element.attributes) for (const consumer of (attribute.consumer ?? '').split(',')) {
    if (consumer.startsWith('nodel-')) requireCondition(names.has(consumer), `${path}.attributes.${attribute.name}.consumer`, 'references an unknown element');
  }
}

export function validateComponentContractArtifact(content, packageVersion) {
  requireCondition(typeof packageVersion === 'string' && semanticVersion.test(packageVersion), 'packageVersion', 'expected version is invalid');
  let document;
  try { document = JSON.parse(Buffer.isBuffer(content) ? content.toString('utf8') : content); }
  catch { throw new Error('Component contract is not valid JSON'); }
  requireCondition(exactKeys(document, ['schemaVersion', 'packageVersion', 'commonAttributes', 'elements', 'styles']), 'document', 'has invalid keys');
  requireCondition(document.schemaVersion === 1, 'schemaVersion', 'must be 1');
  requireCondition(document.packageVersion === packageVersion, 'packageVersion', `must be ${packageVersion}`);
  requireCondition(Array.isArray(document.commonAttributes) && document.commonAttributes.length > 0, 'commonAttributes', 'must not be empty');
  requireCondition(unique(document.commonAttributes.map((attribute) => attribute.name)), 'commonAttributes', 'contains duplicate names');
  document.commonAttributes.forEach((attribute, index) => validateAttribute(attribute, `commonAttributes[${index}]`));
  requireCondition(Array.isArray(document.elements) && document.elements.length > 0, 'elements', 'must not be empty');
  const names = new Map(document.elements.map((element) => [element.name, element]));
  requireCondition(names.size === document.elements.length, 'elements', 'contains duplicate names');
  document.elements.forEach((element, index) => validateElement(element, index, names));
  requireCondition(exactKeys(document.styles, ['semanticClasses', 'stateClasses', 'tailwindUtilities']), 'styles', 'has invalid keys');
  const styleNames = [];
  for (const category of ['semanticClasses', 'stateClasses', 'tailwindUtilities']) {
    requireCondition(Array.isArray(document.styles[category]) && document.styles[category].length > 0, `styles.${category}`, 'must not be empty');
    document.styles[category].forEach((style, index) => {
      requireCondition(exactKeys(style, ['name', 'description']), `styles.${category}[${index}]`, 'has invalid keys');
      requireCondition(typeof style.name === 'string' && style.name.length > 0 && typeof style.description === 'string' && style.description.length > 0, `styles.${category}[${index}]`, 'is invalid');
      styleNames.push(style.name);
    });
  }
  requireCondition(unique(styleNames), 'styles', 'contains duplicate names');
  return document;
}
