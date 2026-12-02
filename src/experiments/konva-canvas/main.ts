import Konva from 'konva';
import './style.css';
import { getStoredTheme, getSystemThemeMediaQuery, isNodelTheme, storeTheme, THEME_STORAGE_KEY, type NodelTheme } from '../../theme/theme';
import {
  CARD_HEADER_HEIGHT, FIXTURE_NODE_COUNTS, OVERFLOW_RAIL_HEIGHT, OVERFLOW_ROLE_HIT_HEIGHT, OVERFLOW_SOCKET_RADIUS, cardHeight, createFixture, curveArrow, edgeCurves, overflowSocketOffset, portRowCenter, portWindowEdgeRoute,
  type Curve, type FixtureEdge, type FixtureNode, type FixtureNodeCount, type Point, type PortSide
} from './fixture';
import type { LocalGraph } from './local-graph';
import type { PreviewCallbacks, PreviewRenderer, RememberedPreviewRenderer } from './preview-coordinator';
import type { TopologyStartupShell } from './startup-shell';
import type { LocalCardPatch, LocalEnrichmentProjection } from './local-enrichment-projection';
import type { RemoteEnrichmentBatch } from './remote-enrichment';
import { fittedCameraScale, graphBounds, sameSocket, traceChanges, traceConnections, type Selection, type SocketId, type TraceTarget } from './camera-selection';
import { exceededPointerSlop, hitsSocket, SocketGesture, socketHitRadius } from './socket-gesture';
import { cardsIntersecting, handleSelectionKey, normalizedRect, screenRectToWorld, SelectionController, type Rect } from './selection-controller';
import { bindSelectionToolbar, createMarquee, createSelectionOutline, findSelectionToolbarElements, renderSelectionToolbar } from './selection-renderer';
import { clampMovementDelta, incidentMovementEdges, movementRange, type BeginSelectionMove, type CompletedCardMovement, type MovedCardPosition, type SelectionMoveSession } from './selection-move';
import { bindMoveUndo, isMoveUndoShortcut } from './move-undo';
import { TopologyLayer } from './topology-layer';
import { LocalFraming } from './local-framing';
import { localNodePath } from '../../utils/urls';
import { isUsableNodeName } from '../../utils/node-name';
import { networkNodeSearchHref } from '../../navigation/node-links';
import { LocalLaneReservations } from './lane-reservations';
import { OVERFLOW_DIRECTIONS, PORT_SIDES, canExpandFootprint, type OverflowDirection, type TakeoffRole } from './card-footprint';
import { portLabelBounds, portLabelLayouts } from './port-label-layout';
import { BindingChooser, bindingChoices, bindingEndpointMatches, type ChooserContext } from './binding-chooser';
import { PORT_WHEEL_BURST_QUIET_MS, portWheelStep, type PortWindowMode } from './port-wheel';
import { EdgeNavigation } from './edge-navigation';
import './binding-chooser.css';
import { localTopologyProgressSummary, LocalWirePairs } from './local-projection';
import { rememberedCardId, REMEMBERED_PIN_RESERVE_HEIGHT, RememberedOccupancy, RememberedProjection } from './remembered-projection';
import type { RememberedViewState } from './remembered-view-state';
import { REMEMBERED_EVIDENCE_SCOPE, type RememberedOwnerEvidence, type RememberedScanEvidence } from './remembered-map-evidence';
import { legacyLogicalKey, type RememberedLayout } from './remembered-map-model';
import type { RememberedCommit } from './remembered-map-store';
import type { LocalCardRectangle } from './local-placement';
import * as rememberedPlacement from './local-placement';
import { arrangePositionChanged } from './arrange-position';
import {
  captureSessionCamera, mergeSessionCardPositions, readSessionLayout, sessionCameraPosition,
  isSafeLayoutPoint, SESSION_LAYOUT_MIN_SCALE, SessionLayoutWriter, writeSessionLayout,
  type SessionCamera, type SessionCardPosition
} from './session-layout';

const host = document.querySelector<HTMLElement>('#diagram');
const failure = host?.querySelector<HTMLElement>('.canvas-failure');
const summary = document.querySelector<HTMLElement>('[data-fixture-summary]');
const query = new URLSearchParams(window.location.search);
declare const __KONVA_PORT_WINDOW_MODE__: PortWindowMode;
const portWindowMode = typeof __KONVA_PORT_WINDOW_MODE__ === 'undefined' ? 'chooser' : __KONVA_PORT_WINDOW_MODE__;
const localMode = document.documentElement.dataset.topologyRealMode === 'true' || query.get('source') === 'local';
const stageHost = document.createElement('div');
stageHost.className = 'canvas-stage';
stageHost.tabIndex = 0;
stageHost.setAttribute('role', 'img');
const diagramLabel = localMode ? 'Topology diagram. Arrow keys select a card; [ and ] inspect its port names; Space traces the inspected port; Enter opens its title; P opens ports and bindings.' : 'Room network diagram.';
stageHost.setAttribute('aria-label', diagramLabel);
if (host) host.append(stageHost);

let colors = readColors();
const requestedNodeCount = Number(query.get('nodes'));
const nodeCount: FixtureNodeCount = FIXTURE_NODE_COUNTS.includes(requestedNodeCount as FixtureNodeCount) ? requestedNodeCount as FixtureNodeCount : 9;
const localFraming = localMode ? new LocalFraming() : undefined;
let previewFrozen = false;
let pageDisposed = false;
let nodes: FixtureNode[] = [];
let edges: FixtureEdge[] = [];
const nodeById = new Map<string, FixtureNode>();
const edgeById = new Map<string, FixtureEdge>();
const wireShapes = new Map<string, Konva.Shape>();
const incidentEdges = new Map<string, Set<string>>();
const portIncidentEdges = new Map<string, Map<string, Set<string>>>();
const portLabels = new Map<string, Map<string, string>>();
const wireGeometry = new Map<string, { curves: Curve[]; arrow: ReturnType<typeof curveArrow> }>();
const laneReservations = new LocalLaneReservations();
interface ActiveCardDrag {
  origin: Point;
  deferredEdgeIds: Set<string>;
}
const activeDrags = new Map<string, ActiveCardDrag>();
interface MoveMember { readonly node: FixtureNode; readonly group: Konva.Group; readonly before: MovedCardPosition }
interface SceneMovement {
  readonly anchorId: string;
  readonly before: Point;
  readonly native: boolean;
  readonly frameWires: Set<string>;
  update(delta: Point): void;
  queue(delta: Point): void;
  finish(delta?: Point): void;
  cancel(): void;
}
let activeCardMovement: SceneMovement | undefined;
let movementResize: Point | undefined;
let movementGeneration = Symbol();
const movementObservers = new Set<(movement: CompletedCardMovement) => void>();
const movementInvalidations = new Set<() => void>();
interface ReplayableMovement {
  readonly record: CompletedCardMovement;
  readonly members: readonly MoveMember[];
  readonly generationActive: () => boolean;
  before: readonly MovedCardPosition[];
  pendingPins: ReadonlyMap<string, string>;
}
let replayableMovement: ReplayableMovement | undefined;
let refreshMoveUndo: (() => void) | undefined;
let sceneGenerationActive = () => true;

function invalidateCardMovement(): void {
  movementGeneration = Symbol();
  if (!replayableMovement) return;
  replayableMovement = undefined;
  for (const listener of movementInvalidations) listener();
  refreshMoveUndo?.();
}
const pinnedCardIds = new Set<string>();
const getSessionStorage = () => window.sessionStorage;
let pendingLayoutCards: Map<string, SessionCardPosition> | undefined;
let initialSessionCamera: SessionCamera | undefined;
let lastValidSessionCamera: SessionCamera | undefined;
let restoreLateCard: ((node: FixtureNode) => void) | undefined;
let pendingSavedAnchors: (() => Iterable<LocalCardRectangle>) | undefined;
let pendingAnchorOverlaps: ((card: FixtureNode, height: number) => boolean) | undefined;
let panOrigin: { position: Point; scale: number } | undefined;
let sessionLayoutWriter = localMode ? new SessionLayoutWriter(persistSessionLayout) : undefined;
// Keep the union across debounced gestures and failed writes, until a complete snapshot is published.
const pendingSessionMoveIds = new Set<string>();
let rememberedState: RememberedViewState | undefined;
let rememberedScan: Pick<RememberedScanEvidence, 'eligibility' | 'permit'> | undefined;
let requestForget: ((node: FixtureNode) => void) | undefined;
let rememberedOccupancy: RememberedOccupancy | undefined;
let guardedMapEdit: (() => boolean) | undefined;
sessionLayoutWriter?.setDiscovering(true);
let writeWhenDrawable = false;
let authoredWorldBounds: ReturnType<typeof graphBounds>;
let initialPreviewBounds: ReturnType<typeof graphBounds>;

let stage: Konva.Stage | undefined;
let edgeNavigation: EdgeNavigation | undefined;
let wireLayer: TopologyLayer | undefined;
let tracePaint: Konva.Shape | undefined;
let cardLayer: TopologyLayer | undefined;
let selectedNode: string | undefined;
let trace = traceConnections(undefined, edgeById, portIncidentEdges);
let traceDescription = '';
let viewportWidth = 0;
let viewportHeight = 0;
let viewportDrawable = false;
const cardGroups = new Map<string, Konva.Group>();
interface PortRow { label: Konva.Text; socket: Konva.Circle; port: FixtureNode['ports'][number] }
const socketRows = new Map<string, Map<string, PortRow>>();
const socketRow = (nodeId: string, portId: string) => socketRows.get(nodeId)?.get(portId);
const socketGesture = new SocketGesture<PortRow>();
const moveSelection = new SelectionController();
const selectionOutlines = new Map<string, Konva.Rect>();
let marqueeShape: Konva.Rect | undefined;
let marqueePreview: ReadonlySet<string> | undefined;
let canvasInput: ReturnType<typeof installCanvasInput> | undefined;
let focusingPointer = false;
let spacePress: { trace: { port: SocketId; slot: PortRow } | undefined; used: boolean } | undefined;

function focusCanvasFromPointer(): void {
  focusingPointer = true;
  try { stageHost.focus({ preventScroll: true }); } finally { focusingPointer = false; }
}

function cancelCanvasInput(): boolean {
  spacePress = undefined;
  const canceled = canvasInput?.cancel() ?? false;
  if (!activeCardMovement) return canceled;
  activeCardMovement.cancel();
  return true;
}

function canvasGestureBusy(): boolean {
  return !!(canvasInput?.blocksCamera() || activeDrags.size || panOrigin || Konva.isDragging());
}

function canUseCanvasInput(): boolean {
  return sceneGenerationActive() && !previewFrozen && !pageDisposed && !guardedMapEdit?.() && !document.querySelector('dialog[open]');
}

const fromCompatibilityTouch = (event: Event) =>
  (typeof event.type === 'string' && (event.type.startsWith('mouse') || event.type === 'click')) &&
  (event as Event & { sourceCapabilities?: { firesTouchEvents?: boolean } }).sourceCapabilities?.firesTouchEvents === true;

const footprintRowPools = new Map<string, Record<PortSide, PortRow[]>>();
interface CardShapes { rect: Konva.Rect; header: Konva.Rect; divider: Konva.Line; dot?: Konva.Circle; title: Konva.Text; status: Konva.Text; host?: Konva.Group; bin?: Konva.Group }
const cardShapes = new Map<string, CardShapes>();

function edgeCamera() {
  if (!stage) return;
  return { width: viewportWidth, height: viewportHeight, x: stage.x(), y: stage.y(), scale: stage.scaleX() };
}

function syncEdgeCamera(moving = false): void {
  const camera = edgeCamera();
  if (!camera) return;
  if (moving) edgeNavigation?.updateDuringCameraGesture(camera);
  else edgeNavigation?.updateViewport(camera);
}

function syncEdgeCardGeometry(node?: FixtureNode): void {
  const origin = node && activeDrags.get(node.id)?.origin;
  if (node) rememberedOccupancy?.update(origin ? { ...node, ...origin } : node);
  if (node && rememberedState) edgeNavigation?.updateCard({ id: node.id, x: origin?.x ?? node.x, y: origin?.y ?? node.y, width: node.width, height: cardHeight(node) });
  else edgeNavigation?.markGeometryDirty();
}
interface OverflowRail {
  group: Konva.Group;
  label: Konva.Text;
  chevron: Konva.Line;
  pageHit: Konva.Rect;
  sockets: Record<TakeoffRole, Konva.Circle>;
  socketHits: Record<TakeoffRole, Konva.Rect>;
}
type CardRails = Partial<Record<PortSide, Record<OverflowDirection, OverflowRail>>>;
const overflowRails = new Map<string, CardRails>();
let bindingChooser: BindingChooser | undefined;
let portsControl: HTMLButtonElement | undefined;
let pageControls: HTMLElement | undefined;
const pageButtons: Array<{ side: PortSide; direction: OverflowDirection; button: HTMLButtonElement }> = [];
let restoreCardFocus: string | undefined;
let sceneWirePairs: LocalWirePairs | undefined;
let keyboardCardIndex = -1;
let hoveredCardId: string | undefined;
let keyboardCardId: string | undefined;
let activePortId: string | undefined;
let keyboardPortSide: PortSide | undefined;
let hoveredRail: { nodeId: string; side: PortSide; direction: OverflowDirection } | undefined;

function persistSessionLayout(): void {
  if (!stage || !nodes.length) return;
  const rect = stageHost.getBoundingClientRect();
  if (!viewportDrawable || !positiveViewport(rect)) {
    writeWhenDrawable = true;
    return;
  }
  const camera = captureSessionCamera(panOrigin?.position ?? stage.position(), panOrigin?.scale ?? stage.scaleX(),
    { width: viewportWidth, height: viewportHeight });
  lastValidSessionCamera = camera ?? lastValidSessionCamera;
  const cards = mergeSessionCardPositions(nodeById, pinnedCardIds, pendingLayoutCards,
    (id, point) => activeDrags.get(id)?.origin ?? point);
  const saved = writeSessionLayout(getSessionStorage, cards, lastValidSessionCamera, pendingSessionMoveIds);
  if (saved) pendingSessionMoveIds.clear();
  const warning = document.querySelector<HTMLElement>('[data-session-save-warning]');
  if (warning) {
    warning.hidden = saved;
    warning.textContent = saved ? '' : 'Layout changes could not be saved in this tab. Export the current layout before reloading.';
  }
}

function markPlacementDirty(): void {
  if (!sessionLayoutWriter) return;
  if (viewportDrawable) sessionLayoutWriter.schedule();
  else writeWhenDrawable = true;
}

function saveCardPosition(node: FixtureNode, operator = false): void {
  if (!node.logicalKey) return;
  const { x, y } = activeDrags.get(node.id)?.origin ?? node;
  rememberedState?.placed(node.logicalKey, { x, y, pinned: pinnedCardIds.has(node.id) }, operator);
}

function saveCamera(operator = true): void {
  sessionLayoutWriter?.schedule();
  if (!rememberedState || !stage || !viewportDrawable) return;
  const camera = captureSessionCamera(panOrigin?.position ?? stage.position(), panOrigin?.scale ?? stage.scaleX(),
    { width: viewportWidth, height: viewportHeight });
  if (camera) {
    rememberedState.setCamera(camera, operator);
    if (operator) rememberedState.operatorSettled();
  }
}

function setPersistenceGesture(active: boolean): void {
  sessionLayoutWriter?.setGestureActive(active);
  rememberedState?.setGesture(active);
}

function readColors() {
  const style = getComputedStyle(document.documentElement);
  const resolve = (token: string, fallback: string) => style.getPropertyValue(token).trim() || fallback;
  return {
    surface: `rgb(${resolve('--nodel-surface', '255 255 255')})`,
    background: `rgb(${resolve('--nodel-bg', '250 250 250')})`,
    foreground: `rgb(${resolve('--nodel-fg', '32 42 53')})`,
    muted: `rgb(${resolve('--nodel-muted', '102 116 130')})`,
    border: `rgb(${resolve('--nodel-border', '215 222 229')})`,
    accent: `rgb(${resolve('--nodel-accent', '40 115 200')})`,
    grid: `rgb(${resolve('--nodel-border', '215 222 229')})`,
    wire: `rgb(${resolve('--nodel-muted', '116 132 148')})`,
    action: `rgb(${resolve('--nodel-topology-action', '37 99 235')})`,
    event: `rgb(${resolve('--nodel-topology-event', '13 148 136')})`,
    selection: resolve('--nodel-topology-selection', '#B45309'),
    membership: `rgb(${resolve('--nodel-topology-membership', '109 40 217')})`,
    marquee: `rgb(${resolve('--nodel-topology-membership', '109 40 217')} / .13)`
  };
}

function syncSelectionInk(): void {
  const layer = cardLayer;
  if (!layer) return;
  const visible = marqueePreview ?? moveSelection.snapshot.selected;
  const remove = [...selectionOutlines.keys()].filter(id => !visible.has(id) || !cardGroups.has(id));
  const add = [...visible].filter(id => !selectionOutlines.has(id) && cardGroups.has(id));
  if (!remove.length && !add.length) return;
  layer.editSceneOnly(() => {
    for (const id of remove) { selectionOutlines.get(id)?.destroy(); selectionOutlines.delete(id); }
    for (const id of add) {
      const body = cardShapes.get(id)!.rect;
      const outline = createSelectionOutline({ left: 3, top: 3, right: body.width() - 3, bottom: body.height() - 3 },
        { stroke: colors.membership, fill: colors.marquee, strokeWidth: 2.5 });
      outline.cornerRadius(8);
      cardGroups.get(id)!.add(outline);
      selectionOutlines.set(id, outline);
    }
  });
}

function setMarqueeInk(rect?: Rect): void {
  const shape = marqueeShape, layer = cardLayer;
  if (!shape || !layer || (!rect && !shape.visible())) return;
  layer.editSceneOnly(() => {
    if (rect) shape.setAttrs({ x: rect.left, y: rect.top, width: rect.right - rect.left, height: rect.bottom - rect.top });
    shape.visible(!!rect);
  });
}

function wireColor(edge: FixtureEdge): string {
  if (edge.bindingKind === 'action') return colors.action;
  if (edge.bindingKind === 'event') return colors.event;
  return colors.wire;
}

function socketColor(port: FixtureNode['ports'][number]): { fill: string; stroke: string } {
  const localEndpoint = port.localKind === 'local-action' || port.localKind === 'local-event';
  if (port.localKind) {
    const hue = port.localKind.endsWith('action') ? colors.action : colors.event;
    return { fill: localEndpoint ? hue : colors.surface, stroke: hue };
  }
  // Untyped synthetic ports retain their original neutral socket treatment.
  return { fill: colors.surface, stroke: colors.wire };
}

function applyTheme(theme: NodelTheme): void {
  if (document.documentElement.dataset.theme === theme) return;
  document.documentElement.dataset.theme = theme;
  colors = readColors();
  updateCanvasColors();
}

function updateCanvasColors(): void {
  for (const outline of selectionOutlines.values()) outline.stroke(colors.membership);
  marqueeShape?.stroke(colors.membership).fill(colors.marquee);
  for (const node of nodes) {
    const shapes = cardShapes.get(node.id);
    if (!shapes) continue;
    shapes.rect.fill(isMutedLocalCard(node) ? colors.background : colors.surface);
    shapes.rect.stroke(selectedNode === node.id ? colors.accent : colors.border);
    shapes.rect.strokeWidth(selectedNode === node.id ? 2.2 : 1);
    shapes.header.fill(isMutedLocalCard(node) ? colors.background : colors.surface);
    shapes.title.fill(colors.foreground);
    shapes.status.fill(colors.muted);
    shapes.divider.stroke(colors.border);
    if (shapes.host) repaintHostGlyph(shapes.host);
    positionRows(node, (port) => {
      const socket = socketRow(node.id, port.id)?.socket;
      const appearance = socketColor(port);
      socket?.fill(appearance.fill);
      socket?.stroke(appearance.stroke);
    });
    const labels = cardGroups.get(node.id)?.find('Text') ?? [];
    labels.forEach((label, index) => {
      if (label instanceof Konva.Text) label.fill(index === 0 ? colors.foreground : colors.muted);
    });
    repaintOverflowRails(node);
  }
  wireLayer?.getChildren().forEach((shape) => {
    if (shape instanceof Konva.Shape) {
      const edge = edgeById.get(shape.id());
      if (edge) shape.stroke(wireColor(edge));
    }
  });
  wireLayer?.batchDraw();
  cardLayer?.batchDraw();
}

function initializeTheme(): void {
  const media = getSystemThemeMediaQuery();
  window.matchMedia?.('(forced-colors: active)')?.addEventListener('change', () => {
    colors = readColors();
    updateCanvasColors();
  });
  const selector = document.querySelector<HTMLSelectElement>('[data-theme-select]');
  // data-theme is the resolved color (including before first paint), not the user's choice.
  let preference: NodelTheme | 'system';
  const setPreference = (next: NodelTheme | 'system') => {
    preference = next;
    if (selector) selector.value = next;
    applyTheme(next === 'system' ? (media?.matches ? 'dark' : 'light') : next);
  };
  setPreference(getStoredTheme() ?? 'system');
  media?.addEventListener('change', () => {
    if (preference === 'system') setPreference('system');
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted && preference === 'system') setPreference('system');
  });
  window.addEventListener('storage', (event) => {
    if (event.key === THEME_STORAGE_KEY || event.key === null) setPreference(getStoredTheme() ?? 'system');
  });
  selector?.addEventListener('change', () => {
    if (selector.value === 'system') {
      try { window.localStorage.removeItem(THEME_STORAGE_KEY); } catch { /* Preference storage is optional. */ }
      setPreference('system');
    } else if (isNodelTheme(selector.value)) {
      storeTheme(selector.value);
      setPreference(selector.value);
    }
  });
}

function drawCurve(context: Konva.Context, curve: Curve): void {
  context.beginPath();
  context.moveTo(curve.start.x, curve.start.y);
  context.bezierCurveTo(curve.control1.x, curve.control1.y, curve.control2.x, curve.control2.y, curve.end.x, curve.end.y);
}

function drawArrow(context: Konva.Context, { tip, left, right }: NonNullable<ReturnType<typeof curveArrow>>): void {
  context.beginPath();
  context.moveTo(tip.x, tip.y);
  context.lineTo(left.x, left.y);
  context.lineTo(right.x, right.y);
  context.closePath();
}

