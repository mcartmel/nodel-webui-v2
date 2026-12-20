import { AREA_COLOURS, decodeLayoutArea, type AreaColour, type LayoutArea } from './layout-area';
import { glyph } from './canvas-controls';
import './area-editor.css';

export interface AreaEditorActions {
  save: (area: LayoutArea) => void;
  remove: (area: LayoutArea) => void;
  cancel: () => void;
  edit: (id: string) => void;
  locate: (id: string) => void;
  create: () => void;
}

export interface AreaEditor {
  open: (area: LayoutArea, isNew: boolean) => void;
  list: (areas: ReadonlyMap<string, LayoutArea>) => void;
  close: () => void;
  dispose: () => void;
  readonly visible: boolean;
  readonly element: HTMLElement;
}

/**
 * Read the theme-aware RGB channel triples declared by area-editor.css.
 * Canvas renderers can use the result as `rgb(${readAreaPalette(editor.element)[area.colour]})`.
 */
export function readAreaPalette(element: HTMLElement): Readonly<Record<AreaColour, string>> {
  const styles = element.ownerDocument.defaultView?.getComputedStyle(element);
  const palette = {} as Record<AreaColour, string>;
  for (const colour of AREA_COLOURS) palette[colour] = styles?.getPropertyValue(`--area-${colour}`).trim() ?? '';
  return palette;
}

let editorSequence = 0;

function part<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, className: string, value?: string): HTMLElementTagNameMap[K] {
  const element = doc.createElement(tag);
  element.className = className;
  if (value !== undefined) element.textContent = value;
  return element;
}

