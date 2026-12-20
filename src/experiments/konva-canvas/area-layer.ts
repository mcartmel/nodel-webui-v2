import Konva from 'konva';
import { AREA_COLOURS, type AreaColour, type LayoutArea } from './layout-area';
import { TopologyLayer } from './topology-layer';

export type AreaHandle = 'label' | 'nw' | 'ne' | 'sw' | 'se';
export interface AreaLayerHit { readonly id: string; readonly handle: AreaHandle }
export interface AreaLayerPoint { readonly x: number; readonly y: number }

interface PalettePaint { readonly fill: string; readonly border: string; readonly label: string }
interface LabelBounds { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
const FALLBACK_COLOURS: Record<AreaColour, readonly [number, number, number]> = {
  slate: [100, 116, 139], blue: [37, 99, 235], teal: [13, 148, 136], green: [22, 163, 74],
  amber: [217, 119, 6], red: [220, 38, 38], violet: [124, 58, 237], rose: [225, 29, 72]
};
const SCREEN_FONT = 12;
const HANDLE_SIZE = 8;
const LABEL_INSET = 7;
const MIN_LABEL_WIDTH = 6;

function rgb(value: string, fallback: readonly [number, number, number]): readonly [number, number, number] {
  const channels = value.match(/[\d.]+/gu)?.map(Number);
  return channels?.length === 3 && channels.every(channel => Number.isFinite(channel) && channel >= 0 && channel <= 255)
    ? [channels[0]!, channels[1]!, channels[2]!] : fallback;
}

function mix(foreground: readonly [number, number, number], background: readonly [number, number, number], amount: number): string {
  return `rgb(${foreground.map((channel, index) => Math.round(channel * amount + background[index]! * (1 - amount))).join(' ')})`;
}

export function createAreaLayer(root: HTMLElement, stage: Konva.Stage): {
  layer: TopologyLayer;
  update(areas: ReadonlyMap<string, LayoutArea>, selectedId?: string, draft?: LayoutArea): void;
  hit(point: AreaLayerPoint): AreaLayerHit | undefined;
  theme(): void;
  dispose(): void;
} {
  const layer = new TopologyLayer('areas', true);
  layer.listening(false);
  let palette: Record<AreaColour, PalettePaint> = {} as Record<AreaColour, PalettePaint>;
  let forcedColours = false;
  let areas: readonly LayoutArea[] = [];
  let selectedId: string | undefined;
  let view: readonly LayoutArea[] = [];
  let labelBounds = new Map<string, LabelBounds>();
  let disposed = false;
  let lastDataKey = '';
  const areaEditor = root.querySelector<HTMLElement>('.canvas-area-editor');
  const stylesRoot = areaEditor ?? root;
  const media = root.ownerDocument.defaultView?.matchMedia?.('(forced-colors: active)');

  const cameraScale = () => {
    const scale = stage.scaleX();
    return Number.isFinite(scale) && scale > 0 ? scale : 1;
  };
  const viewport = () => {
    const scale = cameraScale();
    const x = stage.x(), y = stage.y();
    return { left: -x / scale, top: -y / scale, right: (stage.width() - x) / scale, bottom: (stage.height() - y) / scale };
  };
  const visible = (area: LayoutArea, bounds: ReturnType<typeof viewport>) =>
    area.x <= bounds.right && area.x + area.width >= bounds.left && area.y <= bounds.bottom && area.y + area.height >= bounds.top;
  const labelRect = (area: LayoutArea, scale: number, measure: (text: string) => number): LabelBounds => {
    const inset = LABEL_INSET / scale;
    const height = SCREEN_FONT / scale;
    const available = Math.max(0, area.width - inset * 2);
    const width = Math.min(available, measure(area.label) / scale);
    if (width * scale < MIN_LABEL_WIDTH) return { x: area.x + inset, y: area.y + inset, width: 0, height };
    return { x: area.x + inset, y: area.y + inset, width, height };
  };
  // Camera changes should not allocate a canvas per visible label.
  const widths = new Map<string, number>();
  let ruler: CanvasRenderingContext2D | null | undefined;
  const measureText = (text: string): number => {
    const cached = widths.get(text);
    if (cached !== undefined) return cached;
    if (ruler === undefined) {
      ruler = root.ownerDocument.createElement('canvas').getContext('2d');
      if (ruler) ruler.font = `600 ${SCREEN_FONT}px system-ui, sans-serif`;
    }
    const width = Math.min(ruler?.measureText(text).width ?? text.length * 7, 320);
    widths.set(text, width);
    return width;
  };

  const refreshView = () => {
    const bounds = viewport();
    view = areas.filter(area => visible(area, bounds));
    const scale = cameraScale();
    const labels = new Map<string, LabelBounds>();
    // Selected/draft labels get first claim on crowded space; other labels are
    // stable by ID so overlapping annotations never scribble over one another.
    const ordered = selectedId ? [...view].sort((a, b) => Number(b.id === selectedId) - Number(a.id === selectedId)) : view;
    const accepted: LabelBounds[] = [];
    for (const area of ordered) {
      const rect = labelRect(area, scale, measureText);
      if (rect.width <= 0) continue;
      const overlaps = accepted.some(other => rect.x < other.x + other.width && rect.x + rect.width > other.x &&
        rect.y < other.y + other.height && rect.y + rect.height > other.y);
      if (!overlaps) { labels.set(area.id, rect); accepted.push(rect); }
    }
    labelBounds = labels;
  };

  const paint = (context: Konva.Context) => {
    const native = context._context;
    const scale = cameraScale();
    const halfHandle = HANDLE_SIZE / scale / 2;
    // Paint all area geometry first. A later area's opaque fill must never
    // cover a previously painted label or leave its stale hit target behind.
    for (const area of view) {
      const colours = palette[area.colour];
      if (!colours) continue;
      native.fillStyle = colours.fill;
      native.fillRect(area.x, area.y, area.width, area.height);
      native.strokeStyle = area.id === selectedId ? (forcedColours ? 'Highlight' : colours.border) : colours.border;
      native.lineWidth = (area.id === selectedId ? 2 : 1) / scale;
      native.strokeRect(area.x, area.y, area.width, area.height);
    }
    for (const area of view) {
      const colours = palette[area.colour];
      if (!colours) continue;
      const label = labelBounds.get(area.id);
      if (label && label.width > 0) {
        native.font = `600 ${SCREEN_FONT / scale}px system-ui, sans-serif`;
        native.textBaseline = 'top';
        native.fillStyle = colours.label;
        native.fillText(area.label, label.x, label.y, label.width);
      }
    }
    for (const area of view) {
      const colours = palette[area.colour];
      if (!colours) continue;
      if (area.id === selectedId) {
        native.fillStyle = forcedColours ? 'Canvas' : colours.label;
        native.strokeStyle = forcedColours ? 'Highlight' : colours.border;
        native.lineWidth = 1 / scale;
        for (const [x, y] of [[area.x, area.y], [area.x + area.width, area.y], [area.x, area.y + area.height], [area.x + area.width, area.y + area.height]] as const) {
          native.fillRect(x - halfHandle, y - halfHandle, halfHandle * 2, halfHandle * 2);
          native.strokeRect(x - halfHandle, y - halfHandle, halfHandle * 2, halfHandle * 2);
        }
      }
    }
  };
  const ink = new Konva.Shape({ name: 'topology-area-paint', listening: false, perfectDrawEnabled: false, sceneFunc: paint });
  layer.withoutAutoDraw(() => layer.add(ink));

  const theme = () => {
    if (disposed) return;
    const computed = root.ownerDocument.defaultView?.getComputedStyle(stylesRoot);
    const background = rgb(computed?.getPropertyValue('--topology-canvas').trim() ?? '', [233, 237, 242]);
    const foreground = `rgb(${rgb(computed?.getPropertyValue('--nodel-fg').trim() ?? '', [30, 41, 59]).join(' ')})`;
    forcedColours = media?.matches ?? false;
    palette = Object.fromEntries(AREA_COLOURS.map(colour => {
      const hue = rgb(computed?.getPropertyValue(`--area-${colour}`).trim() ?? '', FALLBACK_COLOURS[colour]);
      return [colour, {
        fill: forcedColours ? 'Canvas' : mix(hue, background, .16),
        border: forcedColours ? 'CanvasText' : mix(hue, background, .8),
        label: forcedColours ? 'CanvasText' : foreground
      }];
    })) as Record<AreaColour, PalettePaint>;
    refreshView();
    layer.batchDrawScene();
  };

  const update = (next: ReadonlyMap<string, LayoutArea>, nextSelectedId?: string, draft?: LayoutArea) => {
    if (disposed) return;
    const merged = new Map(next);
    if (draft) merged.set(draft.id, draft);
    const ordered = [...merged.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const key = JSON.stringify([ordered, nextSelectedId]);
    if (key === lastDataKey) return;
    lastDataKey = key;
    const names = new Set(ordered.map(area => area.label));
    for (const name of widths.keys()) if (!names.has(name)) widths.delete(name);
    areas = ordered;
    selectedId = nextSelectedId;
    refreshView();
    layer.batchDrawScene();
  };

  const hit = (point: AreaLayerPoint): AreaLayerHit | undefined => {
    const scale = cameraScale(), radius = HANDLE_SIZE / scale;
    const selected = selectedId && view.find(area => area.id === selectedId);
    if (selected) {
      const handles: readonly [AreaHandle, number, number][] = [
        ['nw', selected.x, selected.y], ['ne', selected.x + selected.width, selected.y],
        ['sw', selected.x, selected.y + selected.height], ['se', selected.x + selected.width, selected.y + selected.height]
      ];
      for (const [handle, x, y] of handles) if (Math.abs(point.x - x) <= radius && Math.abs(point.y - y) <= radius) return { id: selected.id, handle };
      const label = labelBounds.get(selected.id);
      if (label && point.x >= label.x && point.x <= label.x + label.width && point.y >= label.y && point.y <= label.y + label.height) return { id: selected.id, handle: 'label' };
    }
    for (const area of areas) {
      if (area.id === selectedId) continue;
      const label = labelBounds.get(area.id);
      if (label && point.x >= label.x && point.x <= label.x + label.width && point.y >= label.y && point.y <= label.y + label.height) return { id: area.id, handle: 'label' };
    }
    return;
  };

  const onCameraChange = () => { if (!disposed && areas.length) { refreshView(); layer.batchDrawScene(); } };
  stage.on('xChange.areaLayer yChange.areaLayer scaleXChange.areaLayer scaleYChange.areaLayer widthChange.areaLayer heightChange.areaLayer', onCameraChange);
  media?.addEventListener?.('change', theme);
  theme();
  return {
    layer, update, hit, theme,
    dispose() {
      if (disposed) return;
      disposed = true;
      stage.off('.areaLayer');
      media?.removeEventListener?.('change', theme);
      layer.destroy();
      areas = [];
      view = [];
      labelBounds.clear();
    }
  };
}