function updateWireGeometry(edge: FixtureEdge, curves = edgeCurves(edge, nodeById)): boolean {
  const socket = curves.at(-1)!.end;
  let arrow: ReturnType<typeof curveArrow>;
  for (let i = curves.length - 1; i >= 0 && !arrow; i -= 1) arrow = curveArrow(curves[i]!, socket);
  const previous = wireGeometry.get(edge.id);
  if (previous && sameWireGeometry(previous.curves, curves) && sameArrow(previous.arrow, arrow)) return false;
  wireGeometry.set(edge.id, { curves, arrow });
  localFraming?.updateRoute(edge.id, curves, arrow);
  return true;
}

function sameWireGeometry(a: Curve[], b: Curve[]): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    const first = a[index]!;
    const second = b[index]!;
    if (first.start.x !== second.start.x || first.start.y !== second.start.y ||
      first.control1.x !== second.control1.x || first.control1.y !== second.control1.y ||
      first.control2.x !== second.control2.x || first.control2.y !== second.control2.y ||
      first.end.x !== second.end.x || first.end.y !== second.end.y) return false;
  }
  return true;
}

function sameArrow(a: ReturnType<typeof curveArrow>, b: ReturnType<typeof curveArrow>): boolean {
  if (!a || !b) return a === b;
  return a.t === b.t && a.tip.x === b.tip.x && a.tip.y === b.tip.y &&
    a.left.x === b.left.x && a.left.y === b.left.y && a.right.x === b.right.x && a.right.y === b.right.y;
}

const inkWidth = (width: number, min: number, max: number, scale: number) =>
  Math.min(max, Math.max(min, width * scale)) / scale;

function paintCurves(context: Konva.Context, curves: readonly Curve[], color: string, width: number): void {
  context.strokeStyle = color;
  context.lineWidth = width;
  for (const curve of curves) {
    drawCurve(context, curve);
    context.stroke();
  }
}

function paintWire(context: Konva.Context, edge: FixtureEdge, selected = false): void {
  const geometry = wireGeometry.get(edge.id);
  if (!geometry) return;
  const core = wireColor(edge);
  let coreWidth = 1.6;
  if (edge.historical) {
    context.save();
    const scale = stage?.scaleX() ?? 1;
    context.setLineDash([inkWidth(6, 4, 18, scale), inkWidth(4, 3, 12, scale)]);
    context.globalAlpha *= selected ? 0.9 : 0.56;
    context.lineCap = 'butt';
    if (selected) paintCurves(context, geometry.curves, colors.selection, inkWidth(6, 3, 8, scale));
    paintCurves(context, geometry.curves, core, selected ? inkWidth(2, 1.1, 3, scale) : coreWidth);
    if (geometry.arrow) {
      context.setLineDash([]);
      drawArrow(context, geometry.arrow);
      context.fillStyle = core;
      context.fill();
    }
    context.restore();
    return;
  }
  context.lineCap = 'round';
  if (selected) {
    const scale = stage?.scaleX() ?? 1;
    coreWidth = inkWidth(2, 1.1, 3, scale);
    const outerWidth = inkWidth(6, 3, 8, scale);
    paintCurves(context, geometry.curves, colors.selection, outerWidth);
    if (geometry.arrow) {
      drawArrow(context, geometry.arrow);
      context.lineJoin = 'round';
      context.strokeStyle = colors.selection;
      context.lineWidth = outerWidth - coreWidth;
      context.stroke();
    }
  }
  paintCurves(context, geometry.curves, core, coreWidth);
  if (geometry.arrow) {
    drawArrow(context, geometry.arrow);
    context.fillStyle = core;
    context.fill();
  }
}

function makeWire(edge: FixtureEdge): Konva.Shape {
  const shape = new Konva.Shape({
    id: edge.id,
    name: 'topology-wire',
    listening: true,
    stroke: wireColor(edge),
    strokeWidth: 1.6,
    hitStrokeWidth: 14,
    sceneFunc(context) {
      if (!trace.edgeIds.has(edge.id)) paintWire(context, edge);
    },
    hitFunc(context, self) {
      const geometry = wireGeometry.get(edge.id);
      if (!geometry) return;
      for (const curve of geometry.curves) {
        drawCurve(context, curve);
        context.strokeShape(self);
      }
      if (geometry.arrow) {
        drawArrow(context, geometry.arrow);
        context.fillShape(self);
      }
    }
  });
  if (edge.bindingKind) shape.setAttr('bindingKind', edge.bindingKind);
  if (edge.bindingAlias) shape.setAttr('bindingAlias', edge.bindingAlias);
  if (edge.ownerId) shape.setAttr('ownerId', edge.ownerId);
  if (edge.historical) shape.setAttr('historical', true);
  if (rememberedState) wireShapes.set(edge.id, shape);
  shape.on('click tap', (event: Konva.KonvaEventObject<MouseEvent | TouchEvent>) => {
    event.cancelBubble = true;
    if (canvasInput?.allowsClick(event.evt) && ((event.evt as MouseEvent).button ?? 0) === 0) setSelection({ trace: { edgeId: edge.id } });
  });
  return shape;
}

/** Use the existing scene shape for the socket and its ring; never affect hit ink. */
function paintSocket(context: Konva.Context, shape: Konva.Shape): void {
  const socket = shape as Konva.Circle;
  if (socket.getAttr('connectionSelected')) {
    const width = inkWidth(1.8, 0.8, 2.5, stage?.scaleX() ?? 1);
    context.beginPath();
    context.arc(0, 0, socket.radius() + (socket.strokeWidth() + width) / 2, 0, 2 * Math.PI);
    context.strokeStyle = colors.selection;
    context.lineWidth = width;
    context.stroke();
  }
  context.beginPath();
  context.arc(0, 0, socket.radius(), 0, 2 * Math.PI);
  context.closePath();
  context.fillStrokeShape(socket);
}

function setSocketSelection(socket: Konva.Circle, selected: boolean): boolean {
  const attrs = socket.getAttrs();
  if (attrs.connectionSelected === selected) return false;
  // Custom scene-only metadata, not a Konva geometry change. Using setAttr
  // here would request a full automatic scene + hit redraw for each layer.
  attrs.connectionSelected = selected;
  return true;
}

const statusText = (node: FixtureNode) => node.displayQualifier ?? node.displayStatus ?? (node.status === 'online' ? 'Online' : 'Standby');
const statusDot = (node: FixtureNode) => node.statusKind === 'local' || (!node.statusKind && node.status === 'online') ? '#39a779' : '#d79a3b';
function isMutedLocalCard(node: FixtureNode): boolean {
  if (node.origin === 'local') return ['Not inspected', 'Unreachable', 'Identity unresolved', 'Invalid response'].includes(node.displayQualifier ?? '');
  if (node.origin !== 'referenced') return false;
  return node.displayQualifier !== '' && node.displayQualifier !== 'Bindings partially loaded';
}

function makePortRow(group: Konva.Group, node: FixtureNode, port: FixtureNode['ports'][number], y: number): PortRow {
  const { side } = port;
  const bounds = portLabelBounds(node.width, side, false);
  const label = new Konva.Text({
    x: bounds.x, y: y - 7, width: bounds.width,
    align: side === 'left' ? 'left' : 'right', text: port.label,
    fontFamily: 'system-ui, sans-serif', fontSize: 11, fill: colors.muted, listening: false, ellipsis: true, wrap: 'none'
  });
  const socket = new Konva.Circle({ x: side === 'left' ? 0 : node.width, y, radius: 4, strokeWidth: 1.5, listening: false, sceneFunc: paintSocket });
  const row = { label, socket, port };
  bindPortRow(node, row, port);
  group.add(label, socket);
  return row;
}

function bindPortRow(node: FixtureNode, row: PortRow, port: FixtureNode['ports'][number]): void {
  if (row.port.id !== port.id) socketGesture.cancelSlot(row);
  row.port = port;
  row.label.text(port.label);
  row.socket.name(`socket-${node.id}-${port.id}`);
  row.socket.setAttrs({ localKind: port.localKind, portId: port.id, accessibleDescription: port.label });
  const appearance = socketColor(port);
  row.socket.fill(appearance.fill).stroke(appearance.stroke);
  setSocketSelection(row.socket, trace.ports.get(node.id)?.has(port.id) ?? false);
  let rows = socketRows.get(node.id);
  if (!rows) socketRows.set(node.id, rows = new Map<string, PortRow>());
  rows.set(port.id, row);
}

function positionRows(node: FixtureNode, visit: (port: FixtureNode['ports'][number], y: number) => void): void {
  const footprint = node.footprint;
  if (footprint) {
    for (const side of PORT_SIDES) {
      let row = 0;
      for (const port of footprint.visible(side)) visit(port, portRowCenter(row++));
    }
    return;
  }
  const sides = { left: 0, right: 0 };
  for (const port of node.ports) visit(port, portRowCenter(sides[port.side]++));
}

function canvasPoint(event: PointerEvent, inside = false): Point | undefined {
  if (!stage || !viewportDrawable) return;
  const rect = stage.getContent().getBoundingClientRect();
  if (!positiveViewport(rect) || (inside && (event.clientX < rect.left || event.clientX >= rect.right ||
    event.clientY < rect.top || event.clientY >= rect.bottom))) return;
  return { x: (event.clientX - rect.left) * stage.width() / rect.width, y: (event.clientY - rect.top) * stage.height() / rect.height };
}

function socketAtPoint(point: Point, shape: Konva.Shape | null): (SocketId & { slot: PortRow }) | undefined {
  const group = shape?.findAncestor('.topology-card');
  const node = group && nodeById.get(group.id());
  if (!group || !node || shape !== cardShapes.get(node.id)?.rect) return;
  const local = group.getAbsoluteTransform().copy().invert().point(point);
  const slot = socketAtLocalPoint(node.id, local);
  return slot && { nodeId: node.id, portId: slot.port.id, slot };
}

function socketAtLocalPoint(nodeId: string, local: Point): PortRow | undefined {
  const radius = socketHitRadius(stage?.scaleX() ?? 1);
  for (const row of socketRows.get(nodeId)?.values() ?? []) {
    if (hitsSocket(local, row.socket.position(), radius)) return row;
  }
  return undefined;
}

type CanvasPressKind = 'native' | 'socket' | 'control' | 'card' | 'marquee' | 'pan' | 'blocked';
interface CanvasPress {
  readonly kind: CanvasPressKind;
  readonly origin: PointerEvent;
  readonly start: Point;
  readonly additive: boolean;
  readonly target?: Konva.Shape | null;
  readonly cardId?: string;
  readonly selectedAtStart?: ReadonlySet<string>;
  compatibilityOrigin?: MouseEvent | TouchEvent;
  nativeDrag?: Konva.Group | Konva.Stage;
  nativePosition?: Point;
  inverse?: Konva.Transform;
  clientScale?: Point;
  nativeDelta?: Point;
  moved: boolean;
  move?: SelectionMoveSession | undefined;
  pending?: Point | undefined;
}

function isCanvasControl(shape: Konva.Shape | null): boolean {
  return !!shape && (shape.hasName('topology-wire') || !!shape.findAncestor('.remove-saved-card') ||
    !!shape.findAncestor((node: Konva.Node) => node.name().startsWith('overflow-rail-')));
}

function installCanvasInput(beginMove: BeginSelectionMove) {
  let press: CanvasPress | undefined;
  let frame: number | undefined;
  let suppressNative = false;
  let controlEvent: PointerEvent | undefined;

  const down = (event: PointerEvent) => {
    if (!event.isPrimary || press) { event.preventDefault(); event.stopPropagation(); return; }
    const select = moveSelection.tool === 'select';
    const point = canvasPoint(event, true);
    if (!stage || !point) return;
    const allowed = canUseCanvasInput();
    if (!allowed || (select && event.button !== 0)) {
      suppressNative = true;
      event.preventDefault(); event.stopPropagation();
      return;
    }
    const target = stage.getIntersection(point);
    const socket = event.button === 0 ? socketAtPoint(point, target) : undefined;
    const group = target?.findAncestor('.topology-card') as Konva.Group | undefined;
    const kind = socket ? 'socket' : event.button === 0 && isCanvasControl(target) ? 'control' : !select ? 'native'
      : group ? 'card' : !target ? spacePress ? 'pan' : 'marquee' : 'blocked';
    suppressNative = kind !== 'native';
    socketGesture.begin(event, socket);
    press = { kind, origin: event, start: point, additive: event.shiftKey, target,
      ...(group ? { cardId: group.id() } : {}),
      ...(kind === 'card' || kind === 'marquee' ? { selectedAtStart: moveSelection.snapshot.selected } : {}), moved: false };
    if (kind === 'native' || (kind === 'socket' && !select)) {
      const nativeDrag = group ?? stage;
      press.nativeDrag = nativeDrag;
      press.nativePosition = nativeDrag.position();
      if (group) press.inverse = stage.getAbsoluteTransform().copy().invert();
    }
    if (group) {
      const rect = stage.getContent().getBoundingClientRect();
      press.clientScale = { x: stage.width() / rect.width, y: stage.height() / rect.height };
    }
    if (event.button === 0) focusCanvasFromPointer();
    if (spacePress) spacePress.used = true;
    // The Pan socket handoff needs the real, original mousedown/touchstart.
    if (kind === 'native' || (kind === 'socket' && !select)) return;
    event.preventDefault();
    event.stopPropagation();
    // Touch can already be implicitly captured by a descendant canvas. Capture
    // on the scene host for all custom owners, but also listen on window for loss.
    if (event.isTrusted) stageHost.setPointerCapture(event.pointerId);
    if (kind === 'card' || kind === 'marquee') press.inverse = stage.getAbsoluteTransform().copy().invert();
    if (kind === 'marquee' || kind === 'pan') {
      finishPortWheel();
      moveSelection.beginGesture(kind, event.pointerId, point, event.shiftKey);
    }
    if (kind === 'card') moveSelection.beginGesture('move', event.pointerId, point, event.shiftKey);
  };
  const compatibilityDown = (event: MouseEvent | TouchEvent) => {
    const touch = 'touches' in event;
    if (press && !press.compatibilityOrigin && (press.origin.pointerType === 'touch') === touch &&
      (touch ? event.touches.length === 1 : event.button === press.origin.button)) {
      press.compatibilityOrigin = event;
      if (press.kind === 'native') return;
    } else if (!press && !suppressNative && !touch && !fromCompatibilityTouch(event)) return;
    // Block native ready drags, secondary presses and compatibility mouse
    // events from a touch already handled as a tap. Ready drags rebuild hit ink.
    event.stopPropagation();
    if (touch && event.cancelable) event.preventDefault();
  };

  const marquee = (owner: CanvasPress, point: Point) => {
    const rect = screenRectToWorld(normalizedRect(owner.start, point), p => owner.inverse!.point(p));
    const bodies = function* () {
      for (const [id, group] of cardGroups) {
        if (!group.isVisible()) continue;
        const body = cardShapes.get(id)!.rect;
        yield { id, body: { left: group.x(), top: group.y(), right: group.x() + body.width(), bottom: group.y() + body.height() } };
      }
    };
    return { rect, hits: cardsIntersecting(rect, bodies()) };
  };
  const renderMove = (owner: CanvasPress, point: Point) => {
    if (owner.kind === 'marquee') {
      const { rect, hits } = marquee(owner, point);
      const preview = new Set(hits);
      if (owner.additive) for (const id of owner.selectedAtStart ?? []) if (cardGroups.has(id)) preview.add(id);
      marqueePreview = preview;
      setMarqueeInk(rect);
    } else if (owner.kind === 'pan' && stage && panOrigin) {
      const origin = panOrigin.position;
      stage.position({ x: origin.x + point.x - owner.start.x, y: origin.y + point.y - owner.start.y });
      syncEdgeCamera(true);
    } else if (owner.move) owner.move.update(owner.inverse!.point(point));
    moveSelection.updateGesture(owner.origin.pointerId, point);
  };
  const crossThreshold = (owner: CanvasPress, event: PointerEvent) => {
    if (owner.moved || !exceededPointerSlop(owner.origin, event)) return;
    owner.moved = true;
    if (owner.kind === 'pan' && stage) {
      finishPortWheel();
      panOrigin = { position: stage.position(), scale: stage.scaleX() };
      edgeNavigation?.setCameraMoving(true);
      setPersistenceGesture(true);
    } else if (owner.kind === 'card' && owner.cardId && !owner.additive) {
      const selected = owner.selectedAtStart;
      const memberIds = selected?.has(owner.cardId) ? [...selected].filter(id => cardGroups.get(id)?.isVisible()) : [owner.cardId];
      owner.move = beginMove({ anchorId: owner.cardId, memberIds, pointerId: event.pointerId, startWorld: owner.inverse!.point(owner.start) });
    }
  };
  // A late discovery/IDB status can resize or move the drawable element. Use
  // the press-time coordinate basis so that alone cannot translate members.
  const cardPointer = (owner: CanvasPress, event: PointerEvent): Point => ({
    x: owner.start.x + (event.clientX - owner.origin.clientX) * owner.clientScale!.x,
    y: owner.start.y + (event.clientY - owner.origin.clientY) * owner.clientScale!.y,
  });
  const nativeDelta = (owner: CanvasPress, event: PointerEvent): Point => {
    const start = owner.inverse!.point(owner.start), end = owner.inverse!.point(cardPointer(owner, event));
    return { x: end.x - start.x, y: end.y - start.y };
  };
  const move = (event: PointerEvent) => {
    const owner = press;
    if (!owner || owner.origin.pointerId !== event.pointerId) return;
    if (owner.nativeDrag && owner.inverse && owner.clientScale) owner.nativeDelta = nativeDelta(owner, event);
    if (owner.kind === 'socket') {
      const hit = socketGesture.move(event);
      const origin = owner.compatibilityOrigin;
      if (!hit || !origin || !owner.nativeDrag || !stage || Konva.isDragging()) return;
      // Preserve Pan's existing socket-to-single-card handoff. Select never
      // gives controls a native drag candidate.
      const pointerId = 'changedTouches' in origin ? origin.changedTouches[0]?.identifier : undefined;
      stage.setPointersPositions(origin);
      owner.nativeDrag.startDrag({ evt: origin, pointerId });
      return;
    }
    if (owner.kind === 'native') return;
    crossThreshold(owner, event);
    if (!owner.moved || (!owner.move && owner.kind !== 'pan' && owner.kind !== 'marquee')) return;
    owner.pending = owner.kind === 'card' ? cardPointer(owner, event) : canvasPoint(event);
    frame ??= requestAnimationFrame(() => {
      frame = undefined;
      if (press === owner && owner.pending) renderMove(owner, owner.pending);
    });
  };

  const release = (owner: CanvasPress) => {
    press = undefined;
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    if (stageHost.hasPointerCapture?.(owner.origin.pointerId)) stageHost.releasePointerCapture(owner.origin.pointerId);
  };
  const settlePan = (cancel: boolean) => {
    const origin = panOrigin;
    if (!origin || !stage) return;
    panOrigin = undefined;
    if (cancel) stage.position(origin.position);
    edgeNavigation?.setCameraMoving(false);
    syncEdgeCamera();
    setPersistenceGesture(activeDrags.size > 0);
    if (!cancel && (origin.position.x !== stage.x() || origin.position.y !== stage.y())) saveCamera();
  };
  const up = (event: PointerEvent) => {
    const owner = press;
    if (!owner || owner.origin.pointerId !== event.pointerId || !stage) return;
    const point = canvasPoint(event) ?? owner.pending ?? owner.start;
    const releasePoint = owner.kind !== 'native' ? canvasPoint(event, true) : undefined;
    const target = releasePoint ? stage.getIntersection(releasePoint) : null;
    if (canUseCanvasInput()) crossThreshold(owner, event);
    else { cancel(event); return; }
    release(owner);
    const native = activeCardMovement;
    if (owner.inverse && native?.native && owner.cardId === native.anchorId) {
      native.finish(nativeDelta(owner, event));
    }
    if (owner.kind === 'native') return;
    if (owner.kind === 'socket') {
      const hit = socketGesture.finish(event, () => releasePoint && socketAtPoint(releasePoint, target));
      if (hit) setTrace({ port: { nodeId: hit.nodeId, portId: hit.portId }, label: hit.slot.port.label });
    } else if (owner.kind === 'control' && !owner.moved && target && target === owner.target) {
      controlEvent = event;
      try { target.fire('click', { evt: event, target }, true); } finally { controlEvent = undefined; }
    } else if (owner.kind === 'marquee') {
      marqueePreview = undefined;
      setMarqueeInk();
      if (owner.moved) moveSelection.finishMarquee(event.pointerId, marquee(owner, point).hits);
      else {
        moveSelection.finishGesture(event.pointerId);
        if (releasePoint && !target && !owner.additive) { moveSelection.clear(); setSelection({}); }
      }
    } else if (owner.kind === 'card') {
      if (owner.move) owner.move.finish(owner.inverse!.point(cardPointer(owner, event)));
      moveSelection.finishGesture(event.pointerId);
      if (!owner.moved && owner.cardId && target?.findAncestor('.topology-card')?.id() === owner.cardId && !isCanvasControl(target)) {
        moveSelection.clickCard(owner.cardId, owner.additive);
        setSelection({ nodeId: owner.cardId, trace: trace.target }, 'keyboard');
        refreshActiveCardDescription();
      }
    } else if (owner.kind === 'pan') {
      if (owner.moved) renderMove(owner, point);
      settlePan(false);
      moveSelection.finishGesture(event.pointerId);
    }
  };
  const cancel = (event?: PointerEvent) => {
    const owner = press;
    if (event && owner?.origin.pointerId !== event.pointerId) return false;
    spacePress = undefined;
    socketGesture.cancel();
    if (!owner) return false;
    suppressNative = true;
    release(owner);
    owner.move?.cancel();
    if (owner.kind === 'pan') settlePan(true);
    if (owner.nativeDrag && owner.nativePosition) {
      const drag = owner.nativeDrag;
      if (drag === stage) { settlePan(true); if (drag.isDragging()) drag.position(owner.nativePosition); }
      if (activeCardMovement?.native && activeCardMovement.anchorId === owner.cardId) activeCardMovement.cancel();
      // Drop Konva's ready as well as actively dragging entry. Native dragend
      // then sees the settled/canceled state, never publishes a canceled move.
      if (drag.draggable()) drag.draggable(false).draggable(true);
    }
    marqueePreview = undefined;
    setMarqueeInk();
    moveSelection.cancelGesture(owner.origin.pointerId);
    return true;
  };
  const blur = () => { cancelCanvasInput(); };
  stageHost.addEventListener('pointerdown', down, true);
  stageHost.addEventListener('mousedown', compatibilityDown, true);
  stageHost.addEventListener('touchstart', compatibilityDown, { capture: true, passive: false });
  window.addEventListener('pointermove', move, true);
  window.addEventListener('pointerup', up, true);
  window.addEventListener('pointercancel', cancel, true);
  stageHost.addEventListener('lostpointercapture', cancel, true);
  window.addEventListener('blur', blur);
  stageHost.addEventListener('blur', blur);
  return {
    cancel,
    blocksCamera: () => !!press && (press.kind === 'card' || press.kind === 'marquee' || press.kind === 'pan'),
    ownsCard: (id: string) => press?.cardId === id || activeDrags.has(id),
    hasPress: () => press !== undefined,
    nativeCardDelta: (id: string) => press?.cardId === id ? press.nativeDelta : undefined,
    allowsClick: (event: Event) => event === controlEvent || (!suppressNative && !fromCompatibilityTouch(event)),
    dispose() {
      cancel();
      stageHost.removeEventListener('pointerdown', down, true);
      stageHost.removeEventListener('mousedown', compatibilityDown, true);
      stageHost.removeEventListener('touchstart', compatibilityDown, true);
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', cancel, true);
      stageHost.removeEventListener('lostpointercapture', cancel, true);
      window.removeEventListener('blur', blur);
      stageHost.removeEventListener('blur', blur);
    }
  };
}

