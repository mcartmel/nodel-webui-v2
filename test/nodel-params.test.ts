import { flush, flushMicrotasks, waitFor } from './helpers';
import { deferred } from './lifecycle-helpers';
import { createSchemaForm } from '../src/schema/schema-model';
import { JsViewsLinkController } from '../src/jsviews/jsviews-link-controller';
import type { NodelParams } from '../src/components/nodel-params';
import type { NodeRestartDetail } from '../src/data/node-restart-source';

function required<T>(value: T | undefined): T {
  if (value === undefined) {
    throw new Error('Expected test value to be present');
  }
  return value;
}

const paramsMock = vi.hoisted(() => ({
  getNodeParams: vi.fn(),
  getNodeParamsSchema: vi.fn(),
  saveNodeParams: vi.fn(),
  beginParamsRestartWatch: vi.fn()
}));

vi.mock('../src/api/nodel-host-client', () => ({
  getNodeParams: paramsMock.getNodeParams,
  getNodeParamsSchema: paramsMock.getNodeParamsSchema,
  saveNodeParams: paramsMock.saveNodeParams
}));

vi.mock('../src/data/node-restart-source', () => ({ beginParamsRestartWatch: paramsMock.beginParamsRestartWatch }));

function mockWatchedRestart() {
  const detail: NodeRestartDetail = { previousTimestamp: 'before', timestamp: 'after' };
  let committed = false;
  paramsMock.beginParamsRestartWatch.mockReturnValueOnce({
    commit: () => { committed = true; },
    cancel: () => { committed = false; },
    matches: (candidate: NodeRestartDetail) => committed && candidate === detail
  });
  return detail;
}

import '../src/components/nodel-params';

async function mountParams() {
  document.body.innerHTML = '<nodel-params></nodel-params>';
  await customElements.whenDefined('nodel-params');
  await waitFor(() => paramsMock.getNodeParamsSchema.mock.calls.length === 1 && paramsMock.getNodeParams.mock.calls.length === 1, {
    attempts: 100,
    intervalMs: 1
  });
  await waitFor(() => !document.body.textContent?.includes('Loading parameters'), {
    attempts: 100,
    intervalMs: 1
  });
  await flush();
  return document.querySelector('nodel-params')!;
}

