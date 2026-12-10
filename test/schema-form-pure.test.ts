import {
  createSchemaForm,
  escapePointerSegment,
  enumRawKey
} from '../src/schema/schema-model';
import { decodeSchema } from '../src/api/codecs/nodel-codecs';
import type { NodelJsonSchema } from '../src/api/nodel-types';
import { hydrateSchemaFieldModel, hydrateSchemaFormModel, markSchemaFieldDirty, resetSchemaFormDirty, serializeSchemaFormModel, setSchemaFieldPresence, setSchemaFieldValue } from '../src/schema/schema-values';
import { validateSchemaForm, validateValueAgainstSchema } from '../src/schema/schema-validation';
import { syncSchemaFormControls } from '../src/schema/schema-form';

function field(form: ReturnType<typeof createSchemaForm>, key: string) {
  const result = form.fields.find((item) => item.key === key);
  if (!result) throw new Error(`Missing schema field ${key}`);
  return result;
}

function required<T>(value: T | undefined | null, description: string): T {
  if (value === undefined || value === null) throw new Error(`Missing ${description}`);
  return value;
}

describe('schema form pure layers', () => {
  it('accepts Java Nodel hint metadata after codec normalization', () => {
    const schema = decodeSchema({
      type: 'object',
      title: 'Parameters',
      properties: {
        ipAddress: { type: 'string', title: 'IP Address', order: 0 },
        port: { type: 'integer', hint: 9999, title: 'port', order: 0 },
        disabled: { type: 'boolean', title: 'disabled', desc: 'Disables this node', order: 0 }
      }
    }, 'GET REST/params/schema');
    const form = createSchemaForm(schema);

    expect(form.unsupported).toBe(false);
    expect(field(form, 'port').hint).toBe('9999');
  });

  it('round-trips metadata-only Java ParameterBindings leaves as generic JSON', () => {
    const schema = decodeSchema({
      type: 'object',
      properties: {
        parameter: {
          title: 'Parameter value',
          desc: 'Java parameter metadata without a value schema.',
          hint: 'Any JSON parameter value',
          order: 0
        },
        actions: {
          type: 'object',
          properties: {
            SetPower: {
              type: 'object',
              properties: {
                binding: {
                  title: 'Binding',
                  desc: 'Java ParameterBindings metadata for an unconstrained value.',
                  hint: 'Any JSON remote binding value',
                  group: 'Remote actions',
                  caution: 'Passed through to the target.',
                  order: 1,
                  required: true,
                  advanced: true
                }
              }
            }
          }
        }
      }
    }, 'GET REST/remote/schema');
    const value = {
      parameter: { retry: 3 },
      actions: { SetPower: { binding: { node: 'Display', action: 'Power', options: [1, false] } } }
    };
    const form = createSchemaForm(schema);
    const parameter = required(form.fields[0], 'parameter field');
    const actions = required(form.fields[1], 'actions field');
    const action = required(actions.children[0], 'SetPower field');
    const binding = required(action.children[0], 'binding field');

    expect(form.unsupported).toBe(false);
    expect(parameter.kind).toBe('json');
    expect(binding.kind).toBe('json');
    hydrateSchemaFormModel(form, value);
    expect(serializeSchemaFormModel(form)).toEqual(value);
    expect(createSchemaForm({ title: 'Not a type', min: 1 }).unsupported).toBe(true);
  });

  it('accepts default as annotation only across nested schema positions', () => {
    const schema = decodeSchema({
      type: 'object',
      default: { ignored: true },
      properties: {
        text: { type: 'string', default: 'ignored' },
        nested: { type: 'object', properties: { count: { type: 'integer', default: 5 } } },
        list: { type: 'array', items: { type: 'string', default: 'ignored' } },
        nullable: { type: [{ type: 'string', default: 'ignored' }, { type: 'null' }] },
        untyped: { default: [false, null] }
      }
    }, 'GET REST/params/schema');
    const form = createSchemaForm(schema);

    expect(form.unsupported).toBe(false);
    expect(field(form, 'untyped').kind).toBe('json');
    hydrateSchemaFormModel(form, {});
    expect(serializeSchemaFormModel(form)).toEqual({});
  });

  it('round-trips presence-distinct supported values and unknown nested properties', () => {
    const schema = {
      type: 'object' as const,
      properties: {
        emptyString: { type: 'string' as const },
        emptyArray: { type: 'array' as const, items: { type: 'string' as const } },
        emptyObject: { type: 'object' as const, properties: { value: { type: 'string' as const } } },
        nothing: { type: 'string' as const },
        nullable: { type: [{ type: 'string' }, { type: 'null' }] },
        enabled: { type: 'boolean' as const },
        count: { type: 'integer' as const },
        map: { type: 'object' as const, items: { type: 'integer' as const } }
      }
    };
    const value = {
      emptyString: '',
      emptyArray: [],
      emptyObject: {},
      nullable: null,
      enabled: false,
      count: 0,
      map: { one: 0, extra: 2 },
      unknownRoot: { keep: true }
    };
    const form = createSchemaForm(schema);
    hydrateSchemaFormModel(form, value);
    expect(serializeSchemaFormModel(form)).toEqual(value);

    const missing = createSchemaForm(schema);
    hydrateSchemaFormModel(missing, { emptyString: '', emptyArray: [], emptyObject: {}, enabled: false, count: 0 });
    const serialized = serializeSchemaFormModel(missing) as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(serialized, 'nothing')).toBe(false);
    expect(serialized.emptyString).toBe('');
    expect(serialized.emptyArray).toEqual([]);
    expect(serialized.emptyObject).toEqual({});
    expect(serialized.enabled).toBe(false);
    expect(serialized.count).toBe(0);
  });

  it('keeps enum identities opaque and collision-free while serializing exact raw values', () => {
    // The first empty option previously generated enum-string%3A-0, colliding with this raw string.
    const values = ['', 'enum-string%3A-0', 1, '1', true, 'true', null, 0, 'enum-option-0'];
    const form = createSchemaForm({ type: 'object', properties: { value: { type: 'string', enum: values } } });
    const options = field(form, 'value').enumOptions;
    expect(new Set(options.map((option) => option.value)).size).toBe(values.length);
    expect(options.map((option) => option.value)).toEqual(values.map((_, index) => `enum-option-${index}`));
    expect(new Set(options.map((option) => enumRawKey(option.raw))).size).toBe(values.length);
    expect(options.map((option) => option.raw)).toEqual(values);
    for (const option of options) {
      const hydrated = createSchemaForm({ type: 'object', properties: { value: { type: 'string', enum: values } } });
      hydrateSchemaFormModel(hydrated, { value: option.raw });
      expect(serializeSchemaFormModel(hydrated)).toEqual({ value: option.raw });
    }
  });

  it('uses JSON number semantics and canonical enum hydration', () => {
    const form = createSchemaForm({ type: 'object', properties: { value: { type: 'number', enum: [-0, 0, 2] } } });
    const value = field(form, 'value');
    expect(enumRawKey(-0)).toBe(enumRawKey(0));
    hydrateSchemaFormModel(form, { value: 0 });
    expect(value.value).toBe('enum-option-0');
    expect(JSON.stringify(serializeSchemaFormModel(form))).toBe('{"value":0}');
    hydrateSchemaFormModel(form, { value: 2 });
    expect(value.value).toBe('enum-option-2');
    expect(serializeSchemaFormModel(form)).toEqual({ value: 2 });

    const duplicates = createSchemaForm({ type: 'object', properties: { value: { type: 'string', enum: ['same', 'same'] } } });
    hydrateSchemaFormModel(duplicates, { value: 'same' });
    expect(field(duplicates, 'value').value).toBe('enum-option-0');
  });

  it('canonicalizes enum null, keeps missing unselected, and blocks stale option identities', () => {
    const schema: NodelJsonSchema = { type: 'object', properties: { value: { type: [{ type: 'string', enum: [null, 'ready'] }, { type: 'null' }] } } };
    const form = createSchemaForm(schema);
    const value = field(form, 'value');
    hydrateSchemaFormModel(form, { value: null });
    expect(value.value).toBe('enum-option-0');
    expect(value.presenceState).toBe('value');
    expect(serializeSchemaFormModel(form)).toEqual({ value: null });

    const missing = createSchemaForm(schema);
    hydrateSchemaFormModel(missing, {});
    expect(field(missing, 'value').value).toBe('');

    value.value = 'stale-option-identity';
    expect(validateSchemaForm(form)).toContainEqual(expect.objectContaining({ fieldId: value.id, message: 'Choose one of the available values.' }));
    expect(serializeSchemaFormModel(form)).toBeUndefined();
  });

  it('round-trips nullable enum null at a scalar root without a null enum option', () => {
    const schema: NodelJsonSchema = { type: [{ type: 'string', enum: ['ready', 'standby'] }, { type: 'null' }] };
    const form = createSchemaForm(schema);
    const value = required(form.fields[0], 'scalar value field');

    hydrateSchemaFormModel(form, null);
    expect(value.present).toBe(true);
    expect(value.presenceState).toBe('null');
    expect(value.typeMismatch).toBe(false);
    expect(validateSchemaForm(form)).toEqual([]);
    expect(serializeSchemaFormModel(form)).toBeNull();

    hydrateSchemaFormModel(form, undefined);
    expect(value.present).toBe(false);
    expect(value.presenceState).toBe('missing');
    expect(serializeSchemaFormModel(form)).toBeUndefined();

    hydrateSchemaFormModel(form, 'ready');
    expect(value.presenceState).toBe('value');
    expect(value.value).toBe('enum-option-0');
    expect(serializeSchemaFormModel(form)).toBe('ready');

    hydrateSchemaFormModel(form, 'retired');
    expect(value.typeMismatch).toBe(true);
    expect(serializeSchemaFormModel(form)).toBeUndefined();
  });

  it('blocks an unknown scalar raw enum value that matches a private option identity until repaired', () => {
    const form = createSchemaForm({ type: 'string', enum: ['ready', 'standby'] });
    const value = required(form.fields[0], 'scalar value field');

    hydrateSchemaFormModel(form, 'enum-option-0');
    expect(value.typeMismatch).toBe(true);
    expect(validateSchemaForm(form)).toEqual([expect.objectContaining({ fieldId: value.id, message: 'The loaded value does not match this field schema.' })]);
    expect(serializeSchemaFormModel(form)).toBeUndefined();

    setSchemaFieldValue(form, value.id, 'enum-option-0');
    expect(value.typeMismatch).toBe(false);
    expect(validateSchemaForm(form)).toEqual([]);
    expect(serializeSchemaFormModel(form)).toBe('ready');
  });

  it('fails object serialization for an unknown raw enum value matching a private option identity until repaired', () => {
    const form = createSchemaForm({ type: 'object', properties: { mode: { type: 'string', enum: ['ready', 'standby'] } } });
    const mode = field(form, 'mode');

    hydrateSchemaFormModel(form, { mode: 'enum-option-0' });
    expect(mode.typeMismatch).toBe(true);
    expect(validateSchemaForm(form)).toEqual([expect.objectContaining({ fieldId: mode.id, message: 'The loaded value does not match this field schema.' })]);
    expect(serializeSchemaFormModel(form)).toBeUndefined();

    setSchemaFieldValue(form, mode.id, 'enum-option-1');
    expect(validateSchemaForm(form)).toEqual([]);
    expect(serializeSchemaFormModel(form)).toEqual({ mode: 'standby' });
  });

  it('repairs a stale nullable enum through null presence at scalar and object roots', () => {
    const scalar = createSchemaForm({ type: [{ type: 'string', enum: ['ready'] }, { type: 'null' }] });
    hydrateSchemaFormModel(scalar, 'retired');
    const scalarValue = required(scalar.fields[0], 'scalar value field');
    expect(scalarValue.typeMismatch).toBe(true);
    setSchemaFieldPresence(scalar, scalarValue.id, 'null');
    expect(scalarValue.typeMismatch).toBe(false);
    expect(validateSchemaForm(scalar)).toEqual([]);
    expect(serializeSchemaFormModel(scalar)).toBeNull();

    const object = createSchemaForm({ type: 'object', properties: { mode: { type: [{ type: 'string', enum: ['ready'] }, { type: 'null' }] } } });
    hydrateSchemaFormModel(object, { mode: 'retired' });
    const mode = field(object, 'mode');
    setSchemaFieldPresence(object, mode.id, 'null');
    expect(mode.typeMismatch).toBe(false);
    expect(validateSchemaForm(object)).toEqual([]);
    expect(serializeSchemaFormModel(object)).toEqual({ mode: null });
  });

  it('does not restore a loaded raw enum value that collides with an option identity after null', () => {
    const scalar = createSchemaForm({ type: [{ type: 'string', enum: ['ready'] }, { type: 'null' }] });
    const scalarValue = required(scalar.fields[0], 'scalar value field');
    hydrateSchemaFormModel(scalar, 'enum-option-0');
    setSchemaFieldPresence(scalar, scalarValue.id, 'null');
    setSchemaFieldPresence(scalar, scalarValue.id, 'value');
    expect(scalarValue.value).toBe('');
    expect(scalarValue.typeMismatch).toBe(false);
    expect(validateSchemaForm(scalar)).toEqual([expect.objectContaining({ fieldId: scalarValue.id, message: 'Choose one of the available values.' })]);
    expect(serializeSchemaFormModel(scalar)).toBeUndefined();

    const object = createSchemaForm({ type: 'object', properties: { mode: { type: [{ type: 'string', enum: ['ready'] }, { type: 'null' }] } } });
    const mode = field(object, 'mode');
    hydrateSchemaFormModel(object, { mode: 'enum-option-0' });
    setSchemaFieldPresence(object, mode.id, 'null');
    setSchemaFieldPresence(object, mode.id, 'value');
    expect(mode.value).toBe('');
    expect(mode.typeMismatch).toBe(false);
    expect(validateSchemaForm(object)).toEqual([expect.objectContaining({ fieldId: mode.id, message: 'Choose one of the available values.' })]);
    expect(serializeSchemaFormModel(object)).toBeUndefined();
  });

  it('treats setter invalid enum identities as invalid selections rather than loaded mismatches', () => {
    const scalar = createSchemaForm({ type: 'string', enum: ['ready'] });
    const scalarValue = required(scalar.fields[0], 'scalar value field');
    setSchemaFieldValue(scalar, scalarValue.id, 'enum-option-missing');
    expect(scalarValue.typeMismatch).toBe(false);
    expect(validateSchemaForm(scalar)).toEqual([expect.objectContaining({ fieldId: scalarValue.id, message: 'Choose one of the available values.' })]);
    expect(serializeSchemaFormModel(scalar)).toBeUndefined();

    const object = createSchemaForm({ type: 'object', properties: { mode: { type: 'string', enum: ['ready'] } } });
    const mode = field(object, 'mode');
    setSchemaFieldValue(object, mode.id, 'enum-option-missing');
    expect(mode.typeMismatch).toBe(false);
    expect(validateSchemaForm(object)).toEqual([expect.objectContaining({ fieldId: mode.id, message: 'Choose one of the available values.' })]);
    expect(serializeSchemaFormModel(object)).toBeUndefined();
  });

  it('transitions an object nullable enum between missing, null, and values', () => {
    const schema = {
      type: 'object',
      properties: { mode: { type: [{ type: 'string', enum: ['ready', 'standby'] }, { type: 'null' }] } }
    };
    const form = createSchemaForm(schema);
    const mode = field(form, 'mode');

    hydrateSchemaFormModel(form, {});
    expect(mode.present).toBe(false);
    expect(mode.presenceState).toBe('missing');
    expect(serializeSchemaFormModel(form)).toEqual({});

    setSchemaFieldPresence(form, mode.id, 'null');
    expect(mode.typeMismatch).toBe(false);
    expect(mode.presenceState).toBe('null');
    expect(validateSchemaForm(form)).toEqual([]);
    expect(serializeSchemaFormModel(form)).toEqual({ mode: null });

    setSchemaFieldValue(form, mode.id, 'enum-option-1');
    expect(mode.presenceState).toBe('value');
    expect(serializeSchemaFormModel(form)).toEqual({ mode: 'standby' });

    setSchemaFieldPresence(form, mode.id, 'missing');
    expect(mode.presenceState).toBe('missing');
    expect(serializeSchemaFormModel(form)).toEqual({});
  });

  it('clears an unmatched loaded enum mismatch through the canonical value path', () => {
    const form = createSchemaForm({ type: 'object', properties: { mode: { type: 'string', enum: ['ready', 'standby'] } } });
    hydrateSchemaFormModel(form, { mode: 'retired' });
    const mode = field(form, 'mode');
    expect(mode.typeMismatch).toBe(true);
    expect(validateSchemaForm(form)).toEqual([expect.objectContaining({ fieldId: mode.id })]);

    setSchemaFieldValue(form, mode.id, 'enum-option-0');

    expect(mode.typeMismatch).toBe(false);
    expect(validateSchemaForm(form)).toEqual([]);
    expect(serializeSchemaFormModel(form)).toEqual({ mode: 'ready' });

    const structural = createSchemaForm({ type: 'object', properties: { nested: { type: 'object', properties: { value: { type: 'string' } } } } });
    hydrateSchemaFormModel(structural, { nested: 'not-an-object' });
    const nested = field(structural, 'nested');
    setSchemaFieldValue(structural, nested.id, '{}');
    expect(nested.typeMismatch).toBe(true);
  });

  it('rejects multi-concrete unions and malformed constraints without a partial form', () => {
    const union = createSchemaForm({ type: [{ type: 'string' }, { type: 'number' }] });
    expect(union.unsupported).toBe(true);
    expect(union.controlsDisabled).toBe(true);
    expect(union.fields).toHaveLength(0);

    const malformed = createSchemaForm({ type: 'integer', step: 0, min: 10, max: 1 });
    expect(malformed.unsupported).toBe(true);
    expect(malformed.controlsDisabled).toBe(true);

    expect(createSchemaForm({ type: 'string', minItems: 1 }).unsupportedReason).toContain('item-count constraints');
    expect(createSchemaForm({ type: 'object', minItems: 1 }).unsupportedReason).toContain('array schema');
    expect(createSchemaForm({ type: 'array', items: { type: 'string', pattern: '.*' } }).unsupportedReason).toContain('pattern');
    expect(createSchemaForm({ type: 'number', min: 10, max: 1 }).unsupportedReason).toContain('minimum');
    expect(createSchemaForm({ type: 'object', properties: { broken: { type: 'string', pattern: '.*' } } }).unsupportedReason).toContain('pattern');

    const unsupportedKeyword = createSchemaForm({ type: 'string', pattern: '.*' });
    expect(unsupportedKeyword.unsupported).toBe(true);
    expect(unsupportedKeyword.fields).toHaveLength(0);

    for (const schema of [
      { type: 'number', minimum: 1 },
      { type: 'number', maximum: 10 },
      { type: 'integer', minmum: 1 },
      { type: 'string', arbitraryConstraint: true },
      { type: [{ type: 'null' }], arbitraryConstraint: true }
    ]) {
      const unsupported = createSchemaForm(schema);
      expect(unsupported.unsupported).toBe(true);
      expect(unsupported.controlsDisabled).toBe(true);
      expect(unsupported.fields).toHaveLength(0);
    }
  });

  it('round-trips scalar roots, explicit null, and nullable unions without object wrapping', () => {
    const cases: Array<{ schema: NodelJsonSchema; value: unknown }> = [
      { schema: { type: 'string' }, value: '' },
      { schema: { type: 'number' }, value: 0 },
      { schema: { type: 'integer' }, value: 0 },
      { schema: { type: 'boolean' }, value: false },
      { schema: { type: 'null' }, value: null },
      { schema: { type: 'array', items: { type: 'string' } }, value: [] },
      { schema: { type: 'object', properties: {} }, value: {} },
      { schema: { type: [{ type: 'string' }, { type: 'null' }] }, value: null },
      { schema: { type: 'array', items: { type: [{ type: 'object', properties: {} }, { type: 'null' }] } }, value: [null, {}] }
    ];

    for (const { schema, value } of cases) {
      const form = createSchemaForm(schema);
      hydrateSchemaFormModel(form, value);
      expect(serializeSchemaFormModel(form)).toEqual(value);
      expect(validateSchemaForm(form)).toEqual([]);
    }

    const missing = createSchemaForm({ type: 'string' });
    hydrateSchemaFormModel(missing, undefined);
    expect(serializeSchemaFormModel(missing)).toBeUndefined();
  });

  it('edits an empty Java schema as raw JSON without inventing a value', () => {
    const form = createSchemaForm(decodeSchema({}, 'GET REST/params/schema'));
    const value = required(form.fields[0], 'JSON value field');
    expect(form.unsupported).toBe(false);
    expect(value.kind).toBe('json');
    expect(serializeSchemaFormModel(form)).toBeUndefined();

    for (const raw of ['', 0, false, null, ['value', { nested: true }], { empty: '', list: [] }]) {
      hydrateSchemaFormModel(form, raw);
      expect(serializeSchemaFormModel(form)).toEqual(raw);
      expect(validateSchemaForm(form)).toEqual([]);
    }

    hydrateSchemaFormModel(form, { retained: true });
    value.value = '{ invalid';
    expect(serializeSchemaFormModel(form)).toBeUndefined();
    expect(validateSchemaForm(form)).toContainEqual(expect.objectContaining({ message: 'Enter a valid JSON value.' }));

    const undefinedJson = createSchemaForm({ type: 'object', properties: { value: {} } as never });
    hydrateSchemaFormModel(undefinedJson, { value: undefined });
    expect(field(undefinedJson, 'value').typeMismatch).toBe(true);
    const missingJson = createSchemaForm(decodeSchema({}, 'GET REST/params/schema'));
    hydrateSchemaFormModel(missingJson, undefined);
    expect(missingJson.fields[0]!.value).toBe('');
  });

  it('bounds generic JSON editors and preserves prototype-named keys as data', () => {
    const form = createSchemaForm(decodeSchema({}, 'GET REST/params/schema'));
    const value = required(form.fields[0], 'JSON value field');
    const tooDeep = '{"value":'.repeat(66) + 'null' + '}'.repeat(66);
    const tooLarge = JSON.stringify(Array(10_001).fill(null));

    for (const raw of ['', '{ invalid', '1e400', tooDeep, tooLarge]) {
      value.present = true;
      value.value = raw;
      expect(validateSchemaForm(form).length, raw.slice(0, 20)).toBeGreaterThan(0);
      expect(serializeSchemaFormModel(form), raw.slice(0, 20)).toBeUndefined();
    }

    const hostileKeys = JSON.parse('{"__proto__":{"polluted":true},"constructor":{"safe":true}}');
    hydrateSchemaFormModel(form, hostileKeys);
    const serialized = serializeSchemaFormModel(form) as Record<string, unknown>;
    expect(serialized).toEqual(hostileKeys);
    expect(Object.prototype.hasOwnProperty.call(serialized, '__proto__')).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(serialized, 'constructor')).toBe(true);
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
  });

  it('validates exact integers, finite numbers, step alignment, required fields, and item counts', () => {
    const form = createSchemaForm({
      type: 'object',
      properties: {
        amount: { type: 'integer', min: 2, max: 10, step: 2, required: true },
        items: { type: 'array', minItems: 2, maxItems: 3, items: { type: 'string' } }
      }
    });
    hydrateSchemaFormModel(form, { amount: 4, items: ['a'] });
    const amount = field(form, 'amount');
    amount.value = '12abc';
    const issues = validateSchemaForm(form);
    expect(issues.some((issue) => issue.fieldId === amount.id && issue.message.includes('whole'))).toBe(true);
    amount.value = '5';
    expect(validateSchemaForm(form).some((issue) => issue.fieldId === amount.id && issue.message.includes('increments'))).toBe(true);
    amount.value = '6';
    expect(validateSchemaForm(form).some((issue) => issue.fieldId === amount.id)).toBe(false);
    expect(validateSchemaForm(form).some((issue) => issue.message.includes('at least 2 items'))).toBe(true);

    amount.value = '12';
    const invalidPayload = serializeSchemaFormModel(form) as Record<string, unknown>;
    expect(invalidPayload.amount).toBeUndefined();
    expect(invalidPayload.items).toBeUndefined();
  });

  it('covers raw object and array type mismatches and nested map state', () => {
    expect(validateValueAgainstSchema('wrong', { type: 'object' })).toEqual([
      expect.objectContaining({ message: 'Value must be an object.' })
    ]);
    expect(validateValueAgainstSchema({}, { type: 'array', items: { type: 'string' } })).toEqual([
      expect.objectContaining({ message: 'Value must be an array.' })
    ]);

    const form = createSchemaForm({ type: 'object', properties: { values: { type: 'object', items: { type: 'string' } } } });
    hydrateSchemaFormModel(form, { values: { first: 'one', second: 'two' } });
    const values = field(form, 'values');
    expect(values.mapEntries).toHaveLength(2);
    hydrateSchemaFormModel(form, { values: { first: 'updated' } });
    expect(serializeSchemaFormModel(form)).toEqual({ values: { first: 'updated' } });
    resetSchemaFormDirty(form);

    const dirty = createSchemaForm({ type: 'object', properties: { child: { type: 'string' } } });
    hydrateSchemaFormModel(dirty, { child: 'before' });
    const child = field(dirty, 'child');
    markSchemaFieldDirty(dirty, child.id);
    hydrateSchemaFormModel(dirty, { child: 'after' }, { preserveDirty: true });
    expect(serializeSchemaFormModel(dirty)).toEqual({ child: 'before' });

    const nestedDirty = createSchemaForm({ type: 'array', items: { type: 'object', properties: { child: { type: 'string' } } } });
    hydrateSchemaFormModel(nestedDirty, [{ child: 'before' }]);
    const nestedChild = nestedDirty.fields[0]!.entries[0]!.fields[0]!;
    markSchemaFieldDirty(nestedDirty, nestedChild.id);
    hydrateSchemaFormModel(nestedDirty, [{ child: 'after' }], { preserveDirty: true });
    expect(serializeSchemaFormModel(nestedDirty)).toEqual([{ child: 'before' }]);
    resetSchemaFormDirty(nestedDirty);
    expect(nestedDirty.dirty).toBe(false);
    const sourceForm = createSchemaForm({ type: 'object', properties: { child: { type: 'string' } } });
    const targetForm = createSchemaForm({ type: 'object', properties: { child: { type: 'string' } } });
    hydrateSchemaFormModel(sourceForm, { child: 'source' });
    hydrateSchemaFormModel(targetForm, { child: 'target' });
    const sourceChild = field(sourceForm, 'child');
    const targetChild = field(targetForm, 'child');
    markSchemaFieldDirty(sourceForm, sourceChild.id);
    hydrateSchemaFieldModel(targetChild, { child: 'new' }, 'child', true, sourceChild, { preserveDirty: true });
    expect(targetChild.value).toBe('source');
    const nestedSource = createSchemaForm({ type: 'object', properties: { group: { type: 'object', properties: { child: { type: 'string' } } } } });
    const nestedTarget = createSchemaForm({ type: 'object', properties: { group: { type: 'object', properties: { child: { type: 'string' } } } } });
    hydrateSchemaFormModel(nestedSource, { group: { child: 'source' } });
    hydrateSchemaFormModel(nestedTarget, { group: { child: 'target' } });
    const sourceGroup = field(nestedSource, 'group');
    const targetGroup = field(nestedTarget, 'group');
    markSchemaFieldDirty(nestedSource, sourceGroup.id);
    hydrateSchemaFieldModel(targetGroup, { group: { child: 'new' } }, 'group', true, sourceGroup, { preserveDirty: true });
    expect(targetGroup.children[0]!.value).toBe('source');
    const nestedArrays = createSchemaForm({ type: 'array', items: { type: 'array', items: { type: 'string' } } });
    hydrateSchemaFormModel(nestedArrays, [['same']]);
    hydrateSchemaFormModel(nestedArrays, [['same']]);
  });

  it('reports and blocks below-min, above-max, maxItems, and non-finite values independently', () => {
    const form = createSchemaForm({
      type: 'object',
      properties: {
        amount: { type: 'number', min: 2, max: 4 },
        items: { type: 'array', minItems: 1, maxItems: 2, items: { type: 'string' } }
      }
    });
    hydrateSchemaFormModel(form, { amount: 1, items: ['a', 'b', 'c'] });
    const amount = field(form, 'amount');
    expect(validateSchemaForm(form).some((issue) => issue.message.includes('at least 2'))).toBe(true);
    amount.value = '5';
    expect(validateSchemaForm(form).some((issue) => issue.message.includes('at most 4'))).toBe(true);
    amount.value = 'Infinity';
    expect(validateSchemaForm(form).some((issue) => issue.message.includes('finite'))).toBe(true);
    expect((serializeSchemaFormModel(form) as Record<string, unknown>).amount).toBeUndefined();
    expect(validateSchemaForm(form).some((issue) => issue.message.includes('no more than 2 items'))).toBe(true);
    expect((serializeSchemaFormModel(form) as Record<string, unknown>).items).toBeUndefined();
  });

  it('uses deterministic escaped pointer IDs and stable array entry identities', () => {
    const schema = { type: 'object' as const, properties: {
      'a/b': { type: 'string' as const },
      'a~1b': { type: 'string' as const },
      'punctuation.?': { type: 'string' as const },
      rows: { type: 'array' as const, items: { type: 'string' as const } }
    } };
    const first = createSchemaForm(schema, { idPrefix: 'same/form' });
    const second = createSchemaForm(schema, { idPrefix: 'same/form' });
    expect(first.fields.map((item) => item.id)).toEqual(second.fields.map((item) => item.id));
    expect(new Set(first.fields.map((item) => item.id)).size).toBe(first.fields.length);
    expect(escapePointerSegment('a/b~c')).toBe('a~1b~0c');
    expect(first.fields.find((item) => item.key === 'a/b')?.pointer).toBe('/a~1b');
    expect(first.fields.find((item) => item.key === 'a~1b')?.pointer).toBe('/a~01b');
    // Entry identity is generated per form, not from a module-global counter; reorder and rehydration do not rewrite it.
    const hydrated = createSchemaForm(schema, { idPrefix: 'same/form' });
    hydrateSchemaFormModel(hydrated, { rows: ['first', 'second'] });
    const rowField = field(hydrated, 'rows');
    const ids = rowField.entries.map((entry) => entry.id);
    const [firstId, secondId] = ids;
    if (firstId === undefined || secondId === undefined) throw new Error('Expected two row entries');
    rowField.entries.reverse();
    expect(rowField.entries.map((entry) => entry.id).sort()).toEqual(ids.sort());
    hydrateSchemaFormModel(hydrated, { rows: ['second', 'first'] });
    expect(rowField.entries.map((entry) => entry.id)).toEqual([secondId, firstId]);
  });

  it('round-trips a property-style set of nested values without cleaning valid empties', () => {
    const schema = {
      type: 'object',
      properties: {
        text: { type: 'string' },
        count: { type: 'integer' },
        enabled: { type: 'boolean' },
        maybe: { type: [{ type: 'object', properties: { label: { type: 'string' } } }, { type: 'null' }] },
        list: { type: 'array', items: { type: 'object', properties: { value: { type: 'number' } } } }
      }
    };
    const values = [
      { text: '', count: 0, enabled: false, maybe: null, list: [] },
      { text: 'ready', count: -2, enabled: true, maybe: {}, list: [{}] },
      { text: 'x', count: 12, enabled: false, maybe: { label: '' }, list: [{ value: 0 }, { value: 2.5 }] }
    ];
    for (const value of values) {
      const form = createSchemaForm(schema);
      hydrateSchemaFormModel(form, value);
      expect(serializeSchemaFormModel(form)).toEqual(value);
    }
  });

  it('lets nullable fields intentionally distinguish null, empty string, and missing', () => {
    const schema: NodelJsonSchema = { type: 'object', properties: { maybe: { type: [{ type: 'string' }, { type: 'null' }] } } };
    for (const value of [{ maybe: null }, { maybe: '' }, {}]) {
      const form = createSchemaForm(schema);
      hydrateSchemaFormModel(form, value);
      expect(serializeSchemaFormModel(form)).toEqual(value);
    }
  });

  it('transitions optional nullable fields through missing, null, value, and back to missing', () => {
    const schema = {
      type: 'object',
      properties: {
        maybe: { type: [{ type: 'string' }, { type: 'null' }] },
        requiredMaybe: { type: [{ type: 'string' }, { type: 'null' }], required: true }
      }
    };
    const form = createSchemaForm(schema);
    hydrateSchemaFormModel(form, { maybe: '', requiredMaybe: null });
    const maybe = field(form, 'maybe');
    expect(maybe.presenceState).toBe('value');
    expect(setSchemaFieldPresence(form, maybe.id, 'missing')).toBe(maybe);
    expect(serializeSchemaFormModel(form)).toEqual({ requiredMaybe: null });
    setSchemaFieldPresence(form, maybe.id, 'null');
    expect(serializeSchemaFormModel(form)).toEqual({ maybe: null, requiredMaybe: null });
    setSchemaFieldPresence(form, maybe.id, 'value');
    expect(serializeSchemaFormModel(form)).toEqual({ maybe: '', requiredMaybe: null });
    setSchemaFieldPresence(form, maybe.id, 'missing');
    expect(serializeSchemaFormModel(form)).toEqual({ requiredMaybe: null });

    const required = field(form, 'requiredMaybe');
    expect(setSchemaFieldPresence(form, required.id, 'missing')).toBeNull();
    expect(serializeSchemaFormModel(form)).toEqual({ requiredMaybe: null });
  });

  it('edits nullable object array items between null and concrete values while retaining stable IDs', () => {
    const form = createSchemaForm({
      type: 'object',
      properties: {
        rows: {
          type: 'array',
          items: { type: [{ type: 'object', properties: { name: { type: 'string' } } }, { type: 'null' }] }
        }
      }
    });
    hydrateSchemaFormModel(form, { rows: [null, {}] });
    const rows = field(form, 'rows');
    const nullEntry = required(rows.entries[0], 'null array entry');
    const concreteEntry = required(rows.entries[1], 'concrete array entry');
    expect(rows.entries.map((entry) => entry.id)).toHaveLength(2);
    expect(nullEntry.nullable).toBe(true);
    expect(nullEntry.fields).toHaveLength(1);
    expect(serializeSchemaFormModel(form)).toEqual({ rows: [null, {}] });

    nullEntry.nullValue = false;
    concreteEntry.nullValue = true;
    expect(serializeSchemaFormModel(form)).toEqual({ rows: [{}, null] });
    rows.entries.reverse();
    expect(serializeSchemaFormModel(form)).toEqual({ rows: [null, {}] });
    expect(rows.entries.map((entry) => entry.id)).toEqual([concreteEntry.id, nullEntry.id]);
  });

  it('never permits nullable scalar array items to become missing', () => {
    const form = createSchemaForm({
      type: 'object',
      properties: {
        values: { type: 'array', items: { type: [{ type: 'string' }, { type: 'null' }] } }
      }
    });
    hydrateSchemaFormModel(form, { values: [null, 'ready'] });
    const values = field(form, 'values');
    const itemEntry = required(values.entries[0], 'array item entry');
    const item = required(itemEntry.valueField, 'array item field');
    expect(item.allowMissing).toBe(false);
    expect(setSchemaFieldPresence(form, item.id, 'missing')).toBeNull();
    item.present = false;
    item.presenceState = 'value';
    expect(validateSchemaForm(form).some((issue) => issue.message.includes('array item'))).toBe(true);
    expect(serializeSchemaFormModel(form)).toBeUndefined();
  });

  it('activates missing nullable ancestors when a child becomes concrete', () => {
    const form = createSchemaForm({
      type: 'object',
      properties: {
        config: { type: [{ type: 'object', properties: { name: { type: 'string' } } }, { type: 'null' }] },
        values: { type: [{ type: 'array', items: { type: 'string' } }, { type: 'null' }] }
      }
    });
    hydrateSchemaFormModel(form, {});
    const config = field(form, 'config');
    const name = required(config.children[0], 'config name field');
    setSchemaFieldPresence(form, name.id, 'value');
    name.value = 'active';
    expect(config.present).toBe(true);
    expect(config.presenceState).toBe('value');
    expect(serializeSchemaFormModel(form)).toEqual({ config: { name: 'active' } });
  });

  it('activates nullable ancestor fields when a nested nullable child is set to null', () => {
    const form = createSchemaForm({
      type: 'object',
      properties: {
        config: {
          type: [
            { type: 'object', properties: { name: { type: [{ type: 'string' }, { type: 'null' }] } }, required: false },
            { type: 'null' }
          ]
        }
      }
    });
    hydrateSchemaFormModel(form, {});

    const config = field(form, 'config');
    const name = required(config.children[0], 'config name field');
    expect(config.present).toBe(false);
    expect(config.presenceState).toBe('missing');
    expect(config.value).toEqual({});
    expect(config.concreteValue).toEqual({});
    expect(name.concreteValue).toBe('');
    expect(name.value).toBe('');

    setSchemaFieldPresence(form, name.id, 'null');

    expect(config.present).toBe(true);
    expect(config.presenceState).toBe('value');
    expect(config.value).toEqual({});
    expect(config.concreteValue).toEqual({});
    expect(name.present).toBe(true);
    expect(name.presenceState).toBe('null');
    expect(name.value).toBeNull();
    expect(name.concreteValue).toBe('');
    expect(validateSchemaForm(form)).toEqual([]);
    expect(serializeSchemaFormModel(form)).toEqual({ config: { name: null } });
  });

  it('reconciles a form with one scoped selector traversal', () => {
    const form = createSchemaForm({ type: 'object', properties: { maybe: { type: [{ type: 'string' }, { type: 'null' }] } } });
    hydrateSchemaFormModel(form, { maybe: null });
    const root = document.createElement('div');
    const maybe = field(form, 'maybe');
    root.innerHTML = `<div data-schema-field-id="${maybe.id}"><select data-schema-presence><option value="value">Value</option><option value="null">Null</option><option value="missing">Missing</option></select><input data-schema-field-input /></div>`;
    const querySpy = vi.spyOn(root, 'querySelectorAll');
    syncSchemaFormControls(form, root);
    expect(querySpy).toHaveBeenCalledTimes(1);
    expect(root.querySelector<HTMLSelectElement>('[data-schema-presence]')?.value).toBe('null');
  });

  it('round-trips many bounded generated supported schema/value combinations reproducibly', () => {
    let seed = 0x5eed1234;
    const next = (limit: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % limit;
    };
    const scalar = (depth: number): { schema: any; value: unknown } => {
      void depth;
      const choice = next(5);
      if (choice === 0) return { schema: { type: 'string' }, value: next(3) === 0 ? '' : `s${next(8)}` };
      if (choice === 1) return { schema: { type: 'integer' }, value: next(3) === 0 ? 0 : next(21) - 10 };
      if (choice === 2) return { schema: { type: 'number' }, value: next(3) === 0 ? 0 : (next(21) - 10) / 2 };
      if (choice === 3) return { schema: { type: 'boolean' }, value: next(2) === 0 };
      const enumValues = ['', 'On', '1', 1, false, null];
      const raw = enumValues[next(enumValues.length)];
      return { schema: { type: [{ type: 'string', enum: enumValues }, { type: 'null' }] }, value: raw };
    };
    const generated = (depth: number): { schema: any; value: unknown } => {
      if (depth >= 2) return scalar(depth);
      const choice = next(4);
      if (choice === 0) return scalar(depth);
      if (choice === 1) {
        const child = generated(depth + 1);
        const escaped = scalar(depth + 1);
        const value: Record<string, unknown> = { 'unknown/meta': { keep: true } };
        if (next(2) === 0) value['a/b'] = child.value;
        if (next(2) === 0) value['a~1b'] = escaped.value;
        return { schema: { type: 'object', properties: { 'a/b': child.schema, 'a~1b': escaped.schema } }, value };
      }
      if (choice === 2) {
        const item = generated(depth + 1);
        const count = next(3);
        return { schema: { type: 'array', items: item.schema }, value: Array.from({ length: count }, () => item.value) };
      }
      const item = scalar(depth + 1);
      return { schema: { type: 'object', items: item.schema }, value: { '': item.value, 'key/with~escape': item.value } };
    };

    for (let index = 0; index < 128; index += 1) {
      const { schema, value } = generated(0);
      const form = createSchemaForm(schema);
      hydrateSchemaFormModel(form, value);
      expect(serializeSchemaFormModel(form), `generated case ${index}, seed ${seed}`).toEqual(value);
    }
  });
});