function syncPortLabelBounds(node: FixtureNode): void {
  const positioned: Array<{ port: FixtureNode['ports'][number]; y: number }> = [];
  positionRows(node, (port, y) => positioned.push({ port, y }));
  const layouts = portLabelLayouts(node.width, positioned.map(({ port, y }) => ({ id: port.id, side: port.side, row: y })));
  for (const { port, y } of positioned) {
    const row = socketRow(node.id, port.id);
    if (!row) continue;
    const bounds = layouts.get(port.id)!;
    row.label.position({ x: bounds.x, y: y - 7 });
    row.label.width(bounds.width);
  }
}

function positionPortAtPoint(node: FixtureNode, x: number, y: number): FixtureNode['ports'][number] | undefined {
  const rows: Array<{ port: FixtureNode['ports'][number]; y: number }> = [];
  positionRows(node, (port, rowY) => rows.push({ port, y: rowY }));
  const layouts = portLabelLayouts(node.width, rows.map(({ port, y: rowY }) => ({ id: port.id, side: port.side, row: rowY })));
  return rows.find(({ port, y: rowY }) => {
    if (Math.abs(y - rowY) > 7) return false;
    const bounds = layouts.get(port.id)!;
    return x >= bounds.x && x <= bounds.x + bounds.width;
  })?.port;
}

function refreshHoveredPortAfterGeometryChange(node: FixtureNode, group: Konva.Group): void {
  if (!stage || keyboardCardId || hoveredCardId !== node.id || activeDrags.has(node.id)) return;
  const pointer = stage.getPointerPosition();
  if (!pointer) return;
  const point = group.getAbsoluteTransform().copy().invert().point(pointer);
  const rail = hoveredRail?.nodeId === node.id ? hoveredRail : undefined;
  if (rail && !node.footprint?.overflowCount(rail.side, rail.direction)) hoveredRail = undefined;
  const shapes = cardShapes.get(node.id);
  const title = shapes?.title;
  const inTitle = Boolean(title && titleDestination(node) && point.x >= title.x() && point.x <= title.x() + Math.min(title.width(), title.getTextWidth()) && point.y >= title.y() && point.y <= title.y() + title.height());
  const port = inTitle ? undefined : socketAtLocalPoint(node.id, point)?.port ?? positionPortAtPoint(node, point.x, point.y);
  if (port?.id === activePortId) return;
  activePortId = port?.id;
  refreshActiveCardDescription();
}

const roles = ['alias', 'local'] as const;

function ensureOverflowRails(group: Konva.Group, node: FixtureNode): void {
  const footprint = node.footprint!;
  const rails = overflowRails.get(node.id) ?? {};
  const makeRail = (side: PortSide, direction: OverflowDirection): OverflowRail => {
    const x = side === 'left' ? 0 : node.width;
    const left = side === 'left';
    const height = OVERFLOW_RAIL_HEIGHT;
    const rail = new Konva.Group({ x, name: `overflow-rail-${side}${direction === 'above' ? '-above' : ''}`, visible: false });
    rail.setAttrs({ portSide: side, overflowDirection: direction });
    const label = new Konva.Text({ x: left ? 35 : -71, width: 36, y: (height - 12) / 2, fontSize: 12, fontStyle: 'bold', fontFamily: 'system-ui, sans-serif', align: left ? 'left' : 'center', listening: false });
    const caretX = left ? 22 : -22;
    const caretY = height / 2;
    const up = direction === 'above';
    const chevron = new Konva.Line({ points: [caretX - 4, caretY + (up ? 2 : -2), caretX, caretY + (up ? -2 : 2), caretX + 4, caretY + (up ? 2 : -2)], strokeWidth: 1.7, lineCap: 'round', lineJoin: 'round', listening: false });
    const hit = new Konva.Rect({ x: left ? 34 : -71, y: 0, width: 37, height, fill: 'transparent', name: 'overflow-rail-hit' });
    const pageHit = new Konva.Rect({ x: left ? 10 : -34, y: 0, width: 24, height, fill: 'transparent', name: 'overflow-page-hit' });
    const makeSocket = (role: TakeoffRole) => new Konva.Circle({ x: 0, y: overflowSocketOffset(direction, role), radius: OVERFLOW_SOCKET_RADIUS, strokeWidth: 1.5, listening: false, sceneFunc: paintSocket, name: `overflow-takeoff-${role}` });
    const sockets = { alias: makeSocket('alias'), local: makeSocket('local') };
    const makeSocketHit = (role: TakeoffRole) => new Konva.Rect({ x: -7, y: overflowSocketOffset(direction, role) - OVERFLOW_ROLE_HIT_HEIGHT / 2, width: 15, height: OVERFLOW_ROLE_HIT_HEIGHT, fill: 'transparent', name: `overflow-role-hit-${role}` });
    const socketHits = { alias: makeSocketHit('alias'), local: makeSocketHit('local') };
    rail.add(hit, pageHit, label, chevron, sockets.alias, sockets.local, socketHits.alias, socketHits.local);
    rail.on('click tap', (event: Konva.KonvaEventObject<MouseEvent | TouchEvent>) => {
      event.cancelBubble = true;
      if (!canvasInput?.allowsClick(event.evt) || (event.evt as MouseEvent).button === 2) return;
      if (event.target === pageHit && node.footprint?.canScroll(side)) {
        turnPortPage(node.id, side, direction);
        return;
      }
      const role = roles.find(role => event.target === socketHits[role]);
      openBindingChooser({ nodeId: node.id, side, direction, ...(role ? { role } : {}) });
    });
    rail.on('mousemove', event => {
      event.cancelBubble = true;
      hoveredRail = { nodeId: node.id, side, direction };
      activePortId = keyboardCardId ? activePortId : undefined;
      stage?.container().style.setProperty('cursor', 'pointer');
      const target: unknown = event.target.getAttr('accessibleDescription');
      if (typeof target === 'string') stage?.container().setAttribute('title', target);
    });
    rail.on('mouseleave', () => {
      if (hoveredRail?.nodeId === node.id && hoveredRail.side === side && hoveredRail.direction === direction) {
        hoveredRail = undefined;
        refreshActiveCardDescription();
      }
    });
    group.add(rail);
    return { group: rail, label, chevron, pageHit, sockets, socketHits };
  };
  for (const side of PORT_SIDES) {
    if (!rails[side] && footprint.overflowCount(side)) rails[side] = { above: makeRail(side, 'above'), below: makeRail(side, 'below') };
    for (const direction of OVERFLOW_DIRECTIONS) rails[side]?.[direction].group.moveToTop();
  }
  if (rails.left || rails.right) overflowRails.set(node.id, rails);
}

const hiddenPortDescription = (count: number, side: PortSide, direction: OverflowDirection) =>
  `${count} hidden ${side} ${count === 1 ? 'port' : 'ports'} ${direction} the window`;

function repaintOverflowRails(node: FixtureNode): void {
  const footprint = node.footprint;
  const rails = overflowRails.get(node.id);
  if (!footprint || !rails) return;
  for (const side of PORT_SIDES) {
    for (const direction of OVERFLOW_DIRECTIONS) {
      const rail = rails[side]?.[direction];
      if (!rail) continue;
      const count = footprint.overflowCount(side, direction);
      rail.group.visible(count > 0);
      if (!count) continue;
      rail.group.y(footprint.railTop(direction));
      const description = hiddenPortDescription(count, side, direction);
      rail.group.setAttr('accessibleDescription', `${description}. Open bindings.`);
      rail.group.findOne('.overflow-rail-hit')?.setAttr('accessibleDescription', `${description}. Open bindings.`);
      rail.pageHit.setAttr('accessibleDescription', footprint.canScroll(side) ? `${description}. ${direction === 'above' ? 'Previous' : 'Next'} page.` : `${description}. Open bindings.`);
      rail.label.text(String(count)).fill(colors.muted);
      rail.chevron.stroke(colors.muted);
      for (const role of roles) {
        const socket = rail.sockets[role];
        const hidden = footprint.overflowCount(side, direction, role);
        socket.visible(hidden > 0);
        rail.socketHits[role].visible(hidden > 0);
        rail.socketHits[role].setAttr('accessibleDescription', `${hidden} hidden ${side} ${role === 'alias' ? 'remote aliases' : 'local endpoints'} ${direction} the window. Open bindings.`);
        socket.stroke(colors.wire).fill(role === 'local' ? colors.wire : colors.surface);
      }
    }
  }
  paintRailSelection(node);
}

function paintRailSelection(node: FixtureNode): boolean {
  const rails = overflowRails.get(node.id);
  if (!rails || !node.footprint) return false;
  const selected = new Set<Konva.Circle>();
  for (const portId of trace.ports.get(node.id) ?? []) {
    const attachment = node.footprint.attachment(portId);
    if (!attachment || !('role' in attachment)) continue;
    const takeoff = rails[attachment.side]?.[attachment.direction].sockets[attachment.role];
    if (takeoff) selected.add(takeoff);
  }
  let changed = false;
  for (const side of PORT_SIDES) for (const direction of OVERFLOW_DIRECTIONS) for (const role of roles) {
    const socket = rails[side]?.[direction].sockets[role];
    if (socket && setSocketSelection(socket, selected.has(socket))) changed = true;
  }
  return changed;
}

function syncFootprintRows(node: FixtureNode, group: Konva.Group): void {
  const footprint = node.footprint!;
  const pools = footprintRowPools.get(node.id) ?? { left: [], right: [] };
  if (!footprintRowPools.has(node.id)) footprintRowPools.set(node.id, pools);
  socketRows.get(node.id)?.clear();
  for (const side of PORT_SIDES) {
    const pool = pools[side];
    let slot = 0;
    for (const port of footprint.visible(side)) {
      const y = portRowCenter(slot);
      let row = pool[slot];
      if (!row) { row = makePortRow(group, node, port, y); pool.push(row); }
      else {
        bindPortRow(node, row, port);
        if (!row.label.getParent()) group.add(row.label, row.socket);
      }
      slot++;
    }
    for (; slot < pool.length; slot++) {
      const row = pool[slot]!;
      socketGesture.cancelSlot(row);
      row.label.remove();
      row.socket.remove();
    }
  }
  syncPortLabelBounds(node);
  refreshHoveredPortAfterGeometryChange(node, group);
  ensureOverflowRails(group, node);
  repaintOverflowRails(node);
}

let portWheelFrame: number | undefined;
let portWheelTimeout: number | undefined;
let portWheelRemainder: { nodeId: string; side: PortSide; pixels: number } | undefined;
const pendingPortWindows = new Map<string, Partial<Record<PortSide, number>>>();

function updatePortWindows(changes: ReadonlyMap<string, readonly string[]>, refreshChooser = true): void {
  const dirty = new Set<string>();
  for (const [nodeId, ports] of changes) {
    if (!ports.length) continue;
    const node = nodeById.get(nodeId)!;
    const byPort = portIncidentEdges.get(nodeId);
    for (const id of ports) for (const edgeId of byPort?.get(id) ?? []) dirty.add(edgeId);
    syncFootprintRows(node, cardGroups.get(nodeId)!);
    if (nodeId === keyboardCardId && activePortId && !socketRow(nodeId, activePortId)) {
      activePortId = undefined;
    }
    if (nodeId === keyboardCardId || nodeId === hoveredCardId) refreshActiveCardDescription();
    if (nodeId === selectedNode) syncPortsControl();
    cardLayer?.batchDraw();
  }
  let wireChanged = false;
  for (const edgeId of dirty) {
    const edge = edgeById.get(edgeId)!;
    const sourceDrag = activeDrags.get(edge.from.nodeId);
    const targetDrag = activeDrags.get(edge.to.nodeId);
    const { curves, rail, offset } = portWindowEdgeRoute(edge, nodeById);
    if (!updateWireGeometry(edge, curves)) continue;
    wireChanged = true;
    if (sourceDrag || targetDrag) {
      sourceDrag?.deferredEdgeIds.add(edgeId);
      targetDrag?.deferredEdgeIds.add(edgeId);
    } else {
      laneReservations.replaceRenderedRail(edge, nodeById, rail, offset);
    }
  }
  if (wireChanged) wireLayer?.batchDraw();
  if (refreshChooser && changes.size) bindingChooser?.refresh();
}

function flushPortWheel(): void {
  portWheelFrame = undefined;
  const changes = new Map<string, string[]>();
  for (const [id, windows] of pendingPortWindows) {
    const footprint = nodeById.get(id)?.footprint;
    if (!footprint) continue;
    const moved = PORT_SIDES.flatMap(side => {
      const next = windows[side];
      return next === undefined ? [] : footprint.move(side, next);
    });
    if (moved.length) changes.set(id, moved);
  }
  pendingPortWindows.clear();
  updatePortWindows(changes);
}

/** A discrete input or lifecycle boundary supersedes any not-yet-painted step. */
function finishPortWheel(): void {
  if (portWheelFrame !== undefined) window.cancelAnimationFrame(portWheelFrame);
  portWheelFrame = undefined;
  if (portWheelTimeout !== undefined) window.clearTimeout(portWheelTimeout);
  portWheelTimeout = undefined;
  portWheelRemainder = undefined;
  pendingPortWindows.clear();
}

function scrollPortsAtPointer(target: Konva.Node, event: WheelEvent, pointer: Point): boolean {
  if (portWindowMode === 'chooser' || !localMode || event.ctrlKey || !viewportDrawable) return false;
  const group = target.findAncestor('.topology-card');
  const node = group && nodeById.get(group.id());
  if (!group || !node?.footprint) return false;
  const point = group.getAbsoluteTransform().copy().invert().point(pointer);
  if (point.x < 0 || point.x > node.width || point.y < CARD_HEADER_HEIGHT || point.y >= node.footprint.height) return false;
  const side = point.x < node.width / 2 ? 'left' : 'right';
  const footprint = node.footprint;
  if (!footprint.overflowCount(side)) return false;
  if (!footprint.canScroll(side)) return false; // No window to scroll until explicit expansion.
  const windows = pendingPortWindows.get(node.id) ?? {};
  const start = windows[side] ?? footprint.start(side);
  const max = footprint.maxStart(side);
  const prior = portWheelRemainder?.nodeId === node.id && portWheelRemainder.side === side ? portWheelRemainder.pixels : 0;
  const movement = portWheelStep(event.deltaY, event.deltaMode, footprint.rows[side], prior, portWindowMode);
  const next = Math.max(0, Math.min(max, start + movement.rows));
  portWheelRemainder = { nodeId: node.id, side, pixels: (next === 0 && movement.remainder < 0 || next === max && movement.remainder > 0) ? 0 : movement.remainder };
  if (next !== start) {
    windows[side] = next;
    pendingPortWindows.set(node.id, windows);
    if (portWindowMode !== 'D') portWheelFrame ??= window.requestAnimationFrame(flushPortWheel);
  }
  if (portWheelTimeout !== undefined) window.clearTimeout(portWheelTimeout);
  portWheelTimeout = window.setTimeout(() => {
    portWheelTimeout = undefined;
    portWheelRemainder = undefined;
    // Once per quiet burst, prepare the final geometry for Konva's next batched draw.
    // Waiting for our own rAF here would add a second frame to the commit.
    if (portWindowMode === 'D' && pendingPortWindows.size) flushPortWheel();
  }, portWindowMode === 'D' ? PORT_WHEEL_BURST_QUIET_MS : 140);
  return true;
}

function turnPortPage(nodeId: string, side: PortSide, direction: OverflowDirection, byRow = false): void {
  const footprint = nodeById.get(nodeId)?.footprint;
  if (!footprint?.canScroll(side) || canvasGestureBusy()) return;
  finishPortWheel();
  const delta = (direction === 'above' ? -1 : 1) * (byRow ? 1 : footprint.rows[side]);
  const moved = footprint.move(side, footprint.start(side) + delta);
  if (!moved.length) return;
  updatePortWindows(new Map([[nodeId, moved]]));
}

function placeMovedCard(node: FixtureNode, group: Konva.Group, { x, y }: Point): void {
  if (group.x() !== x || group.y() !== y) group.position({ x, y });
  if (node.x === x && node.y === y) return;
  node.x = x; node.y = y;
  localFraming?.updateCard(node);
}

function movementMember(id: string): MoveMember | undefined {
  const node = nodeById.get(id), group = cardGroups.get(id);
  if (!node || !group || group.getStage() !== stage || !group.isVisible() || !isSafeLayoutPoint(node.x, node.y)) return;
  return { node, group, before: { id, x: node.x, y: node.y, pinned: pinnedCardIds.has(id) } };
}

function sameMountedMember({ node, group }: MoveMember): boolean {
  return nodeById.get(node.id) === node && cardGroups.get(node.id) === group && group.getStage() === stage;
}

function redrawMovementWires(ids: ReadonlySet<string>, phase: 'frame' | 'drop' | 'restore' | 'replay', settlements = 0): void {
  let changed = false;
  for (const id of ids) {
    const edge = edgeById.get(id);
    if (edge) changed = updateWireGeometry(edge) || changed;
  }
  if (changed) wireLayer?.batchDraw();
  if ((import.meta as ImportMeta & { env: { MODE: string } }).env.MODE === 'konva-preview-test') {
    performance.mark('topology:card-movement', { detail: { phase, wireIds: [...ids], settlements } });
  }
}

function settleMovementWires(ids: Iterable<string>): number {
  if (!localMode) return 0;
  const affected = [...ids].flatMap(id => {
    const edge = edgeById.get(id);
    return edge ? [edge] : [];
  });
  if (!affected.length) return 0;
  laneReservations.settle(affected, nodeById);
  return 1;
}

function settleMovedCards(members: readonly MoveMember[], positions: readonly MovedCardPosition[], unresolvedPins?: ReadonlySet<string>): void {
  const durable = new Map<string, SessionCardPosition>();
  members.forEach(({ node }, i) => {
    const { x, y, pinned } = positions[i]!;
    if (pinned) pinnedCardIds.add(node.id); else pinnedCardIds.delete(node.id);
    if (rememberedState) syncEdgeCardGeometry(node);
    if (node.logicalKey) durable.set(node.logicalKey, { x, y, pinned });
  });
  if (!rememberedState) syncEdgeCardGeometry();
  if (rememberedState) rememberedState.operatorPositionsSettled(durable, unresolvedPins);
  else if (sessionLayoutWriter) {
    for (const { id } of positions) pendingSessionMoveIds.add(id);
    sessionLayoutWriter.schedule();
  }
}

function beginSceneMovement(anchorId: string, ids: readonly string[], native: boolean): SceneMovement | undefined {
  if (activeCardMovement || !canUseCanvasInput() || !viewportDrawable) return;
  const members = [...new Set(ids)].map(movementMember);
  if (members.some(member => !member)) return;
  const mounted = members as MoveMember[];
  const anchor = mounted.find(({ node }) => node.id === anchorId);
  if (!anchor) return;
  const range = movementRange(mounted.map(({ before }) => before));
  // Updated by wire add/remove, including retarget under the same ID. Deferred
  // routes are separate: only those need lane settlement on a canceled move.
  const frameWires = incidentMovementEdges(ids, incidentEdges);
  const deferredEdgeIds = new Set<string>(); // One lifetime shared by every moving endpoint.
  let delta = { x: 0, y: 0 };
  let pending: Point | undefined;
  let frame: number | undefined;
  finishPortWheel();
  for (const { node, before } of mounted) activeDrags.set(node.id, { origin: before, deferredEdgeIds });
  // The allocator's immutable descriptors still describe the drag origins.
  // Keep them indexed as obstacles until settlement replaces them in one batch.
  setPersistenceGesture(true);
  const valid = () => viewportDrawable && canUseCanvasInput() && mounted.every(member => sameMountedMember(member) && member.group.isVisible());
  const applyDelta = (next: Point) => {
    for (const member of mounted) if (sameMountedMember(member)) {
      const { node, group, before } = member;
      placeMovedCard(node, group, { x: next.x ? before.x + next.x : before.x, y: next.y ? before.y + next.y : before.y });
    }
  };
  const settle = (raw?: Point, canceled = false) => {
    if (activeCardMovement !== movement) return;
    if (frame !== undefined) cancelAnimationFrame(frame);
    const next = clampMovementDelta(raw ?? pending ?? delta, range);
    const moved = !canceled && valid() && positiveViewport(stageHost.getBoundingClientRect()) && arrangePositionChanged({ x: 0, y: 0 }, next);
    const final = moved ? next : { x: 0, y: 0 };
    applyDelta(final);
    activeCardMovement = undefined;
    for (const { node } of mounted) activeDrags.delete(node.id);
    if (movementResize && stage) {
      stage.position({ x: stage.x() + movementResize.x, y: stage.y() + movementResize.y });
      movementResize = undefined;
      syncEdgeCamera();
    }
    const affected = incidentMovementEdges(ids, incidentEdges);
    for (const id of deferredEdgeIds) affected.add(id);
    const settlements = settleMovementWires(moved ? affected : deferredEdgeIds);
    if (moved || delta.x !== 0 || delta.y !== 0 || deferredEdgeIds.size) redrawMovementWires(affected, moved ? 'drop' : 'restore', settlements);
    let record: CompletedCardMovement | undefined;
    if (moved) {
      const snapshot = (positions: readonly MovedCardPosition[]) => Object.freeze(positions.map(position => Object.freeze(position)));
      // The origin coordinates never change. A late durable baseline can
      // reconcile the pre-move pin while the gesture is still in flight.
      const before = snapshot(mounted.map(member => ({ ...member.before, pinned: pinnedCardIds.has(member.node.id) })));
      const after = snapshot(mounted.map(({ node }) => ({ id: node.id, x: node.x, y: node.y, pinned: true })));
      const pendingPins = new Map<string, string>();
      for (const { node: { id, logicalKey } } of mounted) {
        if (logicalKey && rememberedState?.awaitingInitialPin(logicalKey)) pendingPins.set(id, logicalKey);
      }
      settleMovedCards(mounted, after);
      if (!rememberedState?.conflicted) {
        // A stable completion identity with immutable snapshots. If the first
        // drop beat readback, only its pre-edit pin metadata may be reconciled.
        const completed: ReplayableMovement = {
          record: Object.freeze({ generation: movementGeneration, get before() { return completed.before; }, after }),
          members: mounted, before, pendingPins, generationActive: sceneGenerationActive
        };
        replayableMovement = completed;
        record = completed.record;
      }
    }
    setPersistenceGesture(!!panOrigin);
    if (record) for (const listener of movementObservers) listener(record);
  };
  const movement: SceneMovement = {
    anchorId, before: anchor.before, native, frameWires,
    update(raw) {
      if (activeCardMovement !== movement) return;
      if (!valid()) { cancelCanvasInput(); return; }
      const next = clampMovementDelta(raw, range);
      if (next.x === delta.x && next.y === delta.y) return;
      applyDelta(next);
      delta = next;
      redrawMovementWires(frameWires, 'frame');
    },
    queue(raw) {
      pending = raw;
      frame ??= requestAnimationFrame(() => {
        frame = undefined;
        if (pending) movement.update(pending);
      });
    },
    finish: raw => settle(raw),
    cancel: () => settle(undefined, true),
  };
  activeCardMovement = movement;
  return movement;
}