/** A root-scoped authoring and area navigation surface; it never owns persistence. */
export function createAreaEditor(root: HTMLElement, actions: AreaEditorActions): AreaEditor {
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  const listeners = new (win?.AbortController ?? AbortController)();
  const listenerOptions = { signal: listeners.signal };
  const element = part(doc, 'section', 'canvas-area-editor canvas-binding-chooser nodel-panel');
  const heading = part(doc, 'h2', 'canvas-area-heading');
  heading.id = `canvas-area-heading-${++editorSequence}`;
  element.setAttribute('role', 'dialog');
  element.setAttribute('aria-labelledby', heading.id);
  const closeButton = part(doc, 'button', 'nodel-button nodel-button-ghost canvas-area-close');
  closeButton.type = 'button';
  closeButton.setAttribute('aria-label', 'Close area editor');
  closeButton.append(glyph('close'));

  const header = part(doc, 'header', 'canvas-binding-header canvas-area-header');
  const tools = part(doc, 'div', 'canvas-binding-tools');
  tools.append(closeButton);
  header.append(heading, tools);

  const body = part(doc, 'div', 'canvas-area-body canvas-binding-body');
  const listView = part(doc, 'div', 'canvas-area-list-view');
  const createButton = part(doc, 'button', 'nodel-button nodel-button-primary canvas-area-create', 'Create area');
  createButton.type = 'button';
  createButton.prepend(glyph('plus'));
  const areaList = part(doc, 'ul', 'canvas-area-list nodel-list');
  areaList.setAttribute('role', 'list');
  const empty = part(doc, 'p', 'canvas-area-empty', 'No areas yet. Create one to mark a part of the map.');
  listView.append(createButton, empty, areaList);

  const form = part(doc, 'form', 'canvas-area-form');
  const labelId = `canvas-area-label-${++editorSequence}`;
  const labelField = part(doc, 'input', 'nodel-field');
  labelField.type = 'text';
  labelField.id = labelId;
  labelField.name = 'label';
  labelField.maxLength = 128;
  labelField.required = true;
  const labelCaption = part(doc, 'label', 'canvas-area-caption', 'Name');
  labelCaption.htmlFor = labelId;
  labelCaption.append(labelField);

  const geometry = part(doc, 'fieldset', 'canvas-area-geometry');
  const geometryLegend = part(doc, 'legend', '', 'Position and size');
  geometry.append(geometryLegend);
  const numeric: Record<'x' | 'y' | 'width' | 'height', HTMLInputElement> = {} as Record<'x' | 'y' | 'width' | 'height', HTMLInputElement>;
  for (const [name, title] of [['x', 'X'], ['y', 'Y'], ['width', 'Width'], ['height', 'Height']] as const) {
    const input = part(doc, 'input', 'nodel-field');
    input.type = 'number';
    input.step = 'any';
    input.name = name;
    input.setAttribute('aria-label', title);
    if (name === 'width') input.min = '80';
    if (name === 'height') input.min = '48';
    const caption = part(doc, 'label', 'canvas-area-number', title);
    caption.append(input);
    numeric[name] = input;
    geometry.append(caption);
  }

  const palette = part(doc, 'fieldset', 'canvas-area-palette');
  palette.setAttribute('aria-label', 'Area colour');
  const paletteLegend = part(doc, 'legend', '', 'Colour');
  palette.append(paletteLegend);
  const swatches = new Map<AreaColour, HTMLButtonElement>();
  for (const colour of AREA_COLOURS) {
    const button = part(doc, 'button', 'canvas-area-swatch');
    button.type = 'button';
    button.dataset.colour = colour;
    button.setAttribute('aria-label', `${colour[0]!.toUpperCase()}${colour.slice(1)}`);
    button.setAttribute('aria-pressed', 'false');
    button.append(part(doc, 'span', 'canvas-area-swatch-mark'), part(doc, 'span', 'canvas-area-swatch-check', '✓'));
    button.addEventListener('click', () => setColour(colour), listenerOptions);
    swatches.set(colour, button);
    palette.append(button);
  }

  const feedback = part(doc, 'p', 'canvas-area-feedback');
  feedback.setAttribute('role', 'status');
  feedback.setAttribute('aria-live', 'polite');
  const formTools = part(doc, 'footer', 'canvas-area-actions');
  const cancelButton = part(doc, 'button', 'nodel-button nodel-button-ghost', 'Cancel');
  cancelButton.type = 'button';
  const removeButton = part(doc, 'button', 'nodel-button nodel-button-danger', 'Delete area');
  removeButton.type = 'button';
  const saveButton = part(doc, 'button', 'nodel-button nodel-button-primary', 'Save area');
  saveButton.type = 'submit';
  formTools.append(removeButton, cancelButton, saveButton);
  form.append(labelCaption, geometry, palette, feedback, formTools);
  body.append(listView, form);
  element.append(header, body);
  element.hidden = true;
  root.append(element);

  let draft: LayoutArea | undefined;
  let isNew = false;
  let disposed = false;

  function setColour(colour: AreaColour): void {
    if (draft) draft = { ...draft, colour };
    for (const [key, swatch] of swatches) {
      const selected = key === colour;
      swatch.setAttribute('aria-pressed', String(selected));
    }
  }

  const readForm = (): LayoutArea | undefined => {
    if (!draft) return;
    const label = labelField.value.trim();
    const candidate = {
      ...draft,
      label,
      x: numeric.x.valueAsNumber,
      y: numeric.y.valueAsNumber,
      width: numeric.width.valueAsNumber,
      height: numeric.height.valueAsNumber
    };
    return decodeLayoutArea(candidate);
  };

  function open(area: LayoutArea, newArea: boolean): void {
    if (disposed) return;
    draft = { ...area };
    isNew = newArea;
    heading.textContent = newArea ? 'Create area' : 'Edit area';
    listView.hidden = true;
    form.hidden = false;
    labelField.value = area.label;
    numeric.x.value = String(area.x);
    numeric.y.value = String(area.y);
    numeric.width.value = String(area.width);
    numeric.height.value = String(area.height);
    setColour(area.colour);
    feedback.textContent = '';
    removeButton.hidden = newArea;
    element.hidden = false;
  }

  function list(areas: ReadonlyMap<string, LayoutArea>): void {
    if (disposed) return;
    draft = undefined;
    heading.textContent = 'Areas';
    form.hidden = true;
    listView.hidden = false;
    areaList.replaceChildren();
    const rows = [...areas.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    empty.hidden = rows.length > 0;
    for (const area of rows) {
      const row = part(doc, 'li', 'canvas-area-row');
      const swatch = part(doc, 'span', 'canvas-area-row-swatch');
      swatch.dataset.colour = area.colour;
      swatch.setAttribute('aria-hidden', 'true');
      const name = part(doc, 'span', 'canvas-area-row-name', area.label);
      const locate = part(doc, 'button', 'nodel-button nodel-button-ghost', 'Locate');
      locate.type = 'button';
      locate.setAttribute('aria-label', `Locate area ${area.label}`);
      locate.append(glyph('locate'));
      locate.addEventListener('click', () => actions.locate(area.id), listenerOptions);
      const edit = part(doc, 'button', 'nodel-button nodel-button-ghost', 'Edit');
      edit.type = 'button';
      edit.setAttribute('aria-label', `Edit area ${area.label}`);
      edit.addEventListener('click', () => actions.edit(area.id), listenerOptions);
      row.append(swatch, name, locate, edit);
      areaList.append(row);
    }
    element.hidden = false;
  }

  function close(): void {
    if (disposed) return;
    element.hidden = true;
    draft = undefined;
  }

  const cancel = () => {
    if (element.hidden) return;
    actions.cancel();
    close();
  };

  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    if (!draft) return;
    const area = readForm();
    if (!area) {
      feedback.textContent = 'Enter a valid name and position and a size of at least 80 × 48.';
      return;
    }
    actions.save(area);
    close();
  };

  const remove = () => {
    if (!draft || isNew) return;
    const accepted = win?.confirm(`Delete area “${draft.label}”? This only removes the area annotation.`) ?? false;
    if (!accepted) return;
    actions.remove(Object.freeze({ ...draft }));
    close();
  };

  const keyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || element.hidden) return;
    event.preventDefault();
    event.stopPropagation();
    cancel();
  };
  createButton.addEventListener('click', actions.create, listenerOptions);
  closeButton.addEventListener('click', cancel, listenerOptions);
  cancelButton.addEventListener('click', cancel, listenerOptions);
  removeButton.addEventListener('click', remove, listenerOptions);
  form.addEventListener('submit', submit, listenerOptions);
  element.addEventListener('keydown', keyDown, listenerOptions);

  return {
    open,
    list,
    close,
    dispose() {
      if (disposed) return;
      disposed = true;
      listeners.abort();
      element.remove();
      draft = undefined;
    },
    get visible() { return !element.hidden; },
    element
  };
}