function submitForm() {
  document.querySelector<HTMLFormElement>('[data-params-form]')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

async function setInputValue(input: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string) {
  input.value = value;
  input.dispatchEvent(new InputEvent('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await flush();
}

async function setCheckboxValue(input: HTMLInputElement, checked: boolean) {
  input.checked = checked;
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await flush();
}

async function openDetails(details: HTMLDetailsElement) {
  details.open = true;
  details.dispatchEvent(new Event('toggle', { bubbles: true }));
  await flush();
}

function schemaDetailsByLabel(label: string) {
  return Array.from(document.querySelectorAll<HTMLDetailsElement>('details.nodel-schema-nested'))
    .find((details) => details.querySelector('.nodel-collapse-label')?.textContent?.trim() === label) ?? null;
}

function directChildrenWithClass(element: Element, className: string) {
  return Array.from(element.children).filter((child) => child.classList.contains(className));
}

describe('nodel-params', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    paramsMock.getNodeParams.mockReset().mockResolvedValue({});
    paramsMock.getNodeParamsSchema.mockReset().mockResolvedValue({ type: 'object', properties: {} });
    paramsMock.saveNodeParams.mockReset().mockResolvedValue({});
    paramsMock.beginParamsRestartWatch.mockReset().mockReturnValue(null);
  });

  afterEach(() => {
    document.body.innerHTML = '';
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('renders normalized Java Nodel hint metadata as a placeholder', async () => {
    paramsMock.getNodeParamsSchema.mockResolvedValue({
      type: 'object',
      title: 'Parameters',
      properties: {
        port: { type: 'integer', hint: '9999', title: 'port', order: 0 }
      }
    });

    await mountParams();

    expect(document.querySelector('[data-params-form]')?.classList.contains('space-y-3')).toBe(false);
    expect(document.querySelector('[data-params-form]')?.classList.contains('gap-3')).toBe(true);
    expect(document.body.textContent).not.toContain('This form cannot be edited');
    expect(document.querySelector<HTMLInputElement>('[data-schema-field-input]')?.placeholder).toBe('9999');
  });

  it('edits stored values without saving defaults for omitted parameters', async () => {
    paramsMock.getNodeParamsSchema.mockResolvedValue({
      type: 'object',
      properties: {
        name: { type: 'string', default: 'schema value' },
        omitted: { type: 'integer', default: 42 }
      }
    });
    paramsMock.getNodeParams.mockResolvedValue({ name: 'stored value' });

    await mountParams();

    const name = required(document.querySelector<HTMLInputElement>('input[type="text"][data-schema-field-input]') ?? undefined);
    expect(name.value).toBe('stored value');
    expect(name.disabled).toBe(false);
    expect(document.body.textContent).not.toContain('This form cannot be edited');
    await setInputValue(name, 'edited value');
    submitForm();
    await waitFor(() => paramsMock.saveNodeParams.mock.calls.length === 1);

    expect(paramsMock.saveNodeParams).toHaveBeenCalledWith(
      { name: 'edited value' },
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });

  it('loads schema and params, hydrates values, and saves raw parameter payloads', async () => {
    paramsMock.getNodeParamsSchema.mockResolvedValue({
      type: 'object',
      properties: {
        testParam: { type: 'string', title: 'Test Parameter', order: 1 },
        numberParam: { type: 'integer', title: 'Number Parameter', order: 2 },
        enabled: { type: 'boolean', title: 'Enabled', order: 3 },
        mode: { type: 'string', title: 'Mode', enum: ['Auto', 'Manual'], order: 4 }
      }
    });
    paramsMock.getNodeParams.mockResolvedValue({
      testParam: 'ready',
      numberParam: 7,
      enabled: true,
      mode: 'Auto'
    });

    await mountParams();

    const textInput = document.querySelector<HTMLInputElement>('input[type="text"]')!;
    const numberInput = document.querySelector<HTMLInputElement>('input[type="number"]')!;
    const checkbox = document.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    const select = document.querySelector<HTMLSelectElement>('select')!;

    expect(textInput.value).toBe('ready');
    expect(numberInput.value).toBe('7');
    expect(checkbox.checked).toBe(true);
    expect(select.value).toBe('enum-option-0');

    await setInputValue(textInput, 'updated');
    await setInputValue(numberInput, '12');
    await setCheckboxValue(checkbox, false);
    await setInputValue(select, 'enum-option-1');

    submitForm();
    await waitFor(() => paramsMock.saveNodeParams.mock.calls.length === 1);

    expect(paramsMock.saveNodeParams).toHaveBeenCalledWith({
      testParam: 'updated',
      numberParam: 12,
      enabled: false,
      mode: 'Manual'
    }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(document.body.textContent).toContain('Saved');
  });

  it('clears the focused persistent save status at four seconds without moving focus', async () => {
    paramsMock.getNodeParamsSchema.mockResolvedValue({ type: 'object', properties: { name: { type: 'string' } } });
    paramsMock.getNodeParams.mockResolvedValue({ name: 'old' });
    const params = await mountParams();
    const input = document.querySelector<HTMLInputElement>('[data-schema-field-input]')!;
    await setInputValue(input, 'new');
    vi.useFakeTimers();
    submitForm();
    await flushMicrotasks();
    await flushMicrotasks();
    const outcome = params.querySelector<HTMLElement>('[data-params-outcome]')!;
    expect(outcome.textContent).toContain('Saved');
    outcome.focus();
    await vi.advanceTimersByTimeAsync(3999);
    expect(outcome.textContent).toContain('Saved');
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome.textContent?.trim()).toBe('');
    expect(document.activeElement).toBe(outcome);
    expect(outcome.isConnected).toBe(true);
  });

  it('blocks blank and unbounded values from an empty-schema JSON editor', async () => {
    paramsMock.getNodeParamsSchema.mockResolvedValue({});
    paramsMock.getNodeParams.mockResolvedValue({});
    await mountParams();
    const editor = document.querySelector<HTMLTextAreaElement>('[data-schema-field-input]')!;

    expect(editor).toBeTruthy();
    await setInputValue(editor, '');
    submitForm();
    await flush();
    expect(paramsMock.saveNodeParams).not.toHaveBeenCalled();

    await setInputValue(editor, '1e400');
    submitForm();
    await flush();
    expect(paramsMock.saveNodeParams).not.toHaveBeenCalled();

    await setInputValue(editor, '{"constructor":"value","__proto__":{"safe":true}}');
    submitForm();
    await waitFor(() => paramsMock.saveNodeParams.mock.calls.length === 1);
    const payload = required(paramsMock.saveNodeParams.mock.calls[0])[0] as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(payload, 'constructor')).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(payload, '__proto__')).toBe(true);
    expect(({} as { safe?: boolean }).safe).toBeUndefined();
  });

  it('renders boolean enums as selects and saves their selected raw booleans', async () => {
    paramsMock.getNodeParamsSchema.mockResolvedValue({
      type: 'object',
      properties: { enabled: { type: 'boolean', title: 'Enabled', enum: [true, false] } }
    });
    paramsMock.getNodeParams.mockResolvedValue({ enabled: true });

    await mountParams();

    const select = document.querySelector<HTMLSelectElement>('[data-schema-field-input]')!;
    expect(select).toBeInstanceOf(HTMLSelectElement);
    expect(document.querySelector<HTMLInputElement>('input[type="checkbox"]')).toBeNull();
    expect(select.value).toBe('enum-option-0');

    await setInputValue(select, 'enum-option-1');
    submitForm();
    await waitFor(() => paramsMock.saveNodeParams.mock.calls.length === 1);
    expect(paramsMock.saveNodeParams).toHaveBeenCalledWith({ enabled: false }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });

  it('blocks an unknown loaded enum until a valid identity is selected, then saves its exact raw value', async () => {
    paramsMock.getNodeParamsSchema.mockResolvedValue({
      type: 'object',
      properties: { mode: { type: 'string', title: 'Mode', enum: ['ready', 'standby'] } }
    });
    paramsMock.getNodeParams.mockResolvedValue({ mode: 'retired' });

    await mountParams();
    const select = document.querySelector<HTMLSelectElement>('[data-schema-field-input]')!;
    submitForm();
    await flush();
    expect(paramsMock.saveNodeParams).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('The loaded value does not match this field schema.');

    await setInputValue(select, 'enum-option-1');
    expect(document.body.textContent).not.toContain('The loaded value does not match this field schema.');
    submitForm();
    await waitFor(() => paramsMock.saveNodeParams.mock.calls.length === 1);
    expect(paramsMock.saveNodeParams).toHaveBeenCalledWith({ mode: 'standby' }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });

  it('does not send an undefined payload when serialization fails defensively', async () => {
    paramsMock.getNodeParamsSchema.mockResolvedValue({ type: 'object', properties: { mode: { type: 'string', enum: ['ready'] } } });
    paramsMock.getNodeParams.mockResolvedValue({ mode: 'ready' });
    await mountParams();

    const host = document.querySelector('nodel-params') as any;
    host.state.schemaForm = createSchemaForm({ type: 'object', properties: {} });
    host.state.schemaForm.rootTypeMismatch = true;
    await host.saveParams();

    expect(paramsMock.saveNodeParams).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('could not be serialized');
  });

  it('preserves original JSON property names inside object parameters', async () => {
    paramsMock.getNodeParamsSchema.mockResolvedValue({
      type: 'object',
      properties: {
        network: {
          type: 'object',
          title: 'Network',
          properties: {
            'ip-address': { type: 'string', title: 'IP address', order: 1 },
            retry_count: { type: 'integer', title: 'Retry count', order: 2 }
          }
        }
      }
    });
    paramsMock.getNodeParams.mockResolvedValue({
      network: {
        'ip-address': '10.0.0.5',
        retry_count: 2
      }
    });

    await mountParams();
    await openDetails(document.querySelector<HTMLDetailsElement>('details')!);

    const textInput = document.querySelector<HTMLInputElement>('input[type="text"]')!;
    const numberInput = document.querySelector<HTMLInputElement>('input[type="number"]')!;
    await setInputValue(textInput, '10.0.0.10');
    await setInputValue(numberInput, '5');

    submitForm();
    await waitFor(() => paramsMock.saveNodeParams.mock.calls.length === 1);

    expect(paramsMock.saveNodeParams).toHaveBeenCalledWith({
      network: {
        'ip-address': '10.0.0.10',
        retry_count: 5
      }
    }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });

  it('preserves unknown replacement fields and blocks invalid required writes', async () => {
    paramsMock.getNodeParamsSchema.mockResolvedValue({
      type: 'object',
      properties: {
        network: {
          type: 'object',
          properties: { host: { type: 'string' } }
        },
        requiredValue: { type: 'integer', required: true }
      }
    });
    paramsMock.getNodeParams.mockResolvedValue({
      network: { host: 'localhost', backendOnly: { keep: true } },
      rootBackendOnly: false
    });

    await mountParams();
    submitForm();
    await flush();
    expect(paramsMock.saveNodeParams).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('required');

    const requiredInput = document.querySelector<HTMLInputElement>('input[type="number"]')!;
    expect(requiredInput.getAttribute('aria-invalid')).toBe('true');

    await setInputValue(requiredInput, '4');
    submitForm();
    await waitFor(() => paramsMock.saveNodeParams.mock.calls.length === 1);
    expect(required(paramsMock.saveNodeParams.mock.calls[0])[0]).toEqual({
      network: { host: 'localhost', backendOnly: { keep: true } },
      requiredValue: 4,
      rootBackendOnly: false
    });
  });

  it('lets nullable parameter controls distinguish missing, null, and an empty string', async () => {
    paramsMock.getNodeParamsSchema.mockResolvedValue({
      type: 'object',
      properties: { maybe: { type: [{ type: 'string' }, { type: 'null' }] } }
    });
    paramsMock.getNodeParams.mockResolvedValue({ maybe: null });

    await mountParams();
    const presence = document.querySelector<HTMLSelectElement>('[data-schema-presence]')!;
    expect(presence.value).toBe('null');
    await setInputValue(presence, 'value');
    const input = document.querySelector<HTMLInputElement>('[data-schema-field-input]')!;
    expect(input.value).toBe('');
    submitForm();
    await waitFor(() => paramsMock.saveNodeParams.mock.calls.length === 1);
    expect(required(paramsMock.saveNodeParams.mock.calls[0])[0]).toEqual({ maybe: '' });

    paramsMock.saveNodeParams.mockReset().mockResolvedValue({});
    await setInputValue(presence, 'missing');
    submitForm();
    await waitFor(() => paramsMock.saveNodeParams.mock.calls.length === 1);
    expect(required(paramsMock.saveNodeParams.mock.calls[0])[0]).toEqual({});

    paramsMock.saveNodeParams.mockReset().mockResolvedValue({});
    await setInputValue(presence, 'null');
    submitForm();
    await waitFor(() => paramsMock.saveNodeParams.mock.calls.length === 1);
    expect(required(paramsMock.saveNodeParams.mock.calls[0])[0]).toEqual({ maybe: null });
  });

  it('reveals and focuses a collapsed invalid nested field on submit', async () => {
    paramsMock.getNodeParamsSchema.mockResolvedValue({
      type: 'object',
      properties: {
        network: {
          type: 'object',
          title: 'Network',
          properties: { host: { type: 'string', required: true } }
        }
      }
    });
    paramsMock.getNodeParams.mockResolvedValue({ network: {} });

    await mountParams();
    const network = schemaDetailsByLabel('Network')!;
    expect(network.open).toBe(false);
    submitForm();
    await waitFor(() => Boolean(network.open && document.activeElement?.matches('[data-schema-field-input]')));
    const input = network.querySelector<HTMLInputElement>('[data-schema-field-input]')!;
    expect(input).toBe(document.activeElement);
    expect(network.querySelector('[role="alert"]')?.textContent).toContain('required');
    expect(network.getAttribute('aria-describedby')).toBeTruthy();
  });

  it('exposes collapsed array minItems errors and opens the array on submit', async () => {
    paramsMock.getNodeParamsSchema.mockResolvedValue({
      type: 'object',
      properties: { servers: { type: 'array', title: 'Servers', minItems: 1, items: { type: 'string' } } }
    });
    paramsMock.getNodeParams.mockResolvedValue({ servers: [] });

    await mountParams();
    const servers = schemaDetailsByLabel('Servers')!;
    expect(servers.open).toBe(false);
    submitForm();
    await waitFor(() => servers.open);
    expect(servers.parentElement?.querySelector('[role="alert"]')?.textContent).toContain('at least 1 item');
    expect(servers.getAttribute('aria-describedby')).toBeTruthy();
  });

  it('renders an empty state when there are no parameter schema fields', async () => {
    paramsMock.getNodeParamsSchema.mockResolvedValue({ type: 'object', properties: {} });
    paramsMock.getNodeParams.mockResolvedValue({});

    await mountParams();

    expect(document.body.textContent).toContain('No parameters.');
    submitForm();
    await flush();
    expect(paramsMock.saveNodeParams).not.toHaveBeenCalled();
  });

  it('renders load and save errors', async () => {
    paramsMock.getNodeParamsSchema.mockRejectedValueOnce(new Error('Schema unavailable'));
    paramsMock.getNodeParams.mockResolvedValueOnce({});

    await mountParams();

    expect(document.body.textContent).toContain('Schema unavailable');
    expect(document.body.textContent).not.toContain('No parameters.');

    paramsMock.getNodeParamsSchema.mockResolvedValueOnce({
      type: 'object',
      properties: {
        testParam: { type: 'string', title: 'Test Parameter' }
      }
    });
    paramsMock.getNodeParams.mockResolvedValueOnce({ testParam: 'ready' });
    paramsMock.saveNodeParams.mockRejectedValueOnce(new Error('Save failed'));

    await mountParams();
    submitForm();
    await waitFor(() => document.body.textContent?.includes('Save failed'));

    expect(paramsMock.saveNodeParams).toHaveBeenCalledWith({ testParam: 'ready' }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });

  it('supports array add, remove, and move controls from the shared schema form', async () => {
    paramsMock.getNodeParamsSchema.mockResolvedValue({
      type: 'object',
      properties: {
        servers: {
          type: 'array',
          title: 'Servers',
          items: { type: 'string' }
        }
      }
    });
    paramsMock.getNodeParams.mockResolvedValue({ servers: ['alpha', 'beta'] });

    await mountParams();
    await openDetails(document.querySelector<HTMLDetailsElement>('details')!);

    const firstRemove = document.querySelector<HTMLButtonElement>('[data-schema-array-remove]')!;
    firstRemove.click();
    await flush();

    document.querySelector<HTMLButtonElement>('[data-schema-array-add]')?.click();
    await flush();

    const inputs = Array.from(document.querySelectorAll<HTMLInputElement>('input[type="text"]'));
    expect(inputs.map((input) => input.value)).toEqual(['beta', '']);
    await setInputValue(required(inputs[1]), 'gamma');

    const moveUpButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-schema-array-move="up"]'));
    required(moveUpButtons[1]).click();
    await flush();

    submitForm();
    await waitFor(() => paramsMock.saveNodeParams.mock.calls.length === 1);

    expect(paramsMock.saveNodeParams).toHaveBeenCalledWith({
      servers: ['gamma', 'beta']
    }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });

  it('enforces both array add/remove boundaries for minItems and maxItems', async () => {
    paramsMock.getNodeParamsSchema.mockResolvedValue({
      type: 'object',
      properties: { servers: { type: 'array', title: 'Servers', minItems: 1, maxItems: 2, items: { type: 'string' } } }
    });
    paramsMock.getNodeParams.mockResolvedValue({ servers: ['alpha'] });

    await mountParams();
    await openDetails(schemaDetailsByLabel('Servers')!);
    expect(document.querySelector<HTMLButtonElement>('[data-schema-array-remove]')?.disabled).toBe(true);
    document.querySelector<HTMLButtonElement>('[data-schema-array-add]')?.click();
    await flush();
    expect(document.querySelectorAll('[data-schema-array-entry]')).toHaveLength(2);
    expect(document.querySelector<HTMLButtonElement>('[data-schema-array-add]')?.disabled).toBe(true);
    document.querySelector<HTMLButtonElement>('[data-schema-array-remove]')?.click();
    await flush();
    expect(document.querySelectorAll('[data-schema-array-entry]')).toHaveLength(1);
    expect(document.querySelector<HTMLButtonElement>('[data-schema-array-remove]')?.disabled).toBe(true);
  });

  it('clears Saved after array add, move, and remove, but not after inert clicks', async () => {
    paramsMock.getNodeParamsSchema.mockResolvedValue({
      type: 'object',
      properties: { servers: { type: 'array', title: 'Servers', minItems: 1, maxItems: 2, items: { type: 'string' } } }
    });
    paramsMock.getNodeParams.mockResolvedValue({ servers: ['alpha'] });
    const params = await mountParams();
    const servers = schemaDetailsByLabel('Servers')!;
    await openDetails(servers);
    const outcome = params.querySelector('[data-params-outcome]')!;
    const save = async (values: string[]) => {
      submitForm();
      await flushMicrotasks();
      expect(paramsMock.saveNodeParams).toHaveBeenLastCalledWith({ servers: values }, expect.anything());
      expect(outcome.textContent).toBe('Saved');
    };
    const currentValues = () => Array.from(servers.querySelectorAll<HTMLInputElement>('input')).map((input) => input.value);

    await save(['alpha']);
    outcome.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    // Deliver a click to a recognized control whose operation is blocked by minItems.
    servers.querySelector('[data-schema-array-remove]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(outcome.textContent).toBe('Saved');
    expect(currentValues()).toEqual(['alpha']);

    servers.querySelector<HTMLButtonElement>('[data-schema-array-add]')!.click();
    expect(currentValues()).toEqual(['alpha', '']);
    expect(outcome.textContent).toBe('');

    await save(['alpha', '']);
    servers.querySelector<HTMLButtonElement>('[data-schema-array-move="down"]')!.click();
    expect(currentValues()).toEqual(['', 'alpha']);
    expect(outcome.textContent).toBe('');

    await save(['', 'alpha']);
    servers.querySelector<HTMLButtonElement>('[data-schema-array-remove]')!.click();
    expect(currentValues()).toEqual(['alpha']);
    expect(outcome.textContent).toBe('');
    expect(outcome.isConnected).toBe(true);
  });

  it('edits nullable object array entries between value and null and preserves reordered payloads', async () => {
    paramsMock.getNodeParamsSchema.mockResolvedValue({
      type: 'object',
      properties: {
        rows: {
          type: 'array',
          title: 'Rows',
          items: { type: [{ type: 'object', properties: { name: { type: 'string' } } }, { type: 'null' }] }
        }
      }
    });
    paramsMock.getNodeParams.mockResolvedValue({ rows: [null, {}] });

    await mountParams();
    await openDetails(schemaDetailsByLabel('Rows')!);
    let states = Array.from(document.querySelectorAll<HTMLSelectElement>('[data-schema-array-presence]'));
    expect(states.map((select) => select.value)).toEqual(['null', 'value']);
    await setInputValue(required(states[0]), 'value');
    await waitFor(() => document.querySelectorAll('[data-schema-array-presence]').length === 2);
    const name = document.querySelector<HTMLInputElement>('[data-schema-array-entry] [data-schema-field-input]')!;
    await setInputValue(name, 'first');
    states = Array.from(document.querySelectorAll<HTMLSelectElement>('[data-schema-array-presence]'));
    await setInputValue(required(states[1]), 'null');
    const moveDown = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-schema-array-move="down"]'))[0];
    required(moveDown).click();
    await flush();
    submitForm();
    await waitFor(() => paramsMock.saveNodeParams.mock.calls.length === 1);
    expect(required(paramsMock.saveNodeParams.mock.calls[0])[0]).toEqual({ rows: [null, { name: 'first' }] });
  });

  it('does not offer Missing for nullable scalar array items and blocks forged absent items', async () => {
    paramsMock.getNodeParamsSchema.mockResolvedValue({
      type: 'object',
      properties: { values: { type: 'array', title: 'Values', items: { type: [{ type: 'string' }, { type: 'null' }] } } }
    });
    paramsMock.getNodeParams.mockResolvedValue({ values: [null, 'ready'] });

    await mountParams();
    await openDetails(schemaDetailsByLabel('Values')!);
    const states = Array.from(document.querySelectorAll<HTMLSelectElement>('[data-schema-presence]'));
    expect(states).toHaveLength(2);
    expect(states.every((select) => Array.from(select.options).every((option) => option.value !== 'missing'))).toBe(true);

    const host = document.querySelector('nodel-params') as any;
    const values = host.state.schemaForm.fields.find((candidate: any) => candidate.key === 'values');
    values.entries[0].valueField.present = false;
    submitForm();
    await flush();
    expect(paramsMock.saveNodeParams).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('array item');
  });

  it('activates missing nullable ancestors when editing a child or adding an array item', async () => {
    paramsMock.getNodeParamsSchema.mockResolvedValue({
      type: 'object',
      properties: {
        config: { type: [{ type: 'object', title: 'Config', properties: { name: { type: 'string' } } }, { type: 'null' }] },
        values: { type: [{ type: 'array', title: 'Values', items: { type: 'string' } }, { type: 'null' }] }
      }
    });
    paramsMock.getNodeParams.mockResolvedValue({});

    await mountParams();
    const config = schemaDetailsByLabel('Config')!;
    const configState = config.parentElement?.querySelector<HTMLSelectElement>('[data-schema-presence]')!;
    expect(configState.value).toBe('missing');
    await openDetails(config);
    await setInputValue(config.querySelector<HTMLInputElement>('[data-schema-field-input]')!, 'active');
    expect(config.parentElement?.querySelector<HTMLSelectElement>('[data-schema-presence]')?.value).toBe('value');

    const values = schemaDetailsByLabel('Values')!;
    const valuesState = values.parentElement?.querySelector<HTMLSelectElement>('[data-schema-presence]')!;
    expect(valuesState.value).toBe('missing');
    await openDetails(values);
    values.querySelector<HTMLButtonElement>('[data-schema-array-add]')?.click();
    await flush();
    expect(values.parentElement?.querySelector<HTMLSelectElement>('[data-schema-presence]')?.value).toBe('value');

    submitForm();
    await waitFor(() => paramsMock.saveNodeParams.mock.calls.length === 1);
    expect(required(paramsMock.saveNodeParams.mock.calls[0])[0]).toEqual({ config: { name: 'active' }, values: [''] });
  });

  it('activates a missing nullable parent when a nested nullable child is set to null', async () => {
    paramsMock.getNodeParamsSchema.mockResolvedValue({
      type: 'object',
      properties: {
        config: {
          type: [
            {
              type: 'object',
              properties: {
                child: { type: [{ type: 'string' }, { type: 'null' }], title: 'Child' }
              }
            },
            { type: 'null' }
          ],
          title: 'Config'
        }
      }
    });
    paramsMock.getNodeParams.mockResolvedValue({});

    await mountParams();

    const config = schemaDetailsByLabel('Config')!;
    await openDetails(config);
    const parentPresence = config.parentElement?.querySelector<HTMLSelectElement>('[aria-label="Config state"]')!;
    const childPresence = config.querySelector<HTMLSelectElement>('[aria-label="Child state"]')!;
    expect(parentPresence.value).toBe('missing');

    await setInputValue(childPresence, 'null');
    await waitFor(() => parentPresence.value === 'value');
    expect(parentPresence.value).toBe('value');

    submitForm();
    await waitFor(() => paramsMock.saveNodeParams.mock.calls.length === 1);
    expect(required(paramsMock.saveNodeParams.mock.calls[0])[0]).toEqual({ config: { child: null } });
  });

  it('uses shared schema stacks for nested object arrays and array entries', async () => {
    paramsMock.getNodeParamsSchema.mockResolvedValue({
      type: 'object',
      properties: {
        lighting: {
          type: 'object',
          title: 'Lighting',
          properties: {
            mode: { type: 'string', title: 'Mode', order: 1 },
            segments: {
              type: 'array',
              title: 'Segments',
              order: 2,
              items: {
                type: 'object',
                properties: {
                  segmentId: { type: 'integer', title: 'Segment ID', order: 1 },
                  startLed: { type: 'integer', title: 'Start LED', order: 2 },
                  colours: {
                    type: 'array',
                    title: 'Colours',
                    order: 3,
                    items: {
                      type: 'object',
                      properties: {
                        red: { type: 'integer', title: 'Red', order: 1 },
                        green: { type: 'integer', title: 'Green', order: 2 }
                      }
                    }
                  },
                  effect: { type: 'string', title: 'Effect', order: 4 }
                }
              }
            }
          }
        }
      }
    });
    paramsMock.getNodeParams.mockResolvedValue({
      lighting: {
        mode: 'solid',
        segments: [
          {
            segmentId: 1,
            startLed: 0,
            colours: [{ red: 255, green: 0 }],
            effect: 'blink'
          }
        ]
      }
    });

    await mountParams();

    expect(document.querySelector('.nodel-schema-form')?.classList.contains('nodel-schema-stack')).toBe(true);

    const lighting = schemaDetailsByLabel('Lighting')!;
    await openDetails(lighting);
    expect(lighting.querySelector('.nodel-schema-nested-content')?.classList.contains('nodel-schema-stack')).toBe(true);

    const segments = schemaDetailsByLabel('Segments')!;
    await openDetails(segments);

    const segmentEntry = segments.querySelector('.nodel-schema-array-entry')!;
    expect(directChildrenWithClass(segmentEntry, 'nodel-schema-field')).toHaveLength(0);
    const segmentEntryStacks = directChildrenWithClass(segmentEntry, 'nodel-schema-stack');
    expect(segmentEntryStacks).toHaveLength(1);
    expect(directChildrenWithClass(required(segmentEntryStacks[0]), 'nodel-schema-field').length).toBeGreaterThan(1);

    const colours = schemaDetailsByLabel('Colours')!;
    await openDetails(colours);
    expect(colours.querySelector('.nodel-schema-nested-content')?.classList.contains('nodel-schema-stack')).toBe(true);

    const colourEntry = colours.querySelector('.nodel-schema-array-entry')!;
    expect(directChildrenWithClass(colourEntry, 'nodel-schema-field')).toHaveLength(0);
    const colourEntryStacks = directChildrenWithClass(colourEntry, 'nodel-schema-stack');
    expect(colourEntryStacks).toHaveLength(1);
    expect(directChildrenWithClass(required(colourEntryStacks[0]), 'nodel-schema-field').length).toBeGreaterThan(1);
  });

  it('refreshes schema and values after a node restart', async () => {
    paramsMock.getNodeParamsSchema.mockResolvedValueOnce({
      type: 'object',
      properties: {
        first: { type: 'string', title: 'First' }
      }
    });
    paramsMock.getNodeParams.mockResolvedValueOnce({ first: 'ready' });

    const element = await mountParams();
    expect(document.querySelector<HTMLInputElement>('input[type="text"]')?.value).toBe('ready');

    paramsMock.getNodeParamsSchema.mockResolvedValueOnce({
      type: 'object',
      properties: {
        second: { type: 'string', title: 'Second' }
      }
    });
    paramsMock.getNodeParams.mockResolvedValueOnce({ second: 'fresh' });

    const refreshResult = await (element as any).refreshAfterRestart();
    expect(refreshResult).toMatchObject({ status: 'verified' });
    await waitFor(() => document.querySelector<HTMLInputElement>('input[type="text"]')?.value === 'fresh');

    expect(document.body.textContent).toContain('Second');
    expect(document.body.textContent).not.toContain('First');
    expect(paramsMock.getNodeParamsSchema).toHaveBeenCalledTimes(2);
    expect(paramsMock.getNodeParams).toHaveBeenCalledTimes(2);
  });

  it('reports a failed restart refresh while rendering the existing parameter error', async () => {
    const element = await mountParams();
    paramsMock.getNodeParamsSchema.mockRejectedValueOnce(new Error('Parameter schema unavailable'));
    paramsMock.getNodeParams.mockResolvedValueOnce({});

    const result = await (element as any).refreshAfterRestart();

    expect(result).toMatchObject({ status: 'failed', detail: 'Parameter schema unavailable' });
    expect(element.textContent).toContain('Parameter schema unavailable');
  });

  it('keeps the live Params workbench and carries disclosures and focus by path through restart refresh', async () => {
    const schema = { type: 'object', properties: {
      room: { type: 'object', title: 'Room', properties: { name: { type: 'string', title: 'Name' } } },
      servers: { type: 'array', title: 'Servers', items: { type: 'string' } }
    } };
    paramsMock.getNodeParamsSchema.mockResolvedValue(schema);
    paramsMock.getNodeParams.mockResolvedValue({ room: { name: 'Kitchen' }, servers: ['one', 'two'] });
    const params = await mountParams();
    const room = schemaDetailsByLabel('Room')!;
    const servers = schemaDetailsByLabel('Servers')!;
    await openDetails(room);
    await openDetails(servers);
    const focused = room.querySelector<HTMLInputElement>('[data-schema-field-input]')!;
    focused.focus();
    const previousId = focused.id;
    const schemaResponse = deferred<unknown>();
    const paramsResponse = deferred<unknown>();
    paramsMock.getNodeParamsSchema.mockImplementationOnce(() => schemaResponse.promise);
    paramsMock.getNodeParams.mockImplementationOnce(() => paramsResponse.promise);

    const refresh = (params as any).refreshAfterRestart() as Promise<unknown>;
    await waitFor(() => paramsMock.getNodeParamsSchema.mock.calls.length === 2);
    expect(params.querySelector('[data-params-form]')?.getAttribute('aria-busy')).toBe('true');
    expect(params.querySelector('input[data-schema-field-input]')).toBe(focused);
    expect(params.textContent).not.toContain('Loading parameters');
    schemaResponse.resolve(schema);
    paramsResponse.resolve({ room: { name: 'Kitchen' }, servers: ['fresh'] });
    await expect(refresh).resolves.toMatchObject({ status: 'verified' });

    const refreshedRoom = schemaDetailsByLabel('Room')!;
    const refreshedServers = schemaDetailsByLabel('Servers')!;
    const refreshedName = refreshedRoom.querySelector<HTMLInputElement>('[data-schema-field-input]')!;
    expect(refreshedRoom.open).toBe(true);
    expect(refreshedServers.open).toBe(true);
    expect(refreshedName.value).toBe('Kitchen');
    expect((params as any).state.schemaForm.fields[0].children[0].controlId).not.toBe(previousId);
    expect(refreshedName.id).not.toBe(previousId);
    expect(document.activeElement).toBe(refreshedName);
  });

  it('preserves local scalar and array edits made before or during a restart fetch', async () => {
    paramsMock.getNodeParamsSchema.mockResolvedValue({ type: 'object', properties: {
      room: { type: 'string', title: 'Room' },
      servers: { type: 'array', title: 'Servers', items: { type: 'string' } }
    } });
    paramsMock.getNodeParams.mockResolvedValue({ room: 'Kitchen', servers: ['one'] });
    const params = await mountParams();
    const room = params.querySelector<HTMLInputElement>('input[data-schema-field-input]')!;
    const servers = schemaDetailsByLabel('Servers')!;
    await openDetails(servers);
    await setInputValue(servers.querySelector<HTMLInputElement>('[data-schema-field-input]')!, 'local array edit');
    await setInputValue(room, 'Pre-refresh edit');
    const resultBefore = await (params as any).refreshAfterRestart();
    expect(resultBefore).toMatchObject({ status: 'dirty-preserved' });
    expect(room.value).toBe('Pre-refresh edit');

    paramsMock.getNodeParamsSchema.mockResolvedValue({ type: 'object', properties: {
      room: { type: 'string', title: 'Room' },
      servers: { type: 'array', title: 'Servers', items: { type: 'string' } }
    } });
    const pendingValues = deferred<unknown>();
    paramsMock.getNodeParams.mockImplementationOnce(() => pendingValues.promise);
    const pending = (params as any).refreshAfterRestart() as Promise<unknown>;
    await waitFor(() => paramsMock.getNodeParams.mock.calls.length === 3);
    await setInputValue(room, 'Edited during refresh');
    pendingValues.resolve({ room: 'Remote overwrite', servers: ['remote'] });
    await expect(pending).resolves.toMatchObject({ status: 'dirty-preserved' });
    expect(room.value).toBe('Edited during refresh');
    expect((params.querySelector('[data-schema-array-entry] input[data-schema-field-input]') as HTMLInputElement | null)?.value).toBe('local array edit');
  });

  it('rejects a stale read when a successful Params save overlaps the pending refresh', async () => {
    const watched = mockWatchedRestart();
    paramsMock.getNodeParamsSchema.mockResolvedValue({ type: 'object', properties: { room: { type: 'string', title: 'Room' } } });
    paramsMock.getNodeParams.mockResolvedValue({ room: 'Kitchen' });
    const params = await mountParams();
    const room = params.querySelector<HTMLInputElement>('[data-schema-field-input]')!;
    await setInputValue(room, 'Study');

    const staleRead = deferred<unknown>();
    paramsMock.getNodeParams.mockImplementationOnce(() => staleRead.promise);
    const refresh = (params as any).refreshAfterRestart() as Promise<unknown>;
    await waitFor(() => paramsMock.getNodeParams.mock.calls.length === 2);

    const saveResponse = deferred<void>();
    paramsMock.saveNodeParams.mockImplementationOnce(() => saveResponse.promise);
    submitForm();
    await waitFor(() => paramsMock.saveNodeParams.mock.calls.length === 1);
    saveResponse.resolve();
    await flushMicrotasks();
    expect(params.querySelector('[data-params-outcome]')?.textContent).toBe('Saved');

    staleRead.resolve({ room: 'Kitchen' });
    await expect(refresh).resolves.toMatchObject({ status: 'dirty-preserved' });
    expect(room.value).toBe('Study');
    expect(params.querySelector('[data-params-outcome]')?.textContent).toBe('Saved');
    expect((params as any).consumeRestartStatusAnnouncement()).toBe(false);

    paramsMock.getNodeParams.mockResolvedValue({ room: 'Study' });
    await (params as any).refreshAfterRestart(undefined, watched);
    expect(params.querySelector('[data-params-outcome]')?.textContent).toBe('Saved · node reloaded');
  });

  it('does not fetch or verify a restart while a Params save is already pending', async () => {
    paramsMock.getNodeParamsSchema.mockResolvedValue({ type: 'object', properties: { room: { type: 'string', title: 'Room' } } });
    paramsMock.getNodeParams.mockResolvedValue({ room: 'Kitchen' });
    const params = await mountParams();
    const saveResponse = deferred<void>();
    paramsMock.saveNodeParams.mockImplementationOnce(() => saveResponse.promise);
    submitForm();
    await waitFor(() => paramsMock.saveNodeParams.mock.calls.length === 1);
    const readsBefore = paramsMock.getNodeParams.mock.calls.length;
    const result = await (params as any).refreshAfterRestart();
    expect(result).toMatchObject({ status: 'dirty-preserved' });
    expect(paramsMock.getNodeParams.mock.calls.length).toBe(readsBefore);
    expect(params.querySelector('[data-params-outcome]')?.textContent).not.toContain('node reloaded');
    saveResponse.resolve();
    await flushMicrotasks();
  });

  it('does not steal focus or reopen a disclosure changed while refresh is pending', async () => {
    paramsMock.getNodeParamsSchema.mockResolvedValue({ type: 'object', properties: {
      room: { type: 'object', title: 'Room', properties: { name: { type: 'string', title: 'Name' } } }
    } });
    paramsMock.getNodeParams.mockResolvedValue({ room: { name: 'Kitchen' } });
    const params = await mountParams();
    const room = schemaDetailsByLabel('Room')!;
    await openDetails(room);
    const name = room.querySelector<HTMLInputElement>('[data-schema-field-input]')!;
    name.focus();
    const pending = deferred<unknown>();
    paramsMock.getNodeParams.mockImplementationOnce(() => pending.promise);
    const refresh = (params as any).refreshAfterRestart() as Promise<unknown>;
    await waitFor(() => paramsMock.getNodeParamsSchema.mock.calls.length === 2);
    room.querySelector('summary')!.click();
    await waitFor(() => !room.open);
    room.dispatchEvent(new Event('toggle'));
    const outside = document.createElement('button');
    outside.textContent = 'Other control';
    document.body.append(outside);
    outside.focus();
    pending.resolve({ room: { name: 'Remote' } });
    await expect(refresh).resolves.toMatchObject({ status: 'verified' });
    expect(schemaDetailsByLabel('Room')!.open).toBe(false);
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  it('captures the latest in-form field focus at the refresh swap', async () => {
    paramsMock.getNodeParamsSchema.mockResolvedValue({ type: 'object', properties: {
      room: { type: 'object', title: 'Room', properties: {
        name: { type: 'string', title: 'Name' }, code: { type: 'string', title: 'Code' }
      } }
    } });
    paramsMock.getNodeParams.mockResolvedValue({ room: { name: 'Kitchen', code: 'K1' } });
    const params = await mountParams();
    const room = schemaDetailsByLabel('Room')!;
    await openDetails(room);
    const fields = room.querySelectorAll<HTMLInputElement>('[data-schema-field-input]');
    fields.item(0).focus();
    const staleRead = deferred<unknown>();
    paramsMock.getNodeParams.mockImplementationOnce(() => staleRead.promise);
    const refresh = (params as any).refreshAfterRestart() as Promise<unknown>;
    await waitFor(() => paramsMock.getNodeParams.mock.calls.length === 2);
    fields.item(1).focus();
    staleRead.resolve({ room: { name: 'Kitchen', code: 'K1' } });
    await expect(refresh).resolves.toMatchObject({ status: 'verified' });
    const refreshedFields = schemaDetailsByLabel('Room')!.querySelectorAll<HTMLInputElement>('[data-schema-field-input]');
    expect(document.activeElement).toBe(refreshedFields.item(1));
  });

  it.each([
    ['button[type="submit"]', false],
    ['[data-params-outcome]', false],
    ['button[type="submit"]', true],
    ['[data-params-outcome]', true]
  ] as const)('restores rebuilt %s only if no newer focus won (moved: %s)', async (selector, moved) => {
    paramsMock.getNodeParamsSchema.mockResolvedValue({ type: 'object', properties: { room: { type: 'string' } } });
    paramsMock.getNodeParams.mockResolvedValue({ room: 'Kitchen' });
    const params = await mountParams() as NodelParams;
    const oldControl = params.querySelector<HTMLElement>(selector)!;
    oldControl.focus();
    expect(document.activeElement).toBe(oldControl);
    const oldLink = JsViewsLinkController.prototype.link;
    const rebuilt = deferred<void>();
    const complete = deferred<void>();
    const link = vi.spyOn(JsViewsLinkController.prototype, 'link').mockImplementationOnce(async function (this: JsViewsLinkController, ...args) {
      const result = await oldLink.apply(this, args);
      rebuilt.resolve();
      await complete.promise;
      return result;
    });
    try {
      const refresh = params.refreshAfterRestart();
      await rebuilt.promise;
      const newControl = params.querySelector<HTMLElement>(selector)!;
      expect(newControl).not.toBe(oldControl);
      expect(document.activeElement).toBe(document.body);
      if (moved) {
        const outside = document.createElement('button');
        document.body.append(outside);
        outside.focus();
        expect(document.activeElement).toBe(outside);
        outside.remove();
      }
      complete.resolve();
      await expect(refresh).resolves.toMatchObject({ status: 'verified' });
      expect(document.activeElement).toBe(moved ? document.body : newControl);
    } finally {
      complete.resolve();
      link.mockRestore();
    }
  });

  it('keeps the current form on refresh failure and ignores stale and disconnected refresh results', async () => {
    paramsMock.getNodeParamsSchema.mockResolvedValue({ type: 'object', properties: { room: { type: 'string', title: 'Room' } } });
    paramsMock.getNodeParams.mockResolvedValue({ room: 'Kitchen' });
    const params = await mountParams();
    const original = params.querySelector<HTMLInputElement>('[data-schema-field-input]')!;
    const failedSchema = await (params as any).refreshAfterRestart();
    expect(failedSchema).toMatchObject({ status: 'verified' });

    paramsMock.getNodeParamsSchema.mockRejectedValueOnce(new Error('Refresh unavailable'));
    paramsMock.getNodeParams.mockResolvedValueOnce({ room: 'Remote' });
    const failure = await (params as any).refreshAfterRestart();
    expect(failure).toMatchObject({ status: 'failed' });
    expect(params.querySelector('[data-schema-field-input]')).not.toBeNull();
    expect(params.textContent).toContain('Refresh unavailable');

    const staleSchema = deferred<unknown>();
    const staleValues = deferred<unknown>();
    paramsMock.getNodeParamsSchema.mockImplementationOnce(() => staleSchema.promise);
    paramsMock.getNodeParams.mockImplementationOnce(() => staleValues.promise);
    const stale = (params as any).refreshAfterRestart() as Promise<unknown>;
    await waitFor(() => paramsMock.getNodeParamsSchema.mock.calls.length === 4);
    params.remove();
    staleSchema.resolve({ type: 'object', properties: { stale: { type: 'string' } } });
    staleValues.resolve({ stale: 'stale' });
    await expect(stale).resolves.toMatchObject({ status: 'superseded' });
    expect(original.isConnected).toBe(false);
  });

  it('clears an initial load error when a later restart refresh succeeds', async () => {
    paramsMock.getNodeParamsSchema.mockRejectedValueOnce(new Error('Initial schema unavailable'));
    paramsMock.getNodeParams.mockResolvedValue({ room: 'Kitchen' });
    const params = await mountParams();
    expect(params.textContent).toContain('Initial schema unavailable');
    paramsMock.getNodeParamsSchema.mockResolvedValue({ type: 'object', properties: { room: { type: 'string', title: 'Room' } } });
    paramsMock.getNodeParams.mockResolvedValue({ room: 'Kitchen' });
    const result = await (params as any).refreshAfterRestart();
    expect(result).toMatchObject({ status: 'verified' });
    expect(params.textContent).not.toContain('Initial schema unavailable');
    expect((params.querySelector('[data-schema-field-input]') as HTMLInputElement | null)?.value).toBe('Kitchen');
  });

  it('announces reload only after a successful associated Params save refresh', async () => {
    const watched = mockWatchedRestart();
    paramsMock.getNodeParamsSchema.mockResolvedValue({ type: 'object', properties: { room: { type: 'string', title: 'Room' } } });
    paramsMock.getNodeParams.mockResolvedValue({ room: 'Kitchen' });
    const params = await mountParams();
    const room = params.querySelector<HTMLInputElement>('[data-schema-field-input]')!;
    await setInputValue(room, 'Study');
    submitForm();
    await waitFor(() => paramsMock.saveNodeParams.mock.calls.length === 1);
    await flushMicrotasks();
    expect(params.querySelector('[data-params-outcome]')?.textContent).toBe('Saved');
    await (params as any).refreshAfterRestart(undefined, watched);
    expect(params.querySelector('[data-params-outcome]')?.textContent).toBe('Saved · node reloaded');

    (params as any).cancelPendingReload();
    await (params as any).refreshAfterRestart();
    expect(params.querySelector('[data-params-outcome]')?.textContent).toBe('Saved · node reloaded');
    expect((params as any).consumeRestartStatusAnnouncement({ ...watched })).toBe(false);
    expect((params as any).consumeRestartStatusAnnouncement(watched)).toBe(true);
    expect((params as any).consumeRestartStatusAnnouncement(watched)).toBe(false);
  });

  it('does not claim a node reload when the post-save Params refresh fails', async () => {
    const watched = mockWatchedRestart();
    paramsMock.getNodeParamsSchema.mockResolvedValue({ type: 'object', properties: { room: { type: 'string', title: 'Room' } } });
    paramsMock.getNodeParams.mockResolvedValue({ room: 'Kitchen' });
    const params = await mountParams();
    const room = params.querySelector<HTMLInputElement>('[data-schema-field-input]')!;
    await setInputValue(room, 'Study');
    submitForm();
    await waitFor(() => paramsMock.saveNodeParams.mock.calls.length === 1);
    await flushMicrotasks();
    paramsMock.getNodeParamsSchema.mockRejectedValueOnce(new Error('Reload failed'));
    await (params as any).refreshAfterRestart(undefined, watched);
    expect(params.querySelector('[data-params-outcome]')?.textContent).toBe('Saved');
    expect(params.querySelector('[data-params-outcome]')?.textContent).not.toContain('node reloaded');
  });

  it('does not attribute a separate binding restart to a pending Params save', async () => {
    const watched = mockWatchedRestart();
    paramsMock.getNodeParamsSchema.mockResolvedValue({ type: 'object', properties: { room: { type: 'string', title: 'Room' } } });
    paramsMock.getNodeParams.mockResolvedValue({ room: 'Kitchen' });
    const params = await mountParams();
    const room = params.querySelector<HTMLInputElement>('[data-schema-field-input]')!;
    await setInputValue(room, 'Study');
    submitForm();
    await waitFor(() => paramsMock.saveNodeParams.mock.calls.length === 1);
    await flushMicrotasks();
    expect(params.querySelector('[data-params-outcome]')?.textContent).toBe('Saved');
    (params as any).cancelPendingReload();
    await (params as any).refreshAfterRestart(undefined, watched);
    expect(params.querySelector('[data-params-outcome]')?.textContent).toBe('Saved');
    expect((params as any).consumeRestartStatusAnnouncement()).toBe(false);
  });

  it('keeps successful Params reload attribution local to the saving host', async () => {
    const watched = mockWatchedRestart();
    paramsMock.getNodeParamsSchema.mockResolvedValue({ type: 'object', properties: { room: { type: 'string', title: 'Room' } } });
    paramsMock.getNodeParams.mockResolvedValue({ room: 'Kitchen' });
    document.body.innerHTML = '<nodel-params id="first"></nodel-params><nodel-params id="second"></nodel-params>';
    await waitFor(() => paramsMock.getNodeParamsSchema.mock.calls.length === 2 && paramsMock.getNodeParams.mock.calls.length === 2);
    await waitFor(() => !document.body.textContent?.includes('Loading parameters'));
    await flush();
    const first = document.querySelector<HTMLElement>('#first')!;
    const second = document.querySelector<HTMLElement>('#second')!;
    const room = first.querySelector<HTMLInputElement>('[data-schema-field-input]')!;
    await setInputValue(room, 'Study');
    first.querySelector<HTMLFormElement>('[data-params-form]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await waitFor(() => paramsMock.saveNodeParams.mock.calls.length === 1);
    await flushMicrotasks();
    await (first as any).refreshAfterRestart(undefined, watched);
    await (second as any).refreshAfterRestart(undefined, watched);
    expect(first.querySelector('[data-params-outcome]')?.textContent).toBe('Saved · node reloaded');
    expect(second.querySelector('[data-params-outcome]')?.textContent).toBe('');
    expect((second as any).consumeRestartStatusAnnouncement()).toBe(false);
  });

  it('clears pending reload attribution when the Params host reconnects', async () => {
    const watched = mockWatchedRestart();
    paramsMock.getNodeParamsSchema.mockResolvedValue({ type: 'object', properties: { room: { type: 'string', title: 'Room' } } });
    paramsMock.getNodeParams.mockResolvedValue({ room: 'Kitchen' });
    const params = await mountParams();
    const room = params.querySelector<HTMLInputElement>('[data-schema-field-input]')!;
    await setInputValue(room, 'Study');
    submitForm();
    await waitFor(() => paramsMock.saveNodeParams.mock.calls.length === 1);
    await flushMicrotasks();
    params.remove();
    document.body.append(params);
    await waitFor(() => paramsMock.getNodeParamsSchema.mock.calls.length === 2 && paramsMock.getNodeParams.mock.calls.length === 2);
    await waitFor(() => !params.textContent?.includes('Loading parameters'));
    await (params as any).refreshAfterRestart(undefined, watched);
    expect(params.querySelector('[data-params-outcome]')?.textContent).toBe('');
    expect((params as any).consumeRestartStatusAnnouncement()).toBe(false);
  });

  it('clears stale saving state when reconnected during an abort-insensitive save', async () => {
    paramsMock.getNodeParamsSchema.mockResolvedValue({
      type: 'object',
      properties: { value: { type: 'string', title: 'Value' } }
    });
    paramsMock.getNodeParams.mockResolvedValue({ value: 'ready' });
    let resolveSave!: (value: unknown) => void;
    paramsMock.saveNodeParams.mockImplementationOnce(() => new Promise((resolve) => {
      resolveSave = resolve;
    }));
    const params = await mountParams();
    submitForm();
    await waitFor(() => paramsMock.saveNodeParams.mock.calls.length === 1);

    params.remove();
    document.body.append(params);
    await waitFor(() => paramsMock.getNodeParamsSchema.mock.calls.length === 2);
    await waitFor(() => params.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled === false);
    resolveSave({});
    await flush();

    expect(params.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false);
    expect(params.textContent).not.toContain('Parameters saved.');
  });

  it('keeps only reconnected schema and values when the initial load ignores abort', async () => {
    const staleSchema = deferred<unknown>();
    const staleValues = deferred<unknown>();
    paramsMock.getNodeParamsSchema
      .mockImplementationOnce(() => staleSchema.promise)
      .mockResolvedValueOnce({ type: 'object', properties: { current: { type: 'string', title: 'Current' } } });
    paramsMock.getNodeParams
      .mockImplementationOnce(() => staleValues.promise)
      .mockResolvedValueOnce({ current: 'fresh' });
    const params = document.createElement('nodel-params');
    document.body.append(params);
    await waitFor(() => paramsMock.getNodeParamsSchema.mock.calls.length === 1);

    params.remove();
    document.body.append(params);
    await waitFor(() => params.querySelector<HTMLInputElement>('input[type="text"]')?.value === 'fresh');
    staleSchema.resolve({ type: 'object', properties: { stale: { type: 'string', title: 'Stale' } } });
    staleValues.resolve({ stale: 'old' });
    await flush();

    expect(params.querySelectorAll('[data-schema-field-input]')).toHaveLength(1);
    expect(params.querySelector<HTMLInputElement>('input[type="text"]')?.value).toBe('fresh');
    expect(params.textContent).not.toContain('Stale');
  });

  it('does not allow a disposed pending instance to update a fresh parameter instance', async () => {
    const staleSchema = deferred<unknown>();
    const staleValues = deferred<unknown>();
    paramsMock.getNodeParamsSchema
      .mockImplementationOnce(() => staleSchema.promise)
      .mockResolvedValueOnce({ type: 'object', properties: { current: { type: 'string', title: 'Current' } } });
    paramsMock.getNodeParams
      .mockImplementationOnce(() => staleValues.promise)
      .mockResolvedValueOnce({ current: 'fresh' });
    const oldParams = document.createElement('nodel-params');
    document.body.append(oldParams);
    await waitFor(() => paramsMock.getNodeParamsSchema.mock.calls.length === 1);
    oldParams.remove();

    const freshParams = document.createElement('nodel-params');
    document.body.append(freshParams);
    await waitFor(() => freshParams.querySelector<HTMLInputElement>('input[type="text"]')?.value === 'fresh');
    staleSchema.resolve({ type: 'object', properties: { stale: { type: 'string', title: 'Stale' } } });
    staleValues.resolve({ stale: 'old' });
    await flush();

    expect(oldParams.querySelectorAll('[data-schema-field-input]')).toHaveLength(0);
    expect(freshParams.querySelectorAll('[data-schema-field-input]')).toHaveLength(1);
    expect(freshParams.textContent).not.toContain('Stale');
  });
});