const beginSelectionMove: BeginSelectionMove = ({ anchorId, memberIds, startWorld }) => {
  const movement = beginSceneMovement(anchorId, memberIds, false);
  if (!movement) return;
  const delta = (point: Point) => ({ x: point.x - startWorld.x, y: point.y - startWorld.y });
  return { update: point => movement.update(delta(point)), finish: point => movement.finish(delta(point)), cancel: () => movement.cancel() };
};

export function observeCardMovement(listener: (movement: CompletedCardMovement) => void): () => void {
  movementObservers.add(listener);
  return () => { movementObservers.delete(listener); };
}

export function observeCardMovementInvalidation(listener: () => void): () => void {
  movementInvalidations.add(listener);
  return () => { movementInvalidations.delete(listener); };
}

function matchesMovementAfter({ record, members, generationActive }: ReplayableMovement): boolean {
  return generationActive() && generationActive === sceneGenerationActive && record.generation === movementGeneration && members.every((member, i) => {
    const expected = record.after[i]!;
    return sameMountedMember(member) && !arrangePositionChanged(member.node, expected) &&
      !arrangePositionChanged(member.group.position(), expected) && pinnedCardIds.has(expected.id) === expected.pinned;
  });
}

export function canReplayCardMovement(record: CompletedCardMovement): boolean {
  const movement = replayableMovement;
  return movement?.record === record && !rememberedState?.conflicted &&
    canUseCanvasInput() && viewportDrawable && !canvasInput?.hasPress() && !canvasGestureBusy() &&
    matchesMovementAfter(movement) && movement.members.every(({ group }) => group.isVisible());
}

/** Replay precisely this move's before-state. No history, camera or selection side effects. */
export function replayCardMovement(record: CompletedCardMovement): boolean {
  if (!canReplayCardMovement(record)) return false;
  const { members, pendingPins } = replayableMovement!;
  members.forEach(({ node, group }, i) => placeMovedCard(node, group, record.before[i]!));
  const ids = incidentMovementEdges(record.before.map(({ id }) => id), incidentEdges);
  redrawMovementWires(ids, 'replay', settleMovementWires(ids));
  settleMovedCards(members, record.before, pendingPins.size ? new Set(pendingPins.values()) : undefined);
  invalidateCardMovement();
  return true;
}

function reconcileUndoPins(previousPin: ((key: string) => boolean | undefined) | undefined): void {
  const movement = replayableMovement;
  if (!movement?.pendingPins.size) return;
  if (!previousPin) return; // Failed read: the scene can still undo, without saving guessed pins.
  movement.before = Object.freeze(movement.before.map(row => {
    const key = movement.pendingPins.get(row.id);
    const pinned = key === undefined ? undefined : previousPin(key);
    return pinned === undefined ? row : Object.freeze({ ...row, pinned });
  }));
  movement.pendingPins = new Map();
}

function updateHostGlyphKind(glyph: Konva.Group, kind: NonNullable<FixtureNode['hostKind']>): void {
  glyph.name(`host-location-${kind}`);
  for (const child of glyph.getChildren()) {
    if (child.name() === 'host-house') child.visible(kind === 'local');
    if (child.name() === 'host-arrow') child.visible(kind === 'remote');
    if (child.name() === 'host-question-badge' || child.name() === 'host-question-mark') child.visible(kind === 'unknown');
  }
}

function repaintHostGlyph(glyph: Konva.Group): void {
  const stroke = colors.muted;
  for (const child of glyph.getChildren()) {
    if (child instanceof Konva.Shape) child.stroke(stroke);
    if (child instanceof Konva.Circle) child.fill(colors.surface);
    if (child instanceof Konva.Text) child.fill(stroke);
  }
}

function makeHostGlyph(node: FixtureNode): Konva.Group {
  const glyph = new Konva.Group({ x: 0, y: 0, listening: false, name: `host-location-${node.hostKind ?? 'unknown'}` });
  const stroke = colors.muted;
  glyph.add(new Konva.Line({ points: [0, 0, 0, -6, 7, -12, 14, -6, 14, 0, 10, 0, 10, -4, 4, -4, 4, 0, 0, 0], stroke, strokeWidth: 1.4, lineJoin: 'round', lineCap: 'round', name: 'host-house', visible: node.hostKind === 'local' }));
  glyph.add(new Konva.Line({ points: [0, 6, 14, -8, 9, -8], stroke, strokeWidth: 1.6, lineCap: 'round', lineJoin: 'round', name: 'host-arrow', visible: node.hostKind === 'remote' }));
  glyph.add(new Konva.Line({ points: [14, -8, 14, -3], stroke, strokeWidth: 1.6, lineCap: 'round', lineJoin: 'round', name: 'host-arrow', visible: node.hostKind === 'remote' }));
  glyph.add(new Konva.Circle({ x: 7, y: -2, radius: 6, stroke, strokeWidth: 1.4, fill: colors.surface, name: 'host-question-badge', visible: node.hostKind === 'unknown' }));
  glyph.add(new Konva.Text({ x: 2.5, y: -8.5, width: 9, text: '?', fontFamily: 'system-ui, sans-serif', fontSize: 11, fontStyle: 'bold', align: 'center', fill: stroke, name: 'host-question-mark', visible: node.hostKind === 'unknown' }));
  return glyph;
}

function visibleHostGlyphBounds(glyph: Konva.Group): { left: number; top: number; right: number; bottom: number } | undefined {
  const visible = glyph.getChildren().filter((shape) => shape.visible());
  if (!visible.length) return undefined;
  const bounds = visible.map((shape) => shape.getClientRect({ relativeTo: glyph }));
  return {
    left: Math.min(...bounds.map(({ x }) => x)),
    top: Math.min(...bounds.map(({ y }) => y)),
    right: Math.max(...bounds.map(({ x, width }) => x + width)),
    bottom: Math.max(...bounds.map(({ y, height }) => y + height))
  };
}

function positionHostGlyph(glyph: Konva.Group, node: FixtureNode, title: Konva.Text): void {
  const bounds = visibleHostGlyphBounds(glyph);
  if (!bounds) return;
  const titleHeight = title.getClientRect({ skipTransform: true }).height;
  // Use the actual stroke-inclusive visible bounds: local houses have negative
  // intrinsic y coordinates, and the bounds must be centered on the title ink.
  glyph.position({
    x: node.width - 16 - bounds.right,
    y: title.y() + titleHeight / 2 - (bounds.top + bounds.bottom) / 2
  });
}

function setCardAccessibleMessage(message: string): void {
  if (!failure) return;
  failure.classList.add('is-visually-hidden');
  if (failure.textContent !== message) failure.textContent = message;
  failure.hidden = false;
}

function headerTooltip(tooltip: string, linkLabel: string): string {
  if (!linkLabel) return tooltip;
  const cue = linkLabel.length > 318 ? `${linkLabel.slice(0, 317)}…` : linkLabel;
  const combined = `${tooltip} ${cue}`;
  if (combined.length <= 320) return combined;
  const available = Math.max(0, 318 - cue.length);
  return `${tooltip.slice(0, available)}… ${cue}`;
}

function refreshActiveCardDescription(): void {
  const activeId = keyboardCardId ?? hoveredCardId;
  const node = activeId ? nodeById.get(activeId) : undefined;
  const group = activeId ? cardGroups.get(activeId) : undefined;
  if (node && group) {
    const destination = titleDestination(node);
    const linkLabel = destination?.fallback ? `Find ${node.name} on Network.` : destination ? `Open ${node.name}.` : '';
    const overflow = PORT_SIDES.flatMap(side => OVERFLOW_DIRECTIONS.flatMap(direction => {
      const count = node.footprint?.overflowCount(side, direction) ?? 0;
      return count ? [`${hiddenPortDescription(count, side, direction)}.`] : [];
    }));
    const portKeys = PORT_SIDES.some(side => node.footprint?.canScroll(side))
      ? 'Shift and Left or Right chooses a port side; Page Up and Page Down move by page.' +
        (portWindowMode === 'chooser' ? '' : ' Shift and Page Up or Page Down move by row.') : '';
    const port = activePortId ? socketRow(node.id, activePortId)?.port : undefined;
    const portDetail = port ? `Port: ${port.label}. Space traces this port.` : '';
    const inspectionKeys = localMode ? 'Press [ and ] to inspect port names; P opens ports and bindings.' : 'Press [ and ] to inspect port names.';
    const detail = [node.tooltip, linkLabel, ...overflow, portDetail, inspectionKeys, portKeys].filter(Boolean).join(' ');
    const description = `${node.name}. ${detail}`;
    const rail = !keyboardCardId && hoveredRail?.nodeId === node.id ? hoveredRail : undefined;
    const railCount = rail && node.footprint?.overflowCount(rail.side, rail.direction);
    const container = stage?.container();
    if (node.tooltip) {
      container?.setAttribute('title', rail && railCount ? `${hiddenPortDescription(railCount, rail.side, rail.direction)}. Open bindings.` : port ? `${port.label} — ${node.tooltip}` : headerTooltip(node.tooltip, linkLabel));
    } else container?.removeAttribute('title');
    stageHost.setAttribute('aria-label', description);
    group.getAttrs().accessibleDescription = description;
    setCardAccessibleMessage(traceDescription ? `${description} ${traceDescription}` : description);
    return;
  }
  const container = stage?.container();
  container?.removeAttribute('title');
  const attrs = activeId ? cardGroups.get(activeId)?.getAttrs() : undefined;
  if (attrs) attrs.accessibleDescription = '';
  activePortId = undefined;
  stageHost.setAttribute('aria-label', diagramLabel);
  if (traceDescription) setCardAccessibleMessage(traceDescription);
  else if (failure) {
    failure.classList.remove('is-visually-hidden');
    failure.hidden = true;
  }
}

type TitleDestination = { href: string; fallback: boolean };

function titleDestination(node: FixtureNode): TitleDestination | undefined {
  if (node.lastSeenAt !== undefined) return;
  if (node.origin === 'local' && node.localPathName && isUsableNodeName(node.localPathName)) {
    try { return { href: localNodePath(node.localPathName), fallback: false }; }
    catch { return undefined; }
  }
  // Referenced nodes may not be hosted here. Keep navigation on the current
  // Nodel origin unless an already-verified same-origin route is available.
  // The experiment currently retains no verified remote admin route, so use
  // the established Network search rather than triggering discovery here.
  if (node.origin === 'referenced') {
    const href = networkNodeSearchHref(node.name);
    return href ? { href, fallback: true } : undefined;
  }
  return undefined;
}

function navigateToTitle(node: FixtureNode, event?: MouseEvent): void {
  const destination = titleDestination(node);
  if (!destination) return;
  if (event && (event.button === 1 || event.ctrlKey || event.metaKey || event.shiftKey)) {
    event.preventDefault();
    window.open(destination.href, '_blank', 'noopener,noreferrer');
    return;
  }
  window.location.assign(destination.href);
}

function syncTitleLink(node: FixtureNode, shapes: CardShapes): void {
  const destination = titleDestination(node);
  shapes.title.name(destination ? 'topology-node-title-link' : 'topology-node-title');
  if (destination) shapes.title.setAttr('navigationHref', destination.href);
  else shapes.title.setAttr('navigationHref', undefined);
}

function makeCard(node: FixtureNode): Konva.Group {
  const height = cardHeight(node);
  const group = new Konva.Group({ x: node.x, y: node.y, draggable: moveSelection.tool === 'pan', id: node.id, name: 'topology-card' });
  const cardSurface = isMutedLocalCard(node) ? colors.background : colors.surface;
  // Konva otherwise composites a full stage-sized shadow buffer per filled,
  // stroked card per repaint. The fill already provides the card shadow.
  const rect = new Konva.Rect({ x: 0, y: 0, width: node.width, height, fill: cardSurface, stroke: colors.border, strokeWidth: 1, cornerRadius: 10, shadowColor: '#142536', shadowBlur: 11, shadowOpacity: 0.1, shadowOffsetY: 3, ...(localMode || nodes.length > 9 ? { shadowForStrokeEnabled: false } : {}) });
  const drawCard = rect.sceneFunc();
  // The card remains the only listening shape for its ordinary sockets.
  // Add just their hit disks to its normal rounded body, including outside ink.
  rect.hitFunc((context, shape) => {
    drawCard?.call(rect, context, shape);
    const rows = socketRows.get(node.id);
    if (!rows?.size) return;
    const radius = socketHitRadius(stage?.scaleX() ?? 1);
    context.beginPath();
    for (const { socket } of rows.values()) {
      const x = socket.x(), y = socket.y();
      context.moveTo(x + radius, y);
      context.arc(x, y, radius, 0, 2 * Math.PI);
    }
    context.fillShape(rect);
  });
  group.add(rect);
  const header = new Konva.Rect({ x: 1, y: 1, width: node.width - 2, height: CARD_HEADER_HEIGHT - 1, fill: cardSurface, cornerRadius: [9, 9, 0, 0], listening: false });
  group.add(header);
  const realNode = node.hostKind !== undefined;
  const dot = realNode ? undefined : new Konva.Circle({ x: 18, y: 22, radius: 4, fill: statusDot(node), listening: false });
  const destination = realNode ? titleDestination(node) : undefined;
  const title = new Konva.Text({ x: realNode ? 16 : 30, y: realNode ? 12 : 13, width: node.width - (realNode ? 54 : 44), text: node.name, fontFamily: 'system-ui, sans-serif', fontSize: realNode ? 15 : 14, fontStyle: 'bold', fill: colors.foreground, listening: false, ellipsis: true, wrap: 'none', name: destination ? 'topology-node-title-link' : 'topology-node-title' });
  const status = new Konva.Text({ x: realNode ? 16 : 30, y: 35, width: node.width - (realNode ? 54 : 44), text: statusText(node), fontFamily: 'system-ui, sans-serif', fontSize: 11, fill: colors.muted, listening: false, ellipsis: true, wrap: 'none', visible: Boolean(statusText(node)) });
  const hostGlyph = realNode ? makeHostGlyph(node) : undefined;
  if (hostGlyph) positionHostGlyph(hostGlyph, node, title);
  const divider = new Konva.Line({ points: [0, CARD_HEADER_HEIGHT, node.width, CARD_HEADER_HEIGHT], stroke: colors.border, strokeWidth: 1, listening: false });
  group.add(...(dot ? [dot] : []), title, status, ...(hostGlyph ? [hostGlyph] : []));
  if (realNode) {
    if (node.tooltip) group.setAttr('accessibleDescription', node.tooltip);
    group.on('mouseenter', () => {
      hoveredCardId = node.id;
      if (!keyboardCardId) activePortId = undefined;
      refreshActiveCardDescription();
    });
    group.on('mouseleave', () => {
      if (hoveredCardId === node.id) hoveredCardId = undefined;
      if (hoveredRail?.nodeId === node.id) hoveredRail = undefined;
      if (!keyboardCardId) activePortId = undefined;
      if (stage) stage.container().style.cursor = '';
      refreshActiveCardDescription();
    });
  }
  cardShapes.set(node.id, { rect, header, divider, ...(dot ? { dot } : {}), title, status, ...(hostGlyph ? { host: hostGlyph } : {}) });
  syncTitleLink(node, cardShapes.get(node.id)!);
  const visibleTitleWidth = () => Math.min(title.width(), title.getTextWidth());
  group.add(divider);
  // Keep the existing left-then-right child order on the initial mount.
  if (node.footprint) {
    syncFootprintRows(node, group);
  } else {
    for (const side of PORT_SIDES) {
      let row = 0;
      for (const port of node.ports) {
        if (port.side === side) makePortRow(group, node, port, portRowCenter(row++));
      }
    }
    syncPortLabelBounds(node);
  }
  group.on('click tap', (event: Konva.KonvaEventObject<MouseEvent | TouchEvent>) => {
    const mouseEvent = event.evt as MouseEvent;
    if (!canvasInput?.allowsClick(event.evt) || moveSelection.tool === 'select') { event.cancelBubble = true; return; }
    if (mouseEvent.button === 2) {
      mouseEvent.preventDefault();
      event.cancelBubble = true;
      return;
    }
    if (stage && titleDestination(node)) {
      const pointer = stage.getPointerPosition();
      if (pointer) {
        const point = group.getAbsoluteTransform().copy().invert().point(pointer);
        const titleEndX = title.x() + visibleTitleWidth();
        const titleEndY = title.y() + title.height();
        if (point.x >= title.x() && point.x <= titleEndX && point.y >= title.y() && point.y <= titleEndY) {
          event.cancelBubble = true;
          navigateToTitle(node, mouseEvent);
          return;
        }
      }
    }
    event.cancelBubble = true;
    setSelection({ nodeId: node.id }, 'pointer');
    refreshActiveCardDescription();
  });
  group.on('mousemove', () => {
    if (!stage) return;
    // Hover must not displace an explicit keyboard selection. A pointer
    // click changes selection through setSelection and releases that priority.
    const pointer = stage.getPointerPosition();
    const point = pointer ? group.getAbsoluteTransform().copy().invert().point(pointer) : undefined;
    const inTitle = Boolean(point && titleDestination(node) && point.x >= title.x() && point.x <= title.x() + visibleTitleWidth() && point.y >= title.y() && point.y <= title.y() + title.height());
    stage.container().style.cursor = (moveSelection.tool === 'pan' && inTitle) || (point && socketAtLocalPoint(node.id, point)) ? 'pointer' : '';
    refreshHoveredPortAfterGeometryChange(node, group);
  });
  group.on('dragstart', () => {
    socketGesture.cancel();
    const selected = moveSelection.snapshot.selected;
    const memberIds = selected.has(node.id) ? [...selected].filter(id => cardGroups.get(id)?.isVisible()) : [node.id];
    if (!beginSceneMovement(node.id, memberIds, true) && group.isDragging()) group.stopDrag();
  });
  group.dragBoundFunc(absolute => {
    const movement = activeCardMovement;
    if (movement?.native && movement.anchorId === node.id) {
      const pointerDelta = canvasInput?.nativeCardDelta(node.id);
      if (pointerDelta) movement.queue(pointerDelta);
      else {
        const proposed = stage!.getAbsoluteTransform().copy().invert().point(absolute);
        movement.queue({ x: proposed.x - movement.before.x, y: proposed.y - movement.before.y });
      }
    }
    // Keep native event ownership, but defer geometry to the shared frame.
    return group.getAbsolutePosition();
  });
  group.on('dragmove', event => {
    // Programmatic Konva events have no DOM pointer sample.
    const movement = activeCardMovement;
    if (!(event.evt instanceof Event) && movement?.native && movement.anchorId === node.id) {
      movement.update({ x: group.x() - movement.before.x, y: group.y() - movement.before.y });
    }
  });
  group.on('dragend', event => {
    const movement = activeCardMovement;
    if (!movement?.native || movement.anchorId !== node.id) return;
    // Owned DOM pointerup finishes before Konva delivers dragend. An
    // unsolicited dragend cannot commit a canceled or incomplete gesture.
    if (event.evt instanceof Event) cancelCanvasInput();
    else movement.finish({ x: group.x() - movement.before.x, y: group.y() - movement.before.y });
  });
  group.on('visibleChange.cardMovement', () => {
    if (!group.isVisible() && activeDrags.has(node.id)) cancelCanvasInput();
  });
  return group;
}

function patchCard(patch: LocalCardPatch, reconcile = false): Iterable<string> {
  const { id } = patch;
  const node = nodeById.get(id)!;
  const group = cardGroups.get(id)!;
  const shapes = cardShapes.get(id)!;
  if (node.name !== patch.name) {
    node.name = patch.name;
    shapes.title.text(patch.name);
  }
  if (node.origin !== patch.origin) node.origin = patch.origin;
  if (node.localPathName !== patch.localPathName) {
    if (patch.localPathName === undefined) delete node.localPathName;
    else node.localPathName = patch.localPathName;
  }
  if (node.displayStatus !== patch.displayStatus) {
    node.displayStatus = patch.displayStatus;
  }
  node.displayQualifier = patch.displayQualifier;
  const cardSurface = isMutedLocalCard(node) ? colors.background : colors.surface;
  if (shapes.rect.fill() !== cardSurface) shapes.rect.fill(cardSurface);
  if (shapes.header.fill() !== cardSurface) shapes.header.fill(cardSurface);
  const subtitle = statusText(node);
  if (shapes.status.text() !== subtitle) shapes.status.text(subtitle);
  shapes.status.visible(Boolean(subtitle));
  if (node.statusKind !== patch.statusKind) {
    node.statusKind = patch.statusKind;
    const dot = statusDot(node);
    if (shapes.dot && shapes.dot.fill() !== dot) shapes.dot.fill(dot);
  }
  if (patch.hostKind !== undefined && node.hostKind !== patch.hostKind) {
    node.hostKind = patch.hostKind;
    if (shapes.host) {
      updateHostGlyphKind(shapes.host, patch.hostKind);
      positionHostGlyph(shapes.host, node, shapes.title);
    }
    else {
      shapes.host = makeHostGlyph(node);
      positionHostGlyph(shapes.host, node, shapes.title);
      group.add(shapes.host);
    }
  }
  if (patch.hostDescription !== undefined) node.hostDescription = patch.hostDescription;
  if (patch.tooltip !== undefined) {
    node.tooltip = patch.tooltip;
    group.setAttr('accessibleDescription', patch.tooltip);
  }
  if (shapes.dot && node.hostKind !== undefined) {
    shapes.dot.destroy();
    delete shapes.dot;
    shapes.title.x(16).width(node.width - 54).fontSize(15);
    shapes.status.x(16).width(node.width - 54);
  } else if (!shapes.dot && node.hostKind === undefined) {
    shapes.dot = new Konva.Circle({ x: 18, y: 22, radius: 4, fill: statusDot(node), listening: false });
    group.add(shapes.dot);
    shapes.title.x(30).width(node.width - 44).fontSize(14);
    shapes.status.x(30).width(node.width - 44);
  }
  syncTitleLink(node, shapes);
  refreshActiveCardDescription();
  if (!patch.ports) return [];
  indexPortLabels(id, patch.ports);

  if (node.footprint) {
    // Append only the first time an ID is seen. Inventory ordering and new
    // references never change previously visible or overflow attachments.
    let geometryChanged = false;
    const ids = new Set(patch.ports.map(port => port.id));
    if (reconcile && node.ports.some(port => !ids.has(port.id))) {
      socketGesture.cancel();
      if (keyboardCardId === id && activePortId && !ids.has(activePortId)) activePortId = undefined;
      const keep = [...(trace.ports.get(id) ?? [])].filter(portId => ids.has(portId) && node.footprint?.attachment(portId) && socketRow(id, portId));
      if (keyboardCardId === id && activePortId) keep.push(activePortId);
      node.footprint = node.footprint.reconcile(patch.ports, keep);
      geometryChanged = true;
    } else node.footprint.append(patch.ports);
    node.ports = patch.ports;
    syncFootprintRows(node, group);
    refreshActiveCardDescription();
    if (selectedNode === id) syncPortsControl();
    return geometryChanged ? incidentEdges.get(id) ?? [] : [];
  }

  // Keep the node and each native row in place. Replace only the immutable layout input.
  const moved = new Set<string>();
  node.ports = patch.ports;
  const height = cardHeight(node);
  const resized = shapes.rect.height() !== height;
  if (resized) {
    shapes.rect.height(height);
    selectionOutlines.get(id)?.height(height - 6);
    localFraming?.updateCard(node);
    syncEdgeCardGeometry(node);
  }
  positionRows(node, (port, y) => {
    const row = socketRow(id, port.id);
    if (!row) {
      makePortRow(group, node, port, y);
      return;
    }
    if (row.socket.y() !== y) {
      socketGesture.cancelSlot(row);
      moved.add(port.id);
      row.label.y(y - 7);
      row.socket.y(y);
    }
    bindPortRow(node, row, port);
  });
  syncPortLabelBounds(node);
  refreshHoveredPortAfterGeometryChange(node, group);
  const incident = incidentEdges.get(id) ?? [];
  if (resized) return incident; // Exterior rails depend on the whole card height.
  if (!moved.size) return [];
  return [...incident].filter((wireId) => {
    const { from, to } = edgeById.get(wireId)!;
    return (from.nodeId === id && moved.has(from.portId)) || (to.nodeId === id && moved.has(to.portId));
  });
}

function rememberWire(edge: FixtureEdge): void {
  if (activeDrags.has(edge.from.nodeId) || activeDrags.has(edge.to.nodeId)) activeCardMovement?.frameWires.add(edge.id);
  edgeById.set(edge.id, edge);
  for (const { nodeId, portId } of [edge.from, edge.to]) {
    const incident = incidentEdges.get(nodeId) ?? new Set<string>();
    incident.add(edge.id);
    incidentEdges.set(nodeId, incident);
    const ports = portIncidentEdges.get(nodeId) ?? new Map<string, Set<string>>();
    const wires = ports.get(portId) ?? new Set<string>();
    wires.add(edge.id);
    ports.set(portId, wires);
    portIncidentEdges.set(nodeId, ports);
  }
}

function indexPortLabels(nodeId: string, ports: FixtureNode['ports']): void {
  const labels = new Map<string, string>();
  for (const { id, label } of ports) labels.set(id, label);
  portLabels.set(nodeId, labels);
}

function addCardShape(node: FixtureNode): void {
  indexPortLabels(node.id, node.ports);
  const group = makeCard(node);
  cardGroups.set(node.id, group);
  cardLayer?.add(group);
  marqueeShape?.moveToTop();
  localFraming?.updateCard(node);
  syncEdgeCardGeometry(node);
  if (node.lastSeenAt !== undefined) syncSavedCard(node);
}

function canForgetCard(node: FixtureNode): boolean {
  return node.lastSeenAt !== undefined && !!node.logicalKey && rememberedState?.canWrite === true && !rememberedState.loading &&
    rememberedScan?.eligibility(node.logicalKey) === 'eligible';
}

function savedCardExplanation(node: FixtureNode): string {
  if (node.lastSeenAt === undefined) return '';
  const time = new Date(Math.min(8.64e15, node.lastSeenAt)).toISOString();
  const eligible = node.logicalKey && rememberedScan?.eligibility(node.logicalKey) === 'eligible';
  return `${eligible ? 'Not found in this scan' : 'Unconfirmed'} · Last seen ${time}. ${eligible
    ? `Scan scope: ${REMEMBERED_EVIDENCE_SCOPE}.${canForgetCard(node) ? '' : ' Removal requires writable saved-map storage.'}`
    : 'Removal is unavailable without a complete current scan that rules out inspectable references.'}`;
}

function syncSavedCard(node: FixtureNode): void {
  const shapes = cardShapes.get(node.id), group = cardGroups.get(node.id);
  if (!shapes || !group) return;
  const history = node.lastSeenAt !== undefined;
  const available = canForgetCard(node);
  if (history) {
    const notFound = node.logicalKey && rememberedScan?.eligibility(node.logicalKey) === 'eligible';
    node.displayStatus = node.displayQualifier = notFound ? 'Not found in this scan' : 'Unconfirmed / last seen';
    node.tooltip = savedCardExplanation(node);
    group.setAttr('accessibleDescription', node.tooltip);
    shapes.status.text(node.displayQualifier).visible(true);
  }
  if (!available) { shapes.bin?.destroy(); delete shapes.bin; return; }
  if (shapes.bin) return;
  const bin = new Konva.Group({ name: 'remove-saved-card', x: node.width - 34, y: 30,
    accessibleDescription: `Remove ${node.name} from saved map` });
  bin.add(new Konva.Rect({ width: 29, height: 28, fill: 'rgba(0,0,0,0.001)' }),
    new Konva.Line({ points: [8, 9, 21, 9, 19, 21, 10, 21, 8, 9, 12, 9, 12, 6, 17, 6, 17, 9], stroke: colors.foreground, strokeWidth: 1.4, listening: false }));
  bin.on('mouseenter', () => { stageHost.style.cursor = 'pointer'; });
  bin.on('mouseleave', () => { stageHost.style.cursor = ''; });
  bin.on('pointerdown mousedown touchstart click tap', (event: Konva.KonvaEventObject<MouseEvent | TouchEvent>) => {
    event.cancelBubble = true;
    if ((event.type === 'click' || event.type === 'tap') && canvasInput?.allowsClick(event.evt) && ((event.evt as MouseEvent).button ?? 0) === 0) requestForget?.(node);
  });
  shapes.bin = bin;
  group.add(bin);
}

function removeSceneWire(edge: FixtureEdge, dirty: Set<string>): void {
  activeCardMovement?.frameWires.delete(edge.id);
  for (const id of sceneWirePairs?.remove(edge) ?? []) dirty.add(id);
  for (const { nodeId, portId } of [edge.from, edge.to]) {
    const incident = incidentEdges.get(nodeId);
    incident?.delete(edge.id);
    if (!incident?.size) incidentEdges.delete(nodeId);
    const byPort = portIncidentEdges.get(nodeId);
    const wires = byPort?.get(portId);
    wires?.delete(edge.id);
    if (!wires?.size) byPort?.delete(portId);
    if (!byPort?.size) portIncidentEdges.delete(nodeId);
    activeDrags.get(nodeId)?.deferredEdgeIds.delete(edge.id);
  }
  laneReservations.remove(edge.id); // Also drops any drag-origin reservation before an ID can be reused.
  wireGeometry.delete(edge.id);
  edgeById.delete(edge.id);
  wireShapes.get(edge.id)?.destroy();
  wireShapes.delete(edge.id);
  localFraming?.removeRoute(edge.id);
}

function removeSceneCard(id: string): void {
  if (activeDrags.has(id) || canvasInput?.ownsCard(id)) cancelCanvasInput();
  if (replayableMovement?.record.after.some(position => position.id === id)) invalidateCardMovement();
  socketGesture.cancel();
  if (selectedNode === id) setSelection({});
  if (hoveredCardId === id) hoveredCardId = undefined;
  cardGroups.get(id)?.destroy();
  cardGroups.delete(id);
  selectionOutlines.delete(id);
  moveSelection.removeMissing(new Set(cardGroups.keys()));
  cardShapes.delete(id);
  socketRows.delete(id);
  footprintRowPools.delete(id);
  overflowRails.delete(id);
  portLabels.delete(id);
  pinnedCardIds.delete(id);
  nodeById.delete(id);
  nodes = nodes.filter(node => node.id !== id);
  rememberedOccupancy?.remove(id);
  localFraming?.removeCard(id);
  if (rememberedState) edgeNavigation?.removeCard(id); else syncEdgeCardGeometry();
}

function settleSceneWires(ids: Iterable<string>): void {
  const settle: FixtureEdge[] = [];
  const affected: FixtureEdge[] = [];
  for (const id of ids) {
    const edge = edgeById.get(id);
    if (!edge) continue;
    affected.push(edge);
    const from = activeDrags.get(edge.from.nodeId), to = activeDrags.get(edge.to.nodeId);
    if (from || to) {
      from?.deferredEdgeIds.add(id); to?.deferredEdgeIds.add(id);
      delete edge.routeOffset; delete edge.routeOffsetFamily;
    } else settle.push(edge);
  }
  if (settle.length) laneReservations.settle(settle, nodeById);
  for (const edge of affected) updateWireGeometry(edge);
}

function occupiedCards(excludeDragOriginOf?: string): FixtureNode[] {
  const occupied = [...nodeById.values()].map(node => {
    const group = activeDrags.has(node.id) ? cardGroups.get(node.id) : undefined;
    return group ? { ...node, x: group.x(), y: group.y() } : node;
  });
  for (const [id, drag] of activeDrags) {
    if (id === excludeDragOriginOf) continue;
    const node = nodeById.get(id);
    const group = cardGroups.get(id);
    if (!node || ((group?.x() ?? node.x) === drag.origin.x && (group?.y() ?? node.y) === drag.origin.y)) continue;
    occupied.push({ ...node, id: `drag-origin:${id}`, ...drag.origin });
  }
  return occupied;
}

function resizeCardPorts({ nodeId }: ChooserContext, mode: 'expand' | 'compact'): string {
  if (!canUseCanvasInput() || canvasGestureBusy()) return '';
  finishPortWheel();
  const node = nodeById.get(nodeId);
  const group = cardGroups.get(nodeId);
  const shapes = cardShapes.get(nodeId);
  const oldFootprint = node?.footprint;
  const keepVisible = trace.target && 'port' in trace.target && trace.target.port.nodeId === nodeId
    ? [trace.target.port.portId] : [...(trace.ports.get(nodeId) ?? [])];
  if (activePortId && keyboardCardId === nodeId) keepVisible.unshift(activePortId);
  const proposed = oldFootprint?.resize(mode, keepVisible);
  if (!node || !group || !shapes || !oldFootprint || !proposed) return '';
  if (mode === 'expand') {
    const occupied = occupiedCards(nodeId);
    const current = { ...node, x: group.x(), y: group.y() };
    const drag = activeDrags.get(nodeId);
    if (!canExpandFootprint(current, proposed, occupied) || pendingAnchorOverlaps?.(current, proposed.height) ||
      (drag && (!canExpandFootprint({ ...node, ...drag.origin }, proposed, occupied) ||
        pendingAnchorOverlaps?.({ ...node, ...drag.origin }, proposed.height)))) {
      return 'Not enough room to expand. Move this card away from its neighbours and try again.';
    }
  }

  node.footprint = proposed;
  shapes.rect.height(proposed.height);
  selectionOutlines.get(nodeId)?.height(proposed.height - 6);
  syncFootprintRows(node, group);
  localFraming?.updateCard(node);
  syncEdgeCardGeometry(node);
  const incident = incidentEdges.get(nodeId) ?? [];
  const affected = new Set([...incident, ...(sceneWirePairs?.update(incident, nodeById) ?? [])]);
  const settle: FixtureEdge[] = [];
  for (const id of affected) {
    const edge = edgeById.get(id)!;
    const sourceDrag = activeDrags.get(edge.from.nodeId);
    const targetDrag = activeDrags.get(edge.to.nodeId);
    if (sourceDrag || targetDrag) {
      sourceDrag?.deferredEdgeIds.add(id);
      targetDrag?.deferredEdgeIds.add(id);
      delete edge.routeOffset;
      delete edge.routeOffsetFamily;
    } else settle.push(edge);
  }
  if (settle.length) laneReservations.settle(settle, nodeById);
  for (const id of affected) updateWireGeometry(edgeById.get(id)!);
  if (affected.size) wireLayer?.batchDraw();
  cardLayer?.batchDraw();
  localFraming?.bounds();
  refreshActiveCardDescription();
  syncPortsControl();
  return mode === 'expand' ? 'Ports expanded.' : 'Ports compacted.';
}

function syncPortsControl(): void {
  if (!portsControl) return;
  const card = selectedNode ? nodeById.get(selectedNode) : undefined;
  const footprint = card?.footprint;
  const overflow = footprint ? footprint.overflowCount('left') + footprint.overflowCount('right') : 0;
  const bindings = card ? incidentEdges.get(card.id)?.size : 0;
  portsControl.hidden = !footprint || !(bindings || footprint.canCompact || overflow || card?.lastSeenAt !== undefined);
  portsControl.textContent = overflow ? `Ports and bindings (+${overflow})` : 'Ports and bindings';
  if (card) portsControl.setAttribute('aria-label', `${card.name}: Ports and bindings${overflow ? `, ${overflow} hidden ${overflow === 1 ? 'port' : 'ports'}` : ''}`);
  let hasPages = false;
  for (const { side, direction, button } of pageButtons) {
    const hidden = footprint?.canScroll(side) ? footprint.overflowCount(side, direction) : 0;
    if (!hidden && document.activeElement === button) focusPortsStage(card?.id);
    button.hidden = !hidden;
    if (hidden && card) {
      hasPages = true;
      button.setAttribute('aria-label', `${card.name}: ${direction === 'above' ? 'Previous' : 'Next'} ${side} port page, ${hiddenPortDescription(hidden, side, direction)}`);
    }
  }
  if (pageControls) pageControls.hidden = !hasPages;
}

function openBindingChooser(context: ChooserContext): void {
  if (!canUseCanvasInput() || canvasGestureBusy()) return;
  finishPortWheel();
  if (context.side && selectedNode !== context.nodeId) setSelection({ nodeId: context.nodeId, trace: trace.target });
  bindingChooser?.open(context);
}

function focusPortsStage(nodeId?: string): void {
  if (!nodeId) return;
  // Restoring DOM focus must not replace the exact binding selection.
  restoreCardFocus = nodeId;
  stageHost.focus({ preventScroll: true });
  restoreCardFocus = undefined;
  keyboardCardId = nodeId;
  moveSelection.setFocus(nodeId);
  if (nodes[keyboardCardIndex]?.id !== nodeId) keyboardCardIndex = nodes.findIndex(node => node.id === nodeId);
  refreshActiveCardDescription();
}

function installBindingChooser(host: HTMLElement): void {
  portsControl = document.createElement('button');
  portsControl.type = 'button';
  portsControl.className = 'canvas-ports-control';
  portsControl.setAttribute('aria-haspopup', 'dialog');
  portsControl.setAttribute('aria-controls', 'topology-binding-chooser');
  portsControl.addEventListener('click', () => { if (selectedNode) openBindingChooser({ nodeId: selectedNode }); });
  host.append(portsControl);
  pageControls = document.createElement('div');
  pageControls.className = 'canvas-port-page-controls';
  for (const side of PORT_SIDES) for (const direction of OVERFLOW_DIRECTIONS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = `${direction === 'above' ? 'Previous' : 'Next'} ${side} port page`;
    button.addEventListener('click', () => {
      if (!selectedNode) return;
      keyboardPortSide = side;
      turnPortPage(selectedNode, side, direction);
    });
    pageControls.append(button);
    pageButtons.push({ side, direction, button });
  }
  host.append(pageControls);
  syncPortsControl();
  bindingChooser = new BindingChooser(host, {
    read(context) {
      const { nodeId, side, direction, role } = context;
      const node = nodeById.get(nodeId);
      if (!node?.footprint) return;
      const wires = [...(incidentEdges.get(nodeId) ?? [])].map(id => edgeById.get(id)!).filter(Boolean);
      const choices = bindingChoices(node, wires, nodeById, context);
       return { name: node.name, choices, ...(side ? {
        overflowPorts: node.footprint.overflowCount(side, direction, role),
        overflowDirections: { above: node.footprint.overflowCount(side, 'above'), below: node.footprint.overflowCount(side, 'below') },
        overflowRoles: { alias: node.footprint.overflowCount(side, direction, 'alias'), local: node.footprint.overflowCount(side, direction, 'local') }
      } : {}),
        overflowBySide: { left: node.footprint.overflowCount('left'), right: node.footprint.overflowCount('right') },
        canExpand: node.footprint.canExpand, canCompact: node.footprint.canCompact,
        ...(node.lastSeenAt === undefined ? {} : { savedMap: {
          canRemove: canForgetCard(node), detail: savedCardExplanation(node)
        } }) };
    },
    resize: resizeCardPorts,
    forget(context) { const node = nodeById.get(context.nodeId); if (node) requestForget?.(node); },
    select(context, edgeId) {
      const node = nodeById.get(context.nodeId);
      const edge = edgeById.get(edgeId);
      if (!node?.footprint || !edge) return;
      const ports = [edge.from, edge.to].filter(point => bindingEndpointMatches(node, point, context));
      if (!ports.length) return;
      const moved = ports.flatMap(({ portId }) => node.footprint!.reveal(portId));
      if (moved.length) updatePortWindows(new Map([[node.id, moved]]), false);
      setSelection({ nodeId: node.id, trace: { edgeId } });
      keyboardPortSide = context.side ?? node.footprint.attachment(ports[0]!.portId)?.side;
      activePortId = ports.find(({ portId }) => socketRow(node.id, portId))?.portId;
    },
    restoreFocus: ({ nodeId }) => focusPortsStage(nodeId)
  });
}

function localSceneChanges(newWires: Set<string>, changedGeometryWires: Set<string>) {
  return {
    nodes: nodeById,
    occupiedNodes: () => occupiedCards(),
    patchCard(card: LocalCardPatch) {
      const incident = [...patchCard(card)];
      for (const edgeId of incident) changedGeometryWires.add(edgeId);
      return incident;
    },
    addCard(node: FixtureNode) {
      restoreLateCard?.(node);
      nodes.push(node);
      nodeById.set(node.id, node);
      addCardShape(node);
    },
    addWire(edge: FixtureEdge) {
      edges.push(edge);
      rememberWire(edge);
      newWires.add(edge.id);
    }
  };
}

function drainPendingPlacement(projection: LocalEnrichmentProjection): boolean {
  if (pageDisposed || !stage || !localFraming) return false;
  const before = localFraming.revision;
  const cardCount = nodes.length;
  const more = projection.drainFrame(localSceneChanges(new Set(), new Set()));
  if (nodes.length > cardCount) markPlacementDirty();
  if (localFraming.revision !== before) {
    localFraming.bounds();
    cardLayer?.batchDraw();
  }
  return more;
}

function arrangeScene(makePositions: (
  current: ReadonlyMap<string, Point>, pinned: ReadonlySet<string>, footprints: ReadonlyMap<string, { width: number; height: number }>
) => ReadonlyMap<string, Point>): boolean {
  if (pageDisposed || !stage || !localFraming || canvasGestureBusy()) return false;
  const current = new Map(nodes.map(({ id, x, y }) => [id, { x, y }]));
  const footprints = new Map(nodes.map(node => [node.id, { width: node.width, height: cardHeight(node) }]));
  const affected = new Set<string>();
  let moved = false;
  for (const [id, point] of makePositions(current, pinnedCardIds, footprints)) {
    const node = nodeById.get(id);
    const group = cardGroups.get(id);
    if (!node || !group || pinnedCardIds.has(id) || !arrangePositionChanged(node, point)) continue;
    node.x = point.x;
    node.y = point.y;
    group.position(point);
    localFraming.updateCard(node);
    if (rememberedState) syncEdgeCardGeometry(node);
    saveCardPosition(node, true);
    moved = true;
    for (const edgeId of incidentEdges.get(id) ?? []) affected.add(edgeId);
  }
  if (affected.size) {
    const changed = [...affected].map(id => edgeById.get(id)!);
    laneReservations.settle(changed, nodeById);
    for (const edge of changed) updateWireGeometry(edge);
    wireLayer?.batchDraw();
  }
  if (moved) {
    invalidateCardMovement();
    if (!rememberedState) syncEdgeCardGeometry();
    rememberedState?.operatorSettled();
    localFraming.bounds();
    cardLayer?.batchDraw();
  }
  if (moved) sessionLayoutWriter?.schedule();
  return true;
}

function applyEnrichment(changes: RemoteEnrichmentBatch<LocalGraph>, projection: LocalEnrichmentProjection): void {
  if (pageDisposed || !stage || !localFraming) return;

  const dirtyWires = new Set<string>();
  const newWires = new Set<string>();
  const changedGeometryWires = new Set<string>();
  const scene = localSceneChanges(newWires, changedGeometryWires);
  // Keep accepted order for first insertion, but compute each dirty route and reduce extents once.
  const before = localFraming.revision;
  if (changes.localSnapshot) {
    for (const id of projection.applyLocalInventory(changes.localSnapshot, scene)) dirtyWires.add(id);
  }
  projection.applyDiscoveries(changes.discoveries, scene);
  for (const result of changes.results) {
    for (const id of projection.apply(result, scene)) dirtyWires.add(id);
  }
  for (const id of dirtyWires) {
    const edge = edgeById.get(id)!;
    updateWireGeometry(edge);
    if (newWires.has(id)) wireLayer?.add(makeWire(edge));
  }
  if (newWires.size) {
    tracePaint?.moveToTop();
    if (selectedNode && portsControl?.hidden) syncPortsControl();
    const target = trace.target;
    if (target && 'port' in target && [...newWires].some(id => {
      const { from, to } = edgeById.get(id)!;
      return sameSocket(from, target.port) || sameSocket(to, target.port);
    })) setTrace(target);
  }
  const eligibleForSettlement = new Set([...newWires, ...dirtyWires, ...changedGeometryWires]);
  const deferred = new Set<string>();
  for (const id of eligibleForSettlement) {
    const edge = edgeById.get(id);
    if (!edge) continue;
    const sourceDrag = activeDrags.get(edge.from.nodeId);
    const targetDrag = activeDrags.get(edge.to.nodeId);
    if (sourceDrag || targetDrag) {
      deferred.add(id);
      sourceDrag?.deferredEdgeIds.add(id);
      targetDrag?.deferredEdgeIds.add(id);
    }
  }
  if (eligibleForSettlement.size > deferred.size) {
    const settlementEdges = [...eligibleForSettlement].filter((id) => !deferred.has(id)).map((id) => edgeById.get(id)!).filter(Boolean);
    const settlement = laneReservations.settle(settlementEdges, nodeById);
    for (const edge of settlementEdges) {
      updateWireGeometry(edge);
    }
    void settlement.bucketCount;
    void settlement.candidateCount;
  }
  if (localFraming.revision !== before) localFraming.bounds();
  bindingChooser?.refresh();
  if (summary) summary.textContent = projection.summary(changes);
  if (dirtyWires.size) wireLayer?.batchDraw();
  if (changes.localSnapshot || changes.discoveries.length || changes.results.length || changes.finish) cardLayer?.batchDraw();
  if (nodes.length && failure && !failure.classList.contains('is-visually-hidden')) failure.hidden = true;
}

function setSelection(next: Selection, source: 'keyboard' | 'pointer' = 'pointer'): void {
  const previous = selectedNode;
  const hadKeyboardCard = keyboardCardId !== undefined;
  if (next.nodeId) moveSelection.setFocus(next.nodeId);
  keyboardCardIndex = next.nodeId ? nodes.findIndex(({ id }) => id === next.nodeId) : -1;
  const focused = source === 'keyboard' && keyboardCardIndex >= 0 ? next.nodeId : undefined;
  if (keyboardCardId !== focused || !focused) {
    keyboardCardId = focused;
    keyboardPortSide = undefined;
    activePortId = undefined;
  }
  if (previous !== next.nodeId) {
    selectedNode = next.nodeId;
    syncPortsControl();
    for (const id of [previous, next.nodeId]) {
      const rect = id && cardShapes.get(id)?.rect;
      if (!rect) continue;
      rect.stroke(selectedNode === id ? colors.accent : colors.border);
      rect.strokeWidth(selectedNode === id ? 2.2 : 1);
    }
    cardLayer?.batchDraw();
  }
  if (hadKeyboardCard && !next.nodeId) refreshActiveCardDescription();
  if (trace.target !== next.trace) setTrace(next.trace);
}

function describeTrace(): string {
  const { target, edgeIds, kinds } = trace;
  if (!target) return '';
  if ('port' in target) {
    const label = portLabels.get(target.port.nodeId)?.get(target.port.portId) ?? target.label;
    if (!edgeIds.size) return `${label}, no connections to select.`;
    const kind = kinds.size === 1 ? [...kinds][0] : undefined;
    const historical = [...edgeIds].reduce((n, id) => n + Number(edgeById.get(id)?.historical === true), 0);
    return `${label}, ${edgeIds.size} ${kind ? `${kind} ` : ''}${edgeIds.size === 1 ? 'connection' : 'connections'} selected.${historical ? ` ${historical} last-known, unconfirmed.` : ''}`;
  }
  const edge = edgeById.get(target.edgeId);
  if (!edge) return '';
  const describe = ({ nodeId, portId }: SocketId) => {
    const name = nodeById.get(nodeId)?.name ?? nodeId;
    const port = portLabels.get(nodeId)?.get(portId);
    return port ? `${name}, ${port}` : name;
  };
  const kind = edge.bindingKind === 'action' ? 'Action call' : edge.bindingKind === 'event' ? 'Event delivery' : 'Connection';
  return `${kind} selected: ${describe(edge.from)} to ${describe(edge.to)}${edge.bindingAlias ? ` via ${edge.bindingAlias}` : ''}.${edge.historical ? ' Last-known connection, not confirmed in this scan.' : ''}`;
}

function setTrace(target?: TraceTarget): void {
  const next = traceConnections(target, edgeById, portIncidentEdges);
  const changed = traceChanges(trace, next);
  const hadTrace = !!trace.target;
  trace = next;
  const railIds = new Set<string>();
  let cardsChanged = false;
  for (const { nodeId, portId } of changed.sockets) {
    const row = socketRow(nodeId, portId);
    if (row) {
      if (setSocketSelection(row.socket, trace.ports.get(nodeId)?.has(portId) ?? false)) cardsChanged = true;
    } else if (overflowRails.has(nodeId)) railIds.add(nodeId);
  }
  for (const id of railIds) if (paintRailSelection(nodeById.get(id)!)) cardsChanged = true;
  if (changed.wiresChanged) wireLayer?.batchDrawScene();
  if (cardsChanged) cardLayer?.batchDrawScene();
  traceDescription = describeTrace();
  if (traceDescription) setCardAccessibleMessage(traceDescription);
  else if (hadTrace) setCardAccessibleMessage('Connection selection cleared.');
}

type DrawableViewport = { width: number; height: number };
const positiveViewport = ({ width, height }: DrawableViewport) => Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0;
const clampCameraScale = (scale: number) => Math.max(localMode ? SESSION_LAYOUT_MIN_SCALE : 0.04, Math.min(1.6, scale));

function centerCamera(preferred?: NonNullable<ReturnType<typeof graphBounds>>): boolean {
  const bounds = preferred ?? (localFraming ? localFraming.bounds() : authoredWorldBounds);
  if (!stage || !bounds || (localMode && !viewportDrawable)) return false;
  const graphLeft = bounds.left;
  const graphTop = bounds.top;
  const graphWidth = bounds.right - bounds.left;
  const graphHeight = bounds.bottom - bounds.top;
  const fittedScale = fittedCameraScale(viewportWidth, viewportHeight, graphWidth, graphHeight);
  const scale = localMode ? clampCameraScale(fittedScale) : fittedScale;
  stage.scale({ x: scale, y: scale });
  stage.position({ x: Math.round((viewportWidth - graphWidth * scale) / 2 - graphLeft * scale), y: Math.round((viewportHeight - graphHeight * scale) / 2 - graphTop * scale) });
  stage.batchDraw();
  syncEdgeCamera();
  return true;
}

function setZoom(nextScale: number, anchor = { x: viewportWidth / 2, y: viewportHeight / 2 }): boolean {
  if (!stage) return false;
  const scale = clampCameraScale(nextScale);
  const changed = scale !== stage.scaleX();
  const world = { x: (anchor.x - stage.x()) / stage.scaleX(), y: (anchor.y - stage.y()) / stage.scaleY() };
  stage.scale({ x: scale, y: scale });
  stage.position({ x: anchor.x - world.x * scale, y: anchor.y - world.y * scale });
  stage.batchDraw();
  syncEdgeCamera();
  return changed;
}

// No 1×1 stage transform should reach storage. Early controls apply after
// the first valid viewport and after its one-time initial camera is resolved.
const queuedCameraActions: Array<'reset' | number> = [];

function applyCameraAction(action: 'reset' | number, anchor?: Point): boolean {
  if (!canUseCanvasInput() || canvasInput?.blocksCamera() || activeDrags.size) return false;
  if (!stage) return false;
  socketGesture.cancel();
  if (localMode && !viewportDrawable) {
    if (action === 'reset') queuedCameraActions.length = 0;
    if (queuedCameraActions.length === 64) queuedCameraActions.shift();
    queuedCameraActions.push(action);
    return false;
  }
  // A discrete camera change commits any already-displaced pan first.
  if (panOrigin) stage.stopDrag();
  return action === 'reset' ? centerCamera() : setZoom(stage.scaleX() * action, anchor);
}

function updateViewport(rect: DrawableViewport): void {
  if (!stage) return;
  if (!positiveViewport(rect) || (!activeCardMovement && (rect.width !== viewportWidth || rect.height !== viewportHeight))) cancelCanvasInput();
  if (!positiveViewport(rect)) { viewportDrawable = false; return; }
  const initial = viewportWidth === 0 || viewportHeight === 0;
  const dx = (rect.width - viewportWidth) / 2;
  const dy = (rect.height - viewportHeight) / 2;
  viewportWidth = rect.width;
  viewportHeight = rect.height;
  viewportDrawable = true;
  stage.size({ width: viewportWidth, height: viewportHeight });
  if (initial) {
    const camera = initialSessionCamera;
    const position = camera && sessionCameraPosition(camera, rect);
    if (camera && position) {
      stage.scale({ x: camera.scale, y: camera.scale });
      stage.position(position);
    } else centerCamera(initialPreviewBounds);
    initialSessionCamera = undefined;
    initialPreviewBounds = undefined;
  } else if (localMode && (dx || dy)) {
    // Only the viewport midpoint changed. Shift the live transform and any
    // settled pan baseline; do not round the centre or replay storage on BFCache.
    if (activeCardMovement) movementResize = { x: (movementResize?.x ?? 0) + dx, y: (movementResize?.y ?? 0) + dy };
    else {
      stage.position({ x: stage.x() + dx, y: stage.y() + dy });
      if (panOrigin) panOrigin.position = { x: panOrigin.position.x + dx, y: panOrigin.position.y + dy };
    }
  }
  let changed = false;
  for (const action of queuedCameraActions.splice(0)) changed = applyCameraAction(action) || changed;
  if (changed) saveCamera();
  if (changed || writeWhenDrawable) {
    writeWhenDrawable = false;
    markPlacementDirty();
  }
  stage.batchDraw();
  syncEdgeCamera();
}

function initialize(): boolean {
  if (!host || !stageHost) {
    if (failure) {
      failure.textContent = localMode ? 'Local topology canvas could not be rendered.' : 'Canvas rendering is unavailable in this browser.';
      failure.hidden = false;
    }
    return false;
  }
  let unbindToolbar: (() => void) | undefined;
  let unobserveSelection: (() => void) | undefined;
  let unbindMoveUndo: (() => void) | undefined;
  try {
    stage = new Konva.Stage({ container: stageHost, width: 1, height: 1, draggable: true });
    edgeNavigation = new EdgeNavigation({
      container: host,
      enabled: query.get('testEdgeNavigation') !== 'off',
      focusFallback: () => stageHost,
      cards: () => nodes.filter(node => cardGroups.has(node.id)).map(node => ({ id: node.id, x: node.x, y: node.y, width: node.width, height: cardHeight(node) })),
      navigate: (center, scale) => {
        if (!stage || !viewportDrawable || !canUseCanvasInput() || canvasGestureBusy()) return;
        socketGesture.cancel();
        stage.position({ x: Math.round(viewportWidth / 2 - center.x * scale), y: Math.round(viewportHeight / 2 - center.y * scale) });
        stage.batchDraw();
        syncEdgeCamera();
        saveCamera();
      }
    });
    stageHost.addEventListener('pointerleave', () => { if (stage) stage.container().style.cursor = ''; });
    wireLayer = new TopologyLayer('wires');
    cardLayer = new TopologyLayer('cards');
    stage.add(wireLayer, cardLayer);
    for (const edge of edges) {
      updateWireGeometry(edge);
      const shape = makeWire(edge);
      wireLayer.add(shape);
    }
    // Render only selected scenes on top; the original wire children alone
    // render into the hit canvas, at their original relative insertion order.
    tracePaint = new Konva.Shape({ name: 'connection-selection-paint', listening: false, sceneFunc(context) {
      for (const id of trace.edgeIds) paintWire(context, edgeById.get(id)!, true);
    } });
    wireLayer.add(tracePaint);
    for (const node of nodes) addCardShape(node);
    marqueeShape = createMarquee({ left: 0, top: 0, right: 0, bottom: 0 }, { stroke: colors.membership, fill: colors.marquee });
    marqueeShape.hide();
    cardLayer.add(marqueeShape);
    canvasInput = installCanvasInput(beginSelectionMove);
    const undoButton = document.querySelector<HTMLButtonElement>('[data-canvas-undo]');
    const moveStatus = document.querySelector<HTMLElement>('[data-move-status]');
    let undoPresentation: ReturnType<typeof bindMoveUndo> | undefined;
    const undo = () => {
      const movement = replayableMovement;
      if (!movement) return false;
      const returnFocus = undoButton && document.activeElement === undoButton;
      if (!replayCardMovement(movement.record)) {
        // A drag or modal is transient; an out-of-date scene is not. Never
        // clear the previous move just because its members are being previewed.
        if (!canvasGestureBusy() && !matchesMovementAfter(movement)) invalidateCardMovement();
        return false;
      }
      if (returnFocus) focusCanvasFromPointer();
      undoPresentation?.undone();
      return true;
    };
    if (undoButton && moveStatus) {
      const presentation = undoPresentation = bindMoveUndo(undoButton, moveStatus, undo);
      refreshMoveUndo = () => presentation.render(replayableMovement?.record.after.length ?? 0, previewFrozen);
      refreshMoveUndo();
      const stop = observeCardMovement(record => {
        refreshMoveUndo?.();
        presentation.moved(record.after.length);
      });
      unbindMoveUndo = () => { stop(); refreshMoveUndo = undefined; presentation.dispose(); };
    }
    const toolbar = findSelectionToolbarElements();
    let currentTool = moveSelection.tool;
    if (toolbar) unbindToolbar = bindSelectionToolbar(toolbar, { setTool(tool) {
      if (!canUseCanvasInput()) return;
      cancelCanvasInput();
      moveSelection.setTool(tool);
    } });
    if (toolbar) {
      const focusOnActivation = (event: MouseEvent) => { if (event.detail > 0 && canUseCanvasInput()) focusCanvasFromPointer(); };
      toolbar.pan.addEventListener('click', focusOnActivation);
      toolbar.select.addEventListener('click', focusOnActivation);
      const unbind = unbindToolbar;
      unbindToolbar = () => {
        unbind?.();
        toolbar.pan.removeEventListener('click', focusOnActivation);
        toolbar.select.removeEventListener('click', focusOnActivation);
      };
    }
    unobserveSelection = moveSelection.subscribe(snapshot => {
      if (snapshot.tool !== currentTool) {
        currentTool = snapshot.tool;
        const draggable = currentTool === 'pan';
        stage?.draggable(draggable);
        for (const group of cardGroups.values()) group.draggable(draggable);
        stageHost.style.cursor = '';
      }
      if (toolbar) renderSelectionToolbar(toolbar, snapshot);
      syncSelectionInk();
    });
    if (localMode) installBindingChooser(host);
    stage.on('click tap', (event: Konva.KonvaEventObject<MouseEvent | TouchEvent>) => {
      if (event.target === stage && canvasInput?.allowsClick(event.evt) && ((event.evt as MouseEvent).button ?? 0) === 0) {
        setSelection({});
      }
    });
    stage.on('wheel', (event) => {
      event.evt.preventDefault();
      const pointer = stage?.getPointerPosition();
      if (!pointer || !stage || !event.evt.deltaY) return;
      if (!canUseCanvasInput() || canvasInput?.blocksCamera() || activeDrags.size) return;
      if (!event.evt.ctrlKey && Konva.isDragging()) return;
      if (scrollPortsAtPointer(event.target, event.evt, pointer)) return;
      finishPortWheel();
      const factor = 1.07;
      if (applyCameraAction(event.evt.deltaY > 0 ? 1 / factor : factor, pointer)) {
        const camera = edgeCamera();
        if (camera) edgeNavigation?.updateDuringCameraGesture(camera);
        saveCamera();
      }
    });
    stage.on('dragstart.edgeNavigation', (event) => {
      if (event.target === stage) {
        socketGesture.cancel();
        edgeNavigation?.setCameraMoving(true);
      }
    });
    stage.on('dragmove.edgeNavigation', (event) => {
      if (!stage || event.target !== stage) return;
      const camera = edgeCamera();
      if (camera) edgeNavigation?.updateDuringCameraGesture(camera);
    });
    stage.on('dragend.edgeNavigation', (event) => {
      if (event.target !== stage) return;
      edgeNavigation?.setCameraMoving(false);
      syncEdgeCamera();
    });
    if (localMode) {
      stage.on('dragstart.sessionLayout', (event) => {
        if (event.target === stage && guardedMapEdit?.()) { stage?.stopDrag(); return; }
        if (stage && viewportDrawable && event.target === stage) {
          finishPortWheel();
          panOrigin = { position: stage.position(), scale: stage.scaleX() };
          edgeNavigation?.setCameraMoving(true);
           setPersistenceGesture(true);
        }
      });
      stage.on('dragmove.edgeNavigation', (event) => {
        if (!stage || event.target !== stage) return;
        const camera = edgeCamera();
        if (camera) edgeNavigation?.updateDuringCameraGesture(camera);
      });
      stage.on('dragend.sessionLayout', (event) => {
        if (event.target !== stage) return;
        const origin = panOrigin;
        panOrigin = undefined;
        edgeNavigation?.setCameraMoving(false);
        syncEdgeCamera();
         setPersistenceGesture(activeDrags.size > 0);
        if (stage && origin && (origin.position.x !== stage.x() || origin.position.y !== stage.y())) saveCamera();
      });
    }
    const preventNativeWheel = (event: WheelEvent) => event.preventDefault();
    stageHost.addEventListener('wheel', preventNativeWheel, { passive: false });
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect) updateViewport(rect);
    });
    observer.observe(stageHost);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || document.activeElement !== stageHost || !canUseCanvasInput()) return;
      if (isMoveUndoShortcut(event)) {
        if (undo()) event.preventDefault();
        return;
      }
      if (event.key === 'Escape') {
        if (event.repeat) return;
        event.preventDefault();
        if (cancelCanvasInput()) return;
        moveSelection.clear();
        setSelection({});
        return;
      }
      if (canvasGestureBusy() || Konva.isDragging() || event.ctrlKey || event.altKey || event.metaKey) return;
      const select = moveSelection.tool === 'select';
      if (!keyboardCardId && selectedNode) {
        keyboardCardId = selectedNode;
        keyboardCardIndex = nodes.findIndex(({ id }) => id === selectedNode);
      }
      if (select && event.key === ' ' && event.shiftKey) {
        const focused = moveSelection.snapshot.focused ?? nodes[0]?.id;
        if (!focused) return;
        event.preventDefault();
        if (!event.repeat) {
          moveSelection.setFocus(focused);
          handleSelectionKey(moveSelection, event.key, [], true);
          setSelection({ nodeId: focused, trace: trace.target }, 'keyboard');
          refreshActiveCardDescription();
        }
        return;
      }
      if (select && event.key === ' ' && !event.shiftKey) {
        event.preventDefault();
        if (!event.repeat && !spacePress) {
          const slot = keyboardCardId && activePortId ? socketRow(keyboardCardId, activePortId) : undefined;
          spacePress = { used: false, trace: slot && keyboardCardId ? { port: { nodeId: keyboardCardId, portId: slot.port.id }, slot } : undefined };
        }
        return;
      }
      if (!localMode && !select) return;
      if (keyboardCardId) {
        const node = nodeById.get(keyboardCardId);
        const footprint = node?.footprint;
        if (event.key === ' ' && activePortId) {
          const row = socketRow(keyboardCardId, activePortId);
          if (row) {
            event.preventDefault();
            if (!event.repeat && !Konva.isDragging()) {
              socketGesture.cancel();
              setTrace({ port: { nodeId: keyboardCardId, portId: activePortId }, label: row.port.label });
            }
            return;
          }
        }
        if (event.shiftKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight') && PORT_SIDES.some(side => footprint?.canScroll(side))) {
          keyboardPortSide = event.key === 'ArrowLeft' ? 'left' : 'right';
          event.preventDefault();
          setCardAccessibleMessage(`${node?.name}. ${keyboardPortSide} ports selected for scrolling.`);
          return;
        }
        if (event.key === 'PageUp' || event.key === 'PageDown') {
          const side = keyboardPortSide ?? PORT_SIDES.find(side => footprint?.canScroll(side));
          if (side && footprint?.canScroll(side)) {
            event.preventDefault();
            if (portWindowMode !== 'chooser' || !event.repeat) {
              turnPortPage(keyboardCardId, side, event.key === 'PageUp' ? 'above' : 'below', portWindowMode !== 'chooser' && event.shiftKey);
            }
            return;
          }
        }
      }
      if (event.key.toLowerCase() === 'p' && !event.ctrlKey && !event.altKey && !event.metaKey && keyboardCardId) {
        event.preventDefault();
        openBindingChooser({ nodeId: keyboardCardId });
        return;
      }
      if (event.key === 'Enter' && keyboardCardId) {
        const node = nodeById.get(keyboardCardId);
        if (node && selectedNode === keyboardCardId && titleDestination(node)) {
          event.preventDefault();
          navigateToTitle(node);
        }
        return;
      }
      if ((event.key === '[' || event.key === ']') && !event.ctrlKey && !event.altKey && !event.metaKey && keyboardCardId) {
        const node = nodeById.get(keyboardCardId);
        if (!node) return;
        const visiblePorts: Array<{ port: FixtureNode['ports'][number]; y: number }> = [];
        positionRows(node, (port, y) => visiblePorts.push({ port, y }));
        visiblePorts.sort((a, b) => a.y - b.y || (a.port.side === 'left' ? -1 : 1));
        if (!visiblePorts.length) return;
        event.preventDefault();
        const direction = event.key === ']' ? 1 : -1;
        const previousIndex = visiblePorts.findIndex(({ port }) => port.id === activePortId);
        const keyboardPortIndex = previousIndex < 0
          ? direction > 0 ? 0 : visiblePorts.length - 1
          : (previousIndex + direction + visiblePorts.length) % visiblePorts.length;
        activePortId = visiblePorts[keyboardPortIndex]!.port.id;
        keyboardPortSide = visiblePorts[keyboardPortIndex]!.port.side;
        refreshActiveCardDescription();
        return;
      }
      if (!['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft'].includes(event.key)) return;
      if (select) {
        const { focusId } = handleSelectionKey(moveSelection, event.key, nodes.filter(node => cardGroups.has(node.id)).map(({ id }) => id));
        if (focusId) {
          event.preventDefault();
          activePortId = undefined;
          setSelection({ nodeId: focusId, trace: trace.target }, 'keyboard');
          refreshActiveCardDescription();
        }
        return;
      }
      if (!nodes.length) return;
      event.preventDefault();
      const step = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : -1;
      keyboardCardIndex = (keyboardCardIndex + step + nodes.length) % nodes.length;
      const node = nodes[keyboardCardIndex]!;
      const card = cardGroups.get(node.id);
      if (card) { activePortId = undefined; setSelection({ nodeId: node.id }, 'keyboard'); refreshActiveCardDescription(); }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key !== ' ' || !spacePress) return;
      const { trace: target, used } = spacePress;
      spacePress = undefined;
      if (document.activeElement !== stageHost || !canUseCanvasInput() || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      if (!used && target && keyboardCardId === target.port.nodeId && activePortId === target.port.portId &&
          socketRow(target.port.nodeId, target.port.portId) === target.slot) {
        setTrace({ port: target.port, label: target.slot.port.label });
      }
    };
    stageHost.addEventListener('keydown', onKeyDown);
    stageHost.addEventListener('keyup', onKeyUp);
    if (localMode) stageHost.addEventListener('focus', () => {
      if (restoreCardFocus || focusingPointer || socketGesture.isArmed) return;
      if (keyboardCardIndex < 0 && selectedNode) keyboardCardIndex = nodes.findIndex(({ id }) => id === selectedNode);
      if (keyboardCardIndex < 0) keyboardCardIndex = 0;
      const node = nodes[keyboardCardIndex];
      const card = node ? cardGroups.get(node.id) : undefined;
      if (node && card) { setSelection({ nodeId: node.id, trace: trace.target }, 'keyboard'); refreshActiveCardDescription(); }
    });
    stageHost.addEventListener('blur', (event) => {
      if (event.relatedTarget === undoButton) return;
      if (!localMode && !keyboardCardId) return;
      keyboardCardId = undefined;
      refreshActiveCardDescription();
    });
    if (summary) summary.textContent = localMode ? `${nodes.length} nodes · ${edges.length} configured` : `${nodes.length} nodes · ${edges.length} edges`;
    const zoomOut = document.querySelector<HTMLButtonElement>('[data-view="zoom-out"]');
    const zoomIn = document.querySelector<HTMLButtonElement>('[data-view="zoom-in"]');
    const reset = document.querySelector<HTMLButtonElement>('[data-view="reset"]');
    const onZoomOut = () => { if (applyCameraAction(1 / 1.15)) saveCamera(); };
    const onZoomIn = () => { if (applyCameraAction(1.15)) saveCamera(); };
    const onReset = () => { if (applyCameraAction('reset')) saveCamera(); };
    zoomOut?.addEventListener('click', onZoomOut);
    zoomIn?.addEventListener('click', onZoomIn);
    reset?.addEventListener('click', onReset);
    const onVisibilityChange = () => {
      if (document.visibilityState !== 'hidden') return;
      cancelCanvasInput();
      finishPortWheel();
      bindingChooser?.close(false);
      sessionLayoutWriter?.flush();
      rememberedState?.flush();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) updateViewport(stageHost.getBoundingClientRect());
    };
    const onPageHide = (event: PageTransitionEvent) => {
      cancelCanvasInput();
      finishPortWheel();
      bindingChooser?.close(false);
      sessionLayoutWriter?.flush();
      // The browser will revive this same document and stage on a cache hit.
      if (event.persisted) return;
      sessionLayoutWriter?.dispose();
      pendingSessionMoveIds.clear();
      window.removeEventListener('pagehide', onPageHide, true);
      window.removeEventListener('pageshow', onPageShow);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      observer.disconnect();
      edgeNavigation?.dispose();
      edgeNavigation = undefined;
      canvasInput?.dispose();
      canvasInput = undefined;
      unbindToolbar?.();
      unobserveSelection?.();
      unbindMoveUndo?.();
      selectionOutlines.clear();
      marqueeShape = undefined;
      stageHost.removeEventListener('wheel', preventNativeWheel);
      stageHost.removeEventListener('keydown', onKeyDown);
      stageHost.removeEventListener('keyup', onKeyUp);
      zoomOut?.removeEventListener('click', onZoomOut);
      zoomIn?.removeEventListener('click', onZoomIn);
      reset?.removeEventListener('click', onReset);
      bindingChooser?.destroy();
      portsControl?.remove();
      pageControls?.remove();
      pageButtons.length = 0;
      portIncidentEdges.clear();
      portLabels.clear();
      footprintRowPools.clear();
      overflowRails.clear();
      socketRows.clear();
      laneReservations.clear();
      activeDrags.clear();
      invalidateCardMovement();
      pinnedCardIds.clear();
      pendingLayoutCards = undefined;
      initialSessionCamera = undefined;
      lastValidSessionCamera = undefined;
      restoreLateCard = undefined;
      pendingSavedAnchors = undefined;
      pendingAnchorOverlaps = undefined;
      panOrigin = undefined;
      queuedCameraActions.length = 0;
      stage?.destroy();
      tracePaint = undefined;
      stage = undefined;
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    if (localMode) window.addEventListener('pageshow', onPageShow);
    // Flush before the startup entry's non-capturing pagehide disposes the renderer.
    window.addEventListener('pagehide', onPageHide, true);
    if (failure && !localMode) failure.hidden = true;
    return true;
  } catch {
    canvasInput?.dispose();
    canvasInput = undefined;
    unbindToolbar?.();
    unobserveSelection?.();
    unbindMoveUndo?.();
    edgeNavigation?.dispose();
    edgeNavigation = undefined;
    bindingChooser?.destroy();
    portsControl?.remove();
    pageControls?.remove();
    pageButtons.length = 0;
    stage?.destroy();
    stage = undefined;
    if (failure) {
      if (localMode) failure.textContent = 'Local topology canvas could not be rendered.';
      failure.hidden = false;
    }
    return false;
  }
}

initializeTheme();

function setAccessibleMessage(message: string): void {
  if (!failure) return;
  failure.classList.remove('is-visually-hidden');
  failure.textContent = message;
  failure.hidden = false;
}

function installGraph(nextNodes: FixtureNode[], nextEdges: FixtureEdge[], generationActive: () => boolean): boolean {
  sceneGenerationActive = generationActive;
  if (pageDisposed) return false;
  nodes = nextNodes;
  edges = nextEdges;
  for (const node of nodes) nodeById.set(node.id, node);
  for (const edge of edges) rememberWire(edge);
  if (localMode) laneReservations.seed(edges, nodeById);
  const mounted = initialize();
  if (!mounted) return false;
  if (nodes.length) markPlacementDirty();
  function* initialRoutes(): IterableIterator<Curve[]> {
    for (const { curves } of wireGeometry.values()) yield curves;
  }
  // Synthetic Reset keeps its authored extents; local Reset uses live scene extents.
  if (!localFraming) authoredWorldBounds = graphBounds(nodes, initialRoutes());
  if (nodes.length === 0) setAccessibleMessage('No local or referenced nodes were found in the local configuration snapshot.');
  else if (failure) failure.hidden = true;
  return true;
}

let cancelPreviewDraw: (() => void) | undefined;
let resumePreviewDraw: (() => void) | undefined;
let cancelPreviewControls: (() => void) | undefined;
let resumePreviewControls: (() => void) | undefined;

/** Require real visible-sized draws and, for default framing, painted cards. */
function afterInitialTopologyDraw(drawn: () => void, restoredLayout: boolean): void {
  const initialStage = stage;
  const cards = cardLayer;
  const wires = wireLayer;
  let cardDrawn = false;
  let wireDrawn = false;
  const needsWire = edges.length > 0;
  let frame: number | undefined;
  const sample = document.createElement('canvas');
  sample.width = sample.height = 128;
  const sampler = sample.getContext('2d', { willReadFrequently: true });
  const visible = () => initialStage === stage && stageHost.isConnected && viewportWidth > 0 && viewportHeight > 0;

  function hasInk(layer: Konva.Layer | undefined) {
    const canvas = layer?.getNativeCanvasElement();
    if (!sampler || !canvas?.width || !canvas.height || !canvas.getClientRects().length) return false;
    // A Konva draw event does not prove any backing pixels changed. Sample a
    // bounded copy of the visible scene canvas, never the off-screen hit layer.
    sampler.clearRect(0, 0, sample.width, sample.height);
    sampler.drawImage(canvas, 0, 0, sample.width, sample.height);
    const pixels = sampler.getImageData(0, 0, sample.width, sample.height).data;
    for (let i = 3; i < pixels.length; i += 4) if (pixels[i]) return true;
    return false;
  }

  function detach() {
    cards?.off('.firstTopologyDraw');
    wires?.off('.firstTopologyDraw');
    if (frame !== undefined) window.cancelAnimationFrame(frame);
    frame = undefined;
    cancelPreviewDraw = undefined;
    resumePreviewDraw = undefined;
  }

  function present() {
    if (frame !== undefined || previewFrozen || pageDisposed || !cardDrawn || (needsWire && !wireDrawn) || !visible()) return;
    frame = window.requestAnimationFrame(() => {
      frame = undefined;
      if (previewFrozen || pageDisposed || !visible()) return;
      const cardInk = hasInk(cards);
      // A restored camera may intentionally point away from the first cards.
      if (!restoredLayout && !cardInk) return;
      // Both layer draw events preceded this presentation frame. Sampling their
      // actual canvases gives positive ink evidence, but downsampling can miss
      // even a painted thin wire. A usable card view must not wait for that sample.
      if (cardInk && (!needsWire || hasInk(wires))) performance.mark('topology:first-populated-draw');
      detach();
      performance.mark('topology:first-map-painted');
      drawn();
    });
  }

  cancelPreviewDraw = detach;
  resumePreviewDraw = present;
  cards?.on('draw.firstTopologyDraw', () => { if (visible()) { cardDrawn = true; present(); } });
  if (needsWire) wires?.on('draw.firstTopologyDraw', () => { if (visible()) { wireDrawn = true; present(); } });
}

function initialConnectedBounds(projected: { nodes: FixtureNode[]; edges: FixtureEdge[] }, localIds: ReadonlySet<string>, width: number, height: number) {
  const byId = new Map(projected.nodes.map((node) => [node.id, node]));
  // Measure real projected pairs, including the Bezier hull; don't run a
  // second layout or let the disconnected inventory dictate a tiny zoom.
  const pairBounds = new Map<string, { nodes: [FixtureNode, FixtureNode]; curves: Curve[][] }>();
  for (const edge of projected.edges) {
    const from = byId.get(edge.from.nodeId);
    const to = byId.get(edge.to.nodeId);
    if (!from || !to || from === to || (!localIds.has(from.id) && !localIds.has(to.id))) continue;
    const key = JSON.stringify([from.id, to.id].sort());
    let pair = pairBounds.get(key);
    if (!pair) { pair = { nodes: [from, to], curves: [] }; pairBounds.set(key, pair); }
    pair.curves.push(edgeCurves(edge, byId));
  }
  let best: ReturnType<typeof graphBounds>;
  let zoom = 0.35;
  for (const pair of pairBounds.values()) {
    const bounds = graphBounds(pair.nodes, pair.curves);
    if (!bounds) continue;
    const scale = fittedCameraScale(width, height, bounds.right - bounds.left, bounds.bottom - bounds.top);
    if (scale >= zoom && (!best || scale > zoom)) { best = bounds; zoom = scale; }
  }
  return best;
}

export async function createLocalRenderer(shell: TopologyStartupShell) {
  const generation = shell.generation;
  const active = () => !pageDisposed && generation === shell.generation;
  const [placement, projection, views] = await Promise.all([
    import('./local-placement'), import('./local-projection'), import('./local-enrichment-projection')
  ]);
  let reportProgress: ((refreshSummary?: boolean) => void) | undefined;
  let live: LocalEnrichmentProjection | undefined;
  let lastPatchedBatch: RemoteEnrichmentBatch<LocalGraph> | undefined;
  let paintConfirmed = false;
  const backupLifetime = new AbortController();
  const snapshotLayout = (): RememberedLayout => {
    const unmountedLayout = stage ? undefined : readSessionLayout(getSessionStorage);
    const camera = stage && viewportDrawable ? captureSessionCamera(panOrigin?.position ?? stage.position(), panOrigin?.scale ?? stage.scaleX(),
      { width: viewportWidth, height: viewportHeight }) : lastValidSessionCamera ?? unmountedLayout?.camera;
    const positions = mergeSessionCardPositions(nodeById, pinnedCardIds, pendingLayoutCards ?? unmountedLayout?.cards,
      (id, point) => activeDrags.get(id)?.origin ?? point);
    const cards = new Map<string, SessionCardPosition>();
    for (const [id, value] of positions) {
      const key = legacyLogicalKey(id);
      if (key) cards.set(key, value);
    }
    return { cards, ...(camera ? { camera } : {}) };
  };
  const progress: PreviewCallbacks['progress'] = (graph, batch) => {
        const { counts, finish, inventory, preview } = batch;
        if (active() && finish === 'complete' && !batch.paused) sessionLayoutWriter?.setDiscovering(false);
        const summaryBatch = { discoveries: [], results: [], paused: batch.paused, counts, inventory,
          ...(preview ? { preview } : {}), ...(finish ? { finish } : {}) };
        const wasPatched = batch === lastPatchedBatch;
        lastPatchedBatch = undefined;
        reportProgress = (refreshSummary = !wasPatched) => {
          if (!active()) return;
          if (summary && refreshSummary) summary.textContent = live?.summary(summaryBatch) ?? projection.localTopologyProgressSummary(graph, summaryBatch);
          // The coordinator owns the durable terminal no-map status. Attaching
          // after empty discovery may refresh the summary, not the waiting copy.
          if (finish && graph.nodes.size === 0) return;
          const qualification = inventory.state === 'pending' ? 'HTTP inventory pending'
            : inventory.state === 'limited' ? 'HTTP inventory limited' : inventory.state === 'failed' ? 'HTTP inventory failed' : '';
          shell.update({
            discovered: graph.nodes.size, shown: nodes.length, inspected: counts.read + counts.partial,
            pending: counts.pending, unsuccessful: counts.unsuccessful, noRoute: counts.noRoute,
            coverage: [inventory.coverage, qualification].filter(Boolean).join(' · '),
            state: !shell.releaseReason ? 'discovering' : nodes.length ? 'running' : 'waiting'
          });
          shell.setControls({ showAll: paintConfirmed && live?.shouldOfferShowAll() === true, arrange: paintConfirmed });
        };
        reportProgress();
  };
    let mountedGraph: LocalGraph | undefined;
    let revealRequested = false;
    let revealFrame: number | undefined;
    const scheduleReveal = () => {
      if (!live || !active() || previewFrozen || !revealRequested || revealFrame !== undefined) return;
      revealFrame = window.requestAnimationFrame(() => {
        revealFrame = undefined;
        if (!live || !active() || previewFrozen) return;
        const more = drainPendingPlacement(live);
        reportProgress?.();
        if (more) scheduleReveal();
      });
    };
    const stopReveal = shell.on('show-all-discovered', () => {
      if (!live || !active() || !paintConfirmed) return;
      revealRequested = true;
      live.revealAll();
      scheduleReveal();
    });
    let readyArrangePlan: ReadonlyMap<string, Point> | undefined;
    shell.setArrangePreflight(() => {
      readyArrangePlan = undefined;
      if (!mountedGraph || !active() || !paintConfirmed || pageDisposed || !stage || !localFraming || canvasGestureBusy()) return false;
      const current = new Map(nodes.map(({ id, x, y }) => [id, { x, y }]));
      const footprints = new Map(nodes.map(node => [node.id, { width: node.width, height: cardHeight(node) }]));
      const graph = mountedGraph;
      const plan = placement.arrangeDisplayedLocalGraph(graph, current, pinnedCardIds, footprints,
        { viewportWidth, viewportHeight }, pendingSavedAnchors?.());
      const moves = [...plan].some(([id, point]) => {
        const now = current.get(id);
        return !!now && arrangePositionChanged(now, point);
      });
      if (!moves) return false;
      readyArrangePlan = plan;
      return true;
    });
    const stopArrange = shell.on('arrange-by-connections', () => {
      const plan = readyArrangePlan;
      readyArrangePlan = undefined;
      if (!plan || !mountedGraph || !active() || !paintConfirmed || canvasGestureBusy()) return;
      arrangeScene(() => plan);
    });
    cancelPreviewControls = () => {
      if (revealFrame !== undefined) window.cancelAnimationFrame(revealFrame);
      revealFrame = undefined;
      stopReveal();
      stopArrange();
    };
    resumePreviewControls = scheduleReveal;
    const renderer: PreviewRenderer = {
      connected(graph) {
        const { width, height } = stageHost.getBoundingClientRect();
        return placement.hasReadableLocalConnection(graph, { width, height });
      },
      mount(graph, drawn) {
        mountedGraph = graph;
        const saved = localMode ? readSessionLayout(getSessionStorage) : undefined;
        pendingLayoutCards = saved?.cards;
        initialSessionCamera = saved?.camera;
        lastValidSessionCamera = saved?.camera;
        performance.mark('topology:first-layout-start');
        const { width, height } = stageHost.getBoundingClientRect();
        const membership = placement.selectLocalGraphMembership(graph);
        const visibleGraph = membership.deferred.size ? { ...graph, nodes: new Map([...graph.nodes].filter(([id]) => membership.shown.has(id))) } : graph;
        const positions = placement.placeLocalGraph(visibleGraph, { viewportWidth: width, viewportHeight: height });
        const first = projection.projectLocalGraph(visibleGraph, positions, undefined, height);
        let restoredCards = false;
        if (pendingLayoutCards?.size) {
          const pending = pendingLayoutCards;
          const heights = new Map<string, number>();
          if (membership.deferred.size) {
            const geometry = placement.indexLocalGraphGeometry(graph, height);
            for (const id of membership.deferred) {
              const cardId = projection.localCardId(id);
              const knownHeight = geometry.heightsByNode.get(id);
              if (pending.has(cardId) && knownHeight !== undefined) heights.set(cardId, knownHeight);
            }
          }
          const reservations = () => placement.pendingLocalCardReservations(pending, heights);
          pendingSavedAnchors = reservations;
          pendingAnchorOverlaps = (node, height) => {
            const expanded = { ...placement.localCardRectangle(node), height };
            for (const anchor of reservations()) if (placement.localCardRectanglesOverlap(expanded, anchor)) return true;
            return false;
          };
          restoredCards = placement.restoreInitialLocalCards(first.nodes, pending, pinnedCardIds, heights);
          restoreLateCard = (node) => {
            const saved = pending.get(node.id);
            pending.delete(node.id);
            const displaced = placement.restoreLateLocalCard(node, saved, occupiedCards(), pinnedCardIds, reservations(),
              id => nodeById.has(id) && !activeDrags.has(id));
            if (!displaced) return;
            for (const [id, point] of displaced) {
              const group = cardGroups.get(id)!;
              placeMovedCard(nodeById.get(id)!, group, point);
            }
            const affected = incidentMovementEdges(displaced.keys(), incidentEdges);
            settleSceneWires(affected);
            if (affected.size) wireLayer?.batchDraw();
          };
        }
        initialPreviewBounds = initialConnectedBounds(first, new Set([...visibleGraph.nodes.values()]
          .filter(({ origin }) => origin === 'local').map(({ id }) => projection.localCardId(id))), width, height);
        live = new views.LocalEnrichmentProjection(graph, first, {
          displayedNodeIds: membership.shown, deferredNodeIds: membership.deferred, viewportHeight: () => viewportHeight || height
        });
        sceneWirePairs = first.wirePairs;
        if (!installGraph(first.nodes, first.edges, active)) return false;
        if ((import.meta as ImportMeta & { env: { MODE: string } }).env.MODE === 'konva-preview-test') {
          const incident = new Set(first.edges.flatMap(edge => [edge.from.nodeId, edge.to.nodeId]));
          performance.mark('topology:initial-membership', { detail: { cards: first.nodes.length, wires: first.edges.length,
            unconnected: first.nodes.filter(card => !incident.has(card.id)).map(card => card.name) } });
        }
        performance.mark('topology:first-layout-end');
        afterInitialTopologyDraw(drawn, restoredCards || initialSessionCamera !== undefined);
        return true;
      },
      patch(batch) {
        if (live) {
          const cardCount = nodes.length;
          applyEnrichment(batch, live);
          if (nodes.length > cardCount) markPlacementDirty();
          lastPatchedBatch = batch;
        }
        scheduleReveal();
      }
    };
    return {
      renderer, progress,
      backup: {
        snapshot() { return { layout: snapshotLayout(), revision: 0, durable: false }; },
        async exportLayout() {
          const { signal } = backupLifetime;
          const { readExistingRememberedLayout } = await import('./remembered-map-store');
          return readExistingRememberedLayout(location.pathname, signal);
        },
        apply(): Promise<RememberedCommit> { return Promise.resolve({ status: 'obsolete' }); }
      },
      painted() { paintConfirmed = true; reportProgress?.(true); },
      setFrozen(frozen: boolean) {
        previewFrozen = frozen;
        refreshMoveUndo?.();
        if (frozen) cancelCanvasInput();
        if (!frozen) { resumePreviewDraw?.(); resumePreviewControls?.(); }
      },
      dispose() { pageDisposed = true; cancelCanvasInput(); invalidateCardMovement(); backupLifetime.abort(); sessionLayoutWriter?.dispose(); cancelPreviewDraw?.(); cancelPreviewControls?.(); }
    };
}

export function createRememberedLocalRenderer(shell: TopologyStartupShell, state: RememberedViewState,
  scan: Pick<RememberedScanEvidence, 'eligibility' | 'permit'>, takeEvidence: () => Iterable<RememberedOwnerEvidence>) {
  const generation = shell.generation;
  const active = () => !pageDisposed && generation === shell.generation;
  sessionLayoutWriter?.dispose();
  sessionLayoutWriter = undefined;
  rememberedState = state;
  rememberedScan = scan;
  const occupancy = rememberedOccupancy = new RememberedOccupancy();
  pendingAnchorOverlaps = (card, height) => occupancy.pendingOverlaps(card, height);
  let paintConfirmed = false;
  let frame: number | undefined;
  let last: RemoteEnrichmentBatch<LocalGraph> | undefined;
  let liveSummary = '';
  let graph: LocalGraph | undefined;
  let installed = false;
  let cleared = false;
  let mutation = false;
  // Keep the live canvas interactive while reading the baseline. The view
  // state keeps operator edits apart from provisional positions and framing.
  guardedMapEdit = () => mutation;
  let ordinal = 0;
  let historyCount = 0;
  let historicalWires = 0;
  const historyIds = new Set<string>();
  const worldViewport = () => {
    const { width, height } = stageHost.getBoundingClientRect();
    const scale = stage?.scaleX() ?? initialSessionCamera?.scale ?? 1;
    return { scale, width, height, x: stage ? -stage.x() / scale : (initialSessionCamera?.cx ?? width / 2) - width / 2 / scale,
      y: stage ? -stage.y() / scale : (initialSessionCamera?.cy ?? height / 2) - height / 2 / scale };
  };
  let priorityViewport: ReturnType<typeof worldViewport> | undefined;
  const near = ({ x, y }: Point) => {
    const view = priorityViewport ??= worldViewport();
    return x + 218 >= view.x && y + 420 >= view.y && x <= view.x + view.width / view.scale && y <= view.y + view.height / view.scale;
  };
  const project = new RememberedProjection(state, near);
  let gridOrigin: Point | undefined;
  // The placement index retains drag origins until drop. Additionally protect
  // the currently displayed footprints when asynchronous enrichment adds a card.
  const clearForPlacement = (card: FixtureNode, point: Point, gap = 28) => {
    if (!occupancy.clear(card, point, gap)) return false;
    if (!activeDrags.size) return true;
    const box = { ...rememberedPlacement.localCardRectangle(card), x: point.x - gap, y: point.y - gap,
      width: card.width + 2 * gap, height: cardHeight(card) + 2 * gap };
    for (const id of activeDrags.keys()) {
      const moving = nodeById.get(id);
      if (moving && rememberedPlacement.localCardRectanglesOverlap(box, rememberedPlacement.localCardRectangle(moving))) return false;
    }
    return true;
  };
  const fallback = (key: string, card: FixtureNode): Point => {
    const neighbor = project.neighbor(key, nodeById);
    if (neighbor) {
      const { anchor, side } = neighbor;
      for (const direction of [side, -side]) {
        const x = direction > 0 ? anchor.x + anchor.width + 150 : anchor.x - card.width - 150;
        for (const row of [0, 1, -1, 2, -2]) {
          const point = { x, y: anchor.y + row * (cardHeight(card) + 28) };
          if (clearForPlacement(card, point)) { occupancy.update({ ...card, ...point }); return point; }
        }
      }
    }
    gridOrigin ??= { x: 0, y: installed ? occupancy.bottom + 180 : 0 };
    for (let attempt = 0; attempt < 96; attempt++) {
      const slot = ordinal++;
      const point = { x: gridOrigin.x + slot % 4 * (card.width + 150), y: gridOrigin.y + Math.floor(slot / 4) * 560 };
      if (clearForPlacement(card, point)) { occupancy.update({ ...card, ...point }); return point; }
    }
    let bottom = occupancy.bottomIncludingPins;
    for (const id of activeDrags.keys()) {
      const moving = nodeById.get(id);
      if (moving) bottom = Math.max(bottom, moving.y + cardHeight(moving));
    }
    const point = { x: 0, y: bottom + 180 };
    occupancy.update({ ...card, ...point });
    return point;
  };
  const placeAfterMount = (key: string, card: FixtureNode, preferred?: Point, pinned?: boolean): Point => {
    if (preferred && (pinned || clearForPlacement(card, preferred, 0))) {
      occupancy.update({ ...card, ...preferred });
      return preferred;
    }
    return fallback(key, card);
  };
  const placeFirst = (key: string, card: FixtureNode, preferred?: Point): Point => preferred ?? fallback(key, card);
  const pendingGeometry = () => {
    const pending = new Map<string, SessionCardPosition>();
    const heights = new Map<string, number>();
    for (const [key, position] of state.pending) {
      const id = rememberedCardId(key);
      pending.set(id, position);
      if (position.pinned) heights.set(id, REMEMBERED_PIN_RESERVE_HEIGHT);
    }
    return { pending, heights };
  };
  const controls = document.createElement('div');
  controls.className = 'canvas-saved-map-controls';
  controls.hidden = true;
  const message = document.createElement('p');
  message.setAttribute('role', 'status');
  const legend = document.createElement('p');
  legend.textContent = 'Dashed blue action calls and teal event deliveries are last-known configured connections, not live activity.';
  legend.hidden = true;
  const clear = document.createElement('button');
  clear.type = 'button';
  clear.textContent = 'Clear device map';
  const viewCounts = document.createElement('p');
  controls.append(viewCounts, legend, message, clear);
  document.querySelector('.experiment-header')?.append(controls);
  const dialog = document.createElement('dialog');
  dialog.dataset.rememberedConfirmation = '';
  const prompt = document.createElement('p');
  prompt.id = 'remembered-confirmation-text';
  dialog.setAttribute('aria-labelledby', prompt.id);
  const cancel = document.createElement('button');
  cancel.type = 'button'; cancel.textContent = 'Cancel'; cancel.autofocus = true;
  const confirm = document.createElement('button');
  confirm.type = 'button';
  dialog.append(prompt, cancel, confirm);
  document.body.append(dialog);
  cancel.addEventListener('click', () => dialog.close());
  let confirmAction: (() => Promise<void>) | undefined;
  let actionMessage = '';
  confirm.addEventListener('click', () => {
    if (!confirmAction || !active() || previewFrozen || state.loading || canvasGestureBusy() || mutation) return;
    const run = confirmAction;
    dialog.close();
    mutation = true;
    void run().finally(() => { mutation = false; report(); });
  });
  const ask = (copy: string, label: string, act: () => Promise<void>) => {
    if (!active() || previewFrozen || state.loading || mutation || canvasGestureBusy() || dialog.open) return;
    confirmAction = act;
    prompt.textContent = copy;
    confirm.textContent = label;
    dialog.showModal();
    cancel.focus();
  };
  clear.addEventListener('click', () => {
    if (!state.canWrite || cleared) return;
    ask('Clear this topology page’s saved cards, wires, layout, pins and camera from this browser profile? Export the layout first if you might need it. No Nodel nodes or configuration will be changed.',
      'Clear device map', async () => {
        const result = await state.clear();
        if (!active()) return;
        if (result.status === 'committed') {
          invalidateCardMovement();
          cleared = true;
          project.clearHistory();
          occupancy.syncPendingPins(state.pending);
          drain();
          for (const id of [...historyIds]) removeSceneCard(id);
          historyIds.clear(); historyCount = 0;
          // Keep the live view usable, but do not repopulate disk in this generation.
          actionMessage = 'Device map cleared. New work in this open view is not saved; reload to start a new saved map.';
        } else actionMessage = 'The device map was not cleared.';
      });
  });
  requestForget = (node) => {
    if (!canForgetCard(node) || cleared) return;
    const { logicalKey: key, id, name } = node;
    if (!key) return;
    ask(`Remove ${name} from this browser’s saved map, including its pin, position and incident saved wires? This is local only — it does not delete the Nodel node.`,
      'Remove from saved map', async () => {
        const permit = scan.permit(key);
        if (!permit || nodeById.get(id) !== node || !canForgetCard(node)) { actionMessage = 'Removal is no longer available.'; return; }
        const result = await state.forget(permit);
        if (!active()) return;
        if (result.status !== 'committed') { actionMessage = 'The card was not removed.'; return; }
        project.forget(key);
        drain();
        removeSceneCard(id);
        if (historyIds.delete(id)) historyCount--;
        bindingChooser?.refresh();
        cardLayer?.batchDraw();
        actionMessage = `${name} removed from the saved map.`;
        stageHost.focus({ preventScroll: true });
      });
  };

  function report() {
    if (!active()) return;
    const saved = state.message;
    controls.hidden = !installed && !saved && !state.canWrite;
    clear.hidden = !state.canWrite || state.loading || cleared;
    legend.hidden = !historicalWires;
    const text = [actionMessage, saved, installed && state.loading ? 'Layout edits will be saved after the saved layout is checked.' : ''].filter(Boolean).join(' ');
    if (message.textContent !== text) message.textContent = text;
    message.hidden = !text;
    const counts = last?.counts, inventory = last?.inventory;
    const discovered = graph?.nodes.size ?? 0;
    const countLabel = `${nodes.length - historyCount} current / ${historyCount} last-known cards · ${edgeById.size - historicalWires} current / ${historicalWires} last-known wires`;
    if (viewCounts.textContent !== countLabel) viewCounts.textContent = countLabel;
    if (summary && (installed || last)) {
      const parts = [`${discovered} discovered`, `${nodes.length} shown`, `${nodes.length - historyCount} live cards`, `${historyCount} last-known cards`,
        `${edgeById.size - historicalWires} live wires`, `${historicalWires} last-known wires`];
      if (project.deferredCount) parts.push(`${project.deferredCount} deferred`);
      if (graph?.incompleteAssignments) parts.push(`${graph.incompleteAssignments} incomplete assignments`);
      if (graph?.conflicts.length) parts.push(`${graph.conflicts.length} conflicts`);
      parts.push(liveSummary ? `Live discovery: ${liveSummary}` : 'Live discovery: checking');
      const next = parts.join(' · ');
      if (summary.textContent !== next) summary.textContent = next;
    }
    if (installed || !last?.finish || discovered) shell.update({ discovered, shown: nodes.length, inspected: (counts?.read ?? 0) + (counts?.partial ?? 0),
      pending: counts?.pending ?? 0, unsuccessful: counts?.unsuccessful ?? 0, noRoute: counts?.noRoute ?? 0,
      coverage: inventory ? `${inventory.coverage}${inventory.state === 'complete' ? '' : ` · HTTP inventory ${inventory.state}`}` : REMEMBERED_EVIDENCE_SCOPE,
      state: !shell.releaseReason ? 'discovering' : installed ? 'running' : 'waiting' });
    shell.setControls({ showAll: paintConfirmed && project.deferredCount > 0, arrange: paintConfirmed && nodes.length > 0 });
  }

  function prepareCard(card: FixtureNode) {
    if (!card.logicalKey) return;
    const saved = state.pending.get(card.logicalKey);
    if (saved?.pinned) pinnedCardIds.add(card.id);
    if (card.lastSeenAt !== undefined) { historyIds.add(card.id); historyCount++; }
    saveCardPosition(card);
  }

  function drain(cardLimit = 8, wireLimit = 32) {
    if (!installed || !active() || previewFrozen) return;
    priorityViewport = undefined;
    project.finishHistory();
    const { cards, wires } = project.take(viewportHeight, placeAfterMount, cardLimit, wireLimit);
    if (!cards.length && !wires.length) return;
    const dirty = new Set<string>();
    const added: FixtureEdge[] = [];
    let traceDirty = false;
    const traceTarget = trace.target;
    for (const { id, edge } of wires) {
      const before = edgeById.get(id);
      if (before?.historical) historicalWires--;
      if (edge?.historical) historicalWires++;
      if (trace.edgeIds.has(id) || (traceTarget && ('edgeId' in traceTarget ? traceTarget.edgeId === id : [before, edge].some(row =>
        row && [row.from, row.to].some(endpoint => sameSocket(traceTarget.port, endpoint)))))) traceDirty = true;
      if (before && edge && sameSocket(before.from, edge.from) && sameSocket(before.to, edge.to)) {
        before.historical = edge.historical === true;
        if (edge.bindingAlias && before.bindingAlias !== edge.bindingAlias) {
          before.bindingAlias = edge.bindingAlias;
          wireShapes.get(id)?.setAttr('bindingAlias', edge.bindingAlias);
        }
        wireShapes.get(id)?.setAttr('historical', before.historical);
        continue;
      }
      if (before) removeSceneWire(before, dirty);
      if (edge) { added.push(edge); rememberWire(edge); sceneWirePairs?.add(edge); dirty.add(id); }
    }
    for (const card of cards) {
      const before = nodeById.get(card.id);
      if (!before) {
        prepareCard(card);
        nodes.push(card); nodeById.set(card.id, card); addCardShape(card);
        continue;
      }
      if (card.lastSeenAt === undefined) {
        delete before.lastSeenAt;
        if (historyIds.delete(card.id)) historyCount--;
      } else before.lastSeenAt = card.lastSeenAt;
      for (const id of patchCard({ id: card.id, name: card.name, statusKind: card.statusKind!, displayStatus: card.displayStatus!,
        displayQualifier: card.displayQualifier ?? '', origin: card.origin!, hostKind: card.hostKind!, hostDescription: card.hostDescription!,
        ...(card.tooltip === undefined ? {} : { tooltip: card.tooltip }), localPathName: card.localPathName, ports: card.ports }, true)) dirty.add(id);
      syncSavedCard(before);
    }
    for (const id of sceneWirePairs?.update(dirty, nodeById) ?? []) dirty.add(id);
    settleSceneWires(dirty);
    for (const edge of added) wireLayer?.add(makeWire(edge));
    if (added.length) tracePaint?.moveToTop();
    if (traceDirty && traceTarget) {
      const target = 'edgeId' in traceTarget ? edgeById.has(traceTarget.edgeId) : portLabels.get(traceTarget.port.nodeId)?.has(traceTarget.port.portId);
      setTrace(target ? traceTarget : undefined);
      // A retarget may preserve the selected binding ID but move its socket.
      if (target && 'edgeId' in traceTarget) {
        const edge = edgeById.get(traceTarget.edgeId)!;
        const changes = new Map<string, string[]>();
        for (const { nodeId, portId } of [edge.from, edge.to]) {
          const moved = nodeById.get(nodeId)?.footprint?.reveal(portId);
          if (moved?.length) changes.set(nodeId, [...(changes.get(nodeId) ?? []), ...moved]);
        }
        if (changes.size) updatePortWindows(changes, false);
      }
    }
    if (wires.length || dirty.size) wireLayer?.batchDraw();
    cardLayer?.batchDraw();
    if (selectedNode) syncPortsControl();
    bindingChooser?.refresh();
  }

  const schedule = () => {
    if (!installed || !active() || previewFrozen || frame !== undefined || !project.pending) return;
    frame = window.requestAnimationFrame(() => {
      frame = undefined;
      drain(); report(); schedule();
    });
  };
  const refreshHistory = () => {
    for (const id of historyIds) syncSavedCard(nodeById.get(id)!);
    if (historyIds.size) { bindingChooser?.refresh(); refreshActiveCardDescription(); cardLayer?.batchDraw(); }
  };
  const syncPendingPins = () => occupancy.syncPendingPins(state.pending);
  state.onLayoutLoaded((mountedPins, previousPin) => {
    // This is baseline reconciliation, not an operator layout edit; do not
    // move mounted cards, touch camera state, or enqueue a layout write.
    if (mountedPins.size) for (const { id, logicalKey } of nodes) {
      const pinned = logicalKey && mountedPins.get(logicalKey);
      if (pinned === true) pinnedCardIds.add(id); else if (pinned === false) pinnedCardIds.delete(id);
    }
    syncPendingPins();
    reconcileUndoPins(previousPin);
  });
  syncPendingPins();
  state.onChange(() => {
    if (state.conflicted) invalidateCardMovement();
    if (active() && !previewFrozen) { report(); refreshHistory(); }
  });

  function mount(drawn: () => void, cached: boolean, initialBounds?: ReturnType<typeof graphBounds>) {
    const { height } = stageHost.getBoundingClientRect();
    // take() queues an incident wire only once both endpoint cards are in the
    // scene. Paint the ready viewport wires with those first cached cards;
    // disconnected/offscreen fallback still releases without waiting for ink.
    // A large unwired inventory need not create hundreds of Konva groups and
    // hit canvases before displaying anything. The projection retains the full
    // membership and its deterministic positions for subsequent frame drains.
    // Restore and connected-pair framing still operate on their entire cut.
    const batchInventory = !cached && !state.loading && !state.pending.size && !initialSessionCamera &&
      !graph?.connections.size && (graph?.nodes.size ?? 0) > 40;
    const place = cached ? placeAfterMount : placeFirst;
    const start = project.take(height, place, cached ? 8 : batchInventory ? 16 : Number.MAX_SAFE_INTEGER, cached ? 32 : Number.MAX_SAFE_INTEGER, !cached);
    const first = start.cards.length ? start : project.take(height, place, 8, 0);
    sceneWirePairs = new LocalWirePairs();
    const initialEdges = first.wires.flatMap(({ edge }) => edge ? [edge] : []);
    for (const edge of initialEdges) { sceneWirePairs.add(edge); if (edge.historical) historicalWires++; }
    sceneWirePairs.update(initialEdges.map(({ id }) => id), new Map(first.cards.map(card => [card.id, card])));
    initialPreviewBounds = initialBounds;
    const restored = initialSessionCamera !== undefined || first.cards.some(card => !!card.logicalKey && state.pending.has(card.logicalKey));
    if (!cached && state.pending.size) {
      const { pending, heights } = pendingGeometry();
      rememberedPlacement.restoreInitialLocalCards([...first.cards], pending, pinnedCardIds, heights);
    }
    for (const card of first.cards) prepareCard(card);
    if (!installGraph([...first.cards], initialEdges, active)) return false;
    installed = true;
    if ((import.meta as ImportMeta & { env: { MODE: string } }).env.MODE === 'konva-preview-test') {
      const incident = new Set(initialEdges.flatMap(edge => [edge.from.nodeId, edge.to.nodeId]));
      performance.mark('topology:initial-membership', { detail: { cards: first.cards.length, wires: initialEdges.length,
        unconnected: first.cards.filter(card => !incident.has(card.id)).map(card => card.name) } });
    }
    performance.mark('topology:first-layout-end');
    afterInitialTopologyDraw(drawn, restored);
    // painted() starts the next drain after the first batch is actually visible.
    return true;
  }

  const renderer: RememberedPreviewRenderer = {
    connected(liveGraph) {
      const { width, height } = stageHost.getBoundingClientRect();
      return rememberedPlacement.hasReadableLocalConnection(liveGraph, { width, height });
    },
    mountLive(liveGraph, drawn, cache) {
      graph = liveGraph;
      performance.mark('topology:first-layout-start');
      initialSessionCamera = state.camera ?? cache?.layout?.camera;
      priorityViewport = undefined;
      const { width, height } = stageHost.getBoundingClientRect();
      const initial = rememberedPlacement.placeInitialLocalGraph(liveGraph, { width, height });
      project.attach(liveGraph, takeEvidence(), Date.now(), initial.positions);
      const bounds = initial.initialGroup?.bounds;
      const success = mount(drawn, false, bounds ? { left: bounds.x, top: bounds.y, right: bounds.x + bounds.width, bottom: bounds.y + bounds.height } : undefined);
      if (success && cache?.observations) renderer.addHistory({ observations: cache.observations });
      return success;
    },
    mountCached(cache, drawn) {
      performance.mark('topology:first-layout-start');
      initialSessionCamera = cache.layout?.camera;
      priorityViewport = undefined;
      project.observeFirstHistory(cache.observations, 8);
      return mount(drawn, true);
    },
    catchUp(liveGraph) {
      graph = liveGraph;
      priorityViewport = undefined;
      project.attach(liveGraph, takeEvidence(), Date.now());
      if (paintConfirmed) schedule();
    },
    addHistory({ observations }) {
      priorityViewport = undefined;
      if (observations && !cleared) project.observeHistory(observations);
      schedule();
    },
    patch(batch) {
      priorityViewport = undefined;
      project.patch(batch, Date.now());
      if (paintConfirmed) schedule();
    }
  };
  const stopReveal = shell.on('show-all-discovered', () => { if (paintConfirmed && active()) { project.revealAll(); schedule(); } });
  let plan: ReadonlyMap<string, Point> | undefined;
  shell.setArrangePreflight(() => {
    plan = undefined;
    if (!installed || !active() || !paintConfirmed || canvasGestureBusy() || guardedMapEdit?.() || project.pending) return false;
    const positions = new Map(nodes.map(({ id, x, y }) => [id, { x, y }]));
    const footprints = new Map(nodes.map(node => [node.id, { width: node.width, height: cardHeight(node) }]));
    const { pending, heights } = pendingGeometry();
    const next = rememberedPlacement.arrangeDisplayedLocalGraph(project.arrangementGraph(), positions, pinnedCardIds, footprints,
      { viewportWidth, viewportHeight }, rememberedPlacement.pendingLocalCardReservations(pending, heights));
    if (![...next].some(([id, point]) => arrangePositionChanged(positions.get(id)!, point))) return false;
    plan = next;
    return true;
  });
  const stopArrange = shell.on('arrange-by-connections', () => {
    const next = plan; plan = undefined;
    if (next && active() && !previewFrozen) arrangeScene(() => next);
  });

  return {
    renderer,
    progress(accepted: LocalGraph, batch: RemoteEnrichmentBatch<LocalGraph>) {
      const settledBefore = !!last?.finish && !last.paused;
      last = batch;
      graph = accepted;
      // The accepted live graph, not the overlay, owns diagnostics. Compute
      // its tally once per scheduler publication rather than per scene drain.
      liveSummary = localTopologyProgressSummary(accepted, batch);
      if (settledBefore !== (!!batch.finish && !batch.paused)) refreshHistory();
      report();
    },
    painted() { paintConfirmed = true; if (!cleared && state.camera === undefined) saveCamera(false); report(); schedule(); },
    setFrozen(frozen: boolean) {
      previewFrozen = frozen;
      refreshMoveUndo?.();
      state.setFrozen(frozen);
      if (frozen) { cancelCanvasInput(); if (dialog.open) dialog.close(); }
      else { resumePreviewDraw?.(); refreshHistory(); schedule(); report(); }
    },
    dispose() {
      pageDisposed = true;
      cancelCanvasInput();
      invalidateCardMovement();
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      state.dispose(); stopReveal(); stopArrange(); cancelPreviewDraw?.(); controls.remove(); dialog.remove();
    },
    backup: {
      snapshot() { return { layout: state.snapshot(), revision: state.version, durable: !state.loading && state.canImport && !cleared }; },
      async apply(expected: number, layout: RememberedLayout): Promise<RememberedCommit> {
        if (!active() || state.loading || mutation || cleared || previewFrozen || canvasGestureBusy()) return { status: 'obsolete' };
        mutation = true;
        try {
          const result = await state.apply(expected, layout);
          if (result.status !== 'committed' || !active()) return result;
          invalidateCardMovement();
          syncPendingPins();
          const dirty = new Set<string>();
          for (const [key, position] of layout.cards) {
            const id = rememberedCardId(key), card = nodeById.get(id), group = cardGroups.get(id);
            if (!card || !group) continue;
            Object.assign(card, { x: position.x, y: position.y }); group.position(position);
            if (position.pinned) pinnedCardIds.add(id); else pinnedCardIds.delete(id);
            localFraming?.updateCard(card);
            syncEdgeCardGeometry(card);
            for (const wire of incidentEdges.get(id) ?? []) dirty.add(wire);
          }
          const camera = layout.camera;
          if (camera && stage && viewportDrawable) {
            const position = sessionCameraPosition(camera, { width: viewportWidth, height: viewportHeight });
            if (position) { stage.scale({ x: camera.scale, y: camera.scale }); stage.position(position); syncEdgeCamera(); }
          } else if (camera) initialSessionCamera = camera;
          settleSceneWires(dirty); stage?.batchDraw();
          return result;
        } finally { mutation = false; }
      }
    }
  };
}

export function mountSynthetic(active = () => true) {
  const fixture = createFixture(nodeCount);
  return installGraph(fixture.nodes, fixture.edges, active);
}
