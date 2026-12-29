import Konva from 'konva';
import { getStoredTheme, getSystemThemeMediaQuery, isNodelTheme, storeTheme, THEME_STORAGE_KEY, type NodelTheme } from '../../theme/theme';
import {
  CARD_HEADER_HEIGHT, OVERFLOW_RAIL_HEIGHT, OVERFLOW_ROLE_HIT_HEIGHT, OVERFLOW_SOCKET_RADIUS, PORT_ROW_HEIGHT, cardHeight, type curveArrow, hasRouteSocket, overflowSocketOffset, portRowCenter,
  portPoint, type Curve, type FixtureEdge, type FixtureNode, type Point, type PortSide
} from './fixture';
import { buildLocalGraph, type LocalGraph } from './local-graph';
import { createHostImageCache } from './host-image-cache';
import type { PreviewCallbacks, PreviewRefreshMount, PreviewRenderer, RememberedPreviewRenderer } from './preview-coordinator';
import type { StagedLayoutResult, TopologyStartupShell } from './startup-shell';
import type { LocalCardPatch, LocalEnrichmentProjection } from './local-enrichment-projection';
import type { RemoteEnrichmentBatch } from './remote-enrichment';
import { sceneCountsEvent, splitSceneCount, type SceneCounts } from './scene-counts';
import { fittedCameraScale, graphBounds, sameSocket, traceChanges, traceConnections, traceWireSet, type Selection, type SocketId, type Trace, type TraceTarget } from './camera-selection';
import { exceededPointerSlop, hitsSocket, SocketGesture, socketHitRadius } from './socket-gesture';
import { cardsIntersecting, handleSelectionKey, normalizedRect, screenRectToWorld, SelectionController, type Rect } from './selection-controller';
import { bindSelectionToolbar, createMarquee, createSelectionOutline, findSelectionToolbarElements,
  renderRemovalReview, renderSavedSelection, renderSelectionToolbar } from './selection-renderer';
import { clampMovementDelta, incidentMovementEdges, movementRange, type BeginSelectionMove, type CompletedCardMovement, type MovedCardPosition, type SelectionMoveSession } from './selection-move';
import { AlignmentGuideIndex, resolveAlignmentGuides, type AlignmentHints, type AlignmentRect } from './alignment-guides';
import { createAlignmentOverlay, type GuideInk } from './alignment-overlay';
import { createAreaController } from './area-controller';
import type { LayoutArea } from './layout-area';
import { bindMoveUndo, isMoveUndoShortcut } from './move-undo';
import { TopologyLayer } from './topology-layer';
import { LocalFraming } from './local-framing';
import { localNodePath } from '../../utils/urls';
import { isUsableNodeName } from '../../utils/node-name';
import { networkNodeSearchHref } from '../../navigation/node-links';
import { renderedWire, type RenderedWire } from './rendered-wire';
import { WirePicking, WIRE_HIT_WIDTH } from './wire-picking';
import { rectsTouch } from './spatial-index';
import { MAX_PHYSICAL_PORT_ROWS, MAX_PORT_ROWS, OVERFLOW_DIRECTIONS, PORT_SIDES, canExpandFootprint, footprintHeight, type CardFootprint, type FootprintPreference, type OverflowDirection, type TakeoffRole, validateCustomRows } from './card-footprint';
import { getFootprintPreferences, readablePortsEnabled } from './footprint-preferences';
import { readLayoutPolicy, saveLayoutPolicy } from './layout-policy';
import { AdaptiveLabelBands, adaptiveWireOpacity, approximateLabelBarWidth, cardEdgeColor, cardStrokeWidth, detailBand, gridDotOpacity, insetCardStroke, overflowControlsVisible, overviewStripHeight, readViewPreferences, saveViewPreferences, selectedWireIds, type CardEdgeRgb, type LabelTreatment, type NodeDetail, type WireVisibility } from './view-preferences';
import { portLabelBounds, portLabelLayouts } from './port-label-layout';
import { directCurves, type DirectStyle } from './direct-wires';
import { inspectionPan } from './inspection-camera';
import { assignmentDiagnosticKey, type OwnerDiagnostics, type TopologyDiagnostics, type WiringSample } from './topology-diagnostics';
import { bindingRuntimeFault, hostPresentation, inspectionPresentation, mapKeyCopy, mapKeyGroups, presencePresentation, socketPresentation, wireColourRole, wireOpacity, wirePaintPattern, wirePresentationKey, wireStates, wireVisualKey, type MapKeySample } from './topology-presentation';
import { mountMapKey, type MapKeyController } from './map-key-controller';
import { positionCanvasPopover } from './canvas-toolbar';

import { BindingChooser, bindingChoices, bindingEndpointMatches, bindingIdentity, currentBinding, type ChooserContext, type FootprintResizeRequest } from './binding-chooser';
import { PORT_WHEEL_BURST_QUIET_MS, portWheelStep, type PortWindowMode } from './port-wheel';
import { EdgeNavigation } from './edge-navigation';
import { localTopologyProgressSummary } from './local-projection';
import { rememberedCardId, REMEMBERED_PIN_RESERVE_HEIGHT, RememberedOccupancy, RememberedProjection, type RememberedRefreshCut } from './remembered-projection';
import type { RememberedViewState } from './remembered-view-state';
import { REMEMBERED_EVIDENCE_SCOPE, type RememberedOwnerEvidence, type RememberedScanEvidence } from './remembered-map-evidence';
import type { SavedRemovalScan } from './topology-refresh';
import { legacyLogicalKey, sameRememberedRow,
  type RememberedLayout, type RememberedLayoutDelta, type RememberedSize } from './remembered-map-model';
import { fitsRememberedEditJournal } from './remembered-edit-journal';
import type { RememberedCommit } from './remembered-map-store';
import type { LocalCardRectangle } from './local-placement';
import * as rememberedPlacement from './local-placement';
import { arrangePositionChanged } from './arrange-position';
import { captureLayoutCard, layoutRestoreClear, proposeSceneArrangementProgressive, type ArrangementSnapshot, type LayoutCommandResult, type LayoutPolicy, type LayoutProposal, type LayoutReplayCard } from './layout-proposal';
import {
  captureSessionCamera, mergeSessionCardPositions, readSessionLayout, sessionCameraPosition,
  isSafeLayoutPoint, saveSessionLayout, SESSION_LAYOUT_MIN_SCALE, SESSION_LAYOUT_WORLD_LIMIT, SessionLayoutWriter, writeSessionLayout,
  type SessionCamera, type SessionCardPosition
} from './session-layout';

declare const __KONVA_PORT_WINDOW_MODE__: PortWindowMode;

/** Owns one scene; creating the renderer does not attach DOM or listeners. */
export function createCanvasRenderer(root: HTMLElement, options?: { localMode?: boolean; hosted?: boolean; healthChecksEnabled?: boolean }) {
const document = root.ownerDocument;
const window = document.defaultView ?? globalThis.window;
const storagePathname = window.location.pathname;
const ownsStoragePath = () => window.location.pathname === storagePathname;
  const hosted = options?.hosted ?? root !== document.documentElement;
  const healthChecksEnabled = options?.healthChecksEnabled ?? true;
const legacyPageLifecycle = !hosted && root === document.documentElement;
const rendererEvents = new AbortController();
const host = root.matches('#diagram') ? root : root.querySelector<HTMLElement>('#diagram');
const failure = host?.querySelector<HTMLElement>('.canvas-failure');
const summary = root.querySelector<HTMLElement>('[data-fixture-summary]');
const query = hosted ? new URLSearchParams() : new URLSearchParams(window.location.search);
let currentLayoutPolicy: LayoutPolicy;
let directStyle: DirectStyle = 'curved';
let connectionFocusCards = new Set<string>();
let directNeighbours = new Set<string>();
const portWindowMode = typeof __KONVA_PORT_WINDOW_MODE__ === 'undefined' ? 'chooser' : __KONVA_PORT_WINDOW_MODE__;
const localMode = options?.localMode ?? (!hosted && (document.documentElement.dataset.topologyRealMode === 'true' || query.get('source') === 'local'));
const stageHost = document.createElement('div');
stageHost.className = 'canvas-stage';
stageHost.tabIndex = 0;
stageHost.setAttribute('role', 'img');
const diagramLabel = localMode ? 'Topology diagram. Arrow keys select a card; [ and ] inspect its port names; Space traces the inspected port; Enter opens the selected node in a new tab; P opens ports and bindings.' : 'Room network diagram.';
stageHost.setAttribute('aria-label', diagramLabel);
let colors: ReturnType<typeof readColors>;
const localFraming = localMode ? new LocalFraming() : undefined;
const wirePicking = new WirePicking();
let previewFrozen = false;
let pageDisposed = false;
let mapKeyController: MapKeyController | undefined;
let mapKeyDescriptionSequence = 0;
if (localMode) {
  const mapKey = createMapKey(document);
  mapKeyController = mountMapKey(root, mapKey.panel, mapKey.refresh);
}
// The topology session installs these when its diagnostics view is bound.
// Leaving them unset keeps synthetic and pre-diagnostics rendering unchanged.
let diagnostics: TopologyDiagnostics | undefined;
let unsubscribeDiagnostics: (() => void) | undefined;
const diagnosticCards = new Map<string, FixtureNode>();
const diagnosticWires = new Map<string, Map<string, Set<string>>>();
const edgeDiagnosticKeys = new WeakMap<FixtureEdge, { ownerKey: string; assignment: string }>();
const diagnosticSamples = new WeakMap<readonly WiringSample[], { byAssignment: ReadonlyMap<string, WiringSample>; faults: ReadonlySet<string> }>();
const paintedDiagnostics = new Map<string, { presence: OwnerDiagnostics['presence']; confirmed: boolean; faults: ReadonlySet<string>; wireStates: ReadonlyMap<string, string> }>();
const diagnosticChanges = new Set<string>();
const diagnosticRailChanges = new Set<string>();
let diagnosticsQueued = false;
let hostSuspended = false;
let viewFrozen = false;
let legacyVisibilitySuspended = false;
let attached = false;
let startupShell: TopologyStartupShell | undefined;
const layoutShell = () => legacyPageLifecycle ? window.topologyStartupShell : startupShell;
let destroyStage: (() => void) | undefined;
let disposeView: (() => void) | undefined;
let freezeView: ((frozen: boolean) => void) | undefined;
let resizeObserver: ResizeObserver | undefined;
let dismissViewPopover: (() => void) | undefined;
const frozenPublications: Array<() => void> = [];

function deferWhileFrozen(publish: () => void): boolean {
  if (!previewFrozen) return false;
  frozenPublications.push(publish);
  return true;
}

function attachStageHost(): void {
  if (attached || pageDisposed) return;
  attached = true;
  host?.append(stageHost);
  colors = readColors();
  mapKeyController?.refresh();
  currentLayoutPolicy = readLayoutPolicy();
  initializeTheme();
  if (!hosted) standalone = api;
  if (legacyPageLifecycle) {
    // Direct/default adapters have no external preview owner. The actual
    // standalone entry supplies its explicit root and lifecycle instead.
    document.addEventListener('visibilitychange', onVisibilityChange, { signal: rendererEvents.signal });
    window.addEventListener('pageshow', onPageShow, { signal: rendererEvents.signal });
    // Flush before the standalone entry disposes its other owners.
    window.addEventListener('pagehide', onPageHide, { capture: true, signal: rendererEvents.signal });
  }
}
let nodes: FixtureNode[] = [];
let edges: FixtureEdge[] = [];
const nodeById = new Map<string, FixtureNode>();
const edgeById = new Map<string, FixtureEdge>();
const historyIds = new Set<string>();
let historicalWires = 0;
const wireShapes = new Map<string, Konva.Shape>();
const incidentEdges = new Map<string, Set<string>>();
const portIncidentEdges = new Map<string, Map<string, Set<string>>>();
const portLabels = new Map<string, Map<string, string>>();
const wireGeometry = new Map<string, RenderedWire>();
let movementHintEpoch = Symbol();
let routeDrawnAt: number | null = null;
let routeRevision = 0;
interface ActiveCardDrag {
  origin: Point;
}
const activeDrags = new Map<string, ActiveCardDrag>();
interface MoveMember { readonly node: FixtureNode; readonly group: Konva.Group; readonly before: MovedCardPosition }
interface SceneMovement {
  readonly anchorId: string;
  readonly before: Point;
  readonly native: boolean;
  readonly frameWires: Set<string>;
  update(delta: Point, groupPosition?: true): void;
  queue(delta: Point): void;
  finish(delta?: Point, groupPosition?: true): void;
  cancel(): void;
}
let activeCardMovement: SceneMovement | undefined;
let movementResize: Point | undefined;
let movementGeneration = Symbol();
const movementObservers = new Set<(movement: CompletedCardMovement) => void>();
interface ReplayableMovement {
  readonly kind: 'move';
  readonly record: CompletedCardMovement;
  readonly members: readonly MoveMember[];
  readonly generationActive: () => boolean;
  before: readonly MovedCardPosition[];
  pendingPins: ReadonlyMap<string, string>;
  readonly blockedWindows: ReadonlyMap<FixtureNode, { window: CardFootprint; preference: FootprintPreference }>;
}
interface ReplayableArrange {
  readonly kind: 'arrange';
  readonly generationActive: () => boolean;
  readonly members: readonly { member: MoveMember; before: LayoutReplayCard; after: LayoutReplayCard }[];
}
interface ReplayableResize {
  readonly kind: 'resize';
  readonly generationActive: () => boolean;
  readonly members: readonly [MoveMember];
  readonly before: LayoutReplayCard;
  readonly beforePreference: RememberedSize | null;
  readonly afterPreference: RememberedSize | null;
}
interface ReplayableArea {
  readonly kind: 'area';
  readonly before: LayoutArea | undefined;
  readonly after: LayoutArea | undefined;
}
let layoutUndo: ReplayableMovement | ReplayableArrange | ReplayableResize | ReplayableArea | undefined;
let areas: ReturnType<typeof createAreaController> | undefined;
const moveUndo = () => layoutUndo?.kind === 'move' ? layoutUndo : undefined;
let refreshMoveUndo: (() => void) | undefined;
let announceLayoutUndo: ((message: string) => void) | undefined;
let sceneGenerationActive = () => true;

function invalidateCardMovement(): void {
  movementGeneration = Symbol();
  discardMovementCandidates();
  if (!layoutUndo) return;
  layoutUndo = undefined;
  refreshMoveUndo?.();
}

function discardMovementCandidates(): void {
  movementHintEpoch = Symbol();
}
const pinnedCardIds = new Set<string>();
const getSessionStorage = () => window.sessionStorage;
let pendingLayoutCards: Map<string, SessionCardPosition> | undefined;
let initialSessionCamera: SessionCamera | undefined;
let lastValidSessionCamera: SessionCamera | undefined;
let restoreLateCard: ((node: FixtureNode, preserveMountedPositions?: boolean) => void) | undefined;
let pendingSavedAnchors: (() => Iterable<LocalCardRectangle>) | undefined;
let pendingAnchorOverlaps: ((card: FixtureNode, height: number) => boolean) | undefined;
let panOrigin: { position: Point; scale: number } | undefined;
let sessionLayoutWriter = localMode ? new SessionLayoutWriter(persistSessionLayout) : undefined;
// Keep the union across debounced gestures and failed writes, until a complete snapshot is published.
const pendingSessionMoveIds = new Set<string>();
let rememberedState: RememberedViewState | undefined;
type SavedScan = Pick<RememberedScanEvidence, 'eligibility' | 'permit'> & Partial<SavedRemovalScan> & {
  subscribe?(listener: () => void): () => void;
  stale?(): boolean;
};
let rememberedScan: SavedScan | undefined;
let updateSavedSelection: (() => void) | undefined;
let requestSelectedRemoval: (() => void) | undefined;
let refreshSavedEvidence: ((keys: ReadonlySet<string>) => void) | undefined;
let requestForget: ((node: FixtureNode) => void) | undefined;
let rememberedOccupancy: RememberedOccupancy | undefined;
let resumeRememberedDrain: (() => void) | undefined;
let guardedMapEdit: ((intent?: 'input' | 'layout') => boolean) | undefined;
interface LayoutLease {
  readonly queue: Array<() => void>;
  readonly worldOnly?: boolean;
  cancelWork?: () => void;
  invalid?: boolean;
  viewport?: DrawableViewport;
  resume?: () => void;
}
let layoutLease: LayoutLease | undefined;
let sessionLayoutTemporary = false;

function discardLayoutLease(): void {
  const lease = layoutLease;
  layoutLease = undefined;
  lease?.cancelWork?.();
  lease?.resume?.();
}

function replayAfterLayout(patch: () => void): boolean {
  if (!layoutLease) return false;
  layoutLease.queue.push(patch);
  return true;
}

async function runLayoutCommand<Result extends LayoutCommandResult | StagedLayoutResult>(active: () => boolean,
    save: (check: () => boolean) => Result | Promise<Result>,
    publish: (temporary: boolean) => void, temporary: boolean, prepareTemporary = false, rollback?: () => void,
    cancelWork?: () => void, worldOnly = false): Promise<LayoutCommandResult | NoInfer<Result>> {
  if (layoutLease || guardedMapEdit?.() || !active() || previewFrozen) return { status: 'obsolete' };
  const lease: LayoutLease = { queue: [], worldOnly, ...(cancelWork ? { cancelWork } : {}) };
  layoutLease = lease;
  const owns = () => layoutLease === lease && active();
  const check = () => owns() && !previewFrozen && !lease.invalid && !lease.viewport;
  const finish = () => {
    if (layoutLease !== lease) return;
    layoutLease = undefined;
    if (!active()) return;
    for (const patch of lease.queue) patch();
    refreshAreas();
    if (stageHost) syncViewport(stageHost.getBoundingClientRect());
    publishRouteStatus();
    resumePreviewControls?.();
    resumeFootprintWork();
    refreshMoveUndo?.();
  };
  refreshMoveUndo?.();
  try {
    let result: LayoutCommandResult | Result;
    try { result = temporary && !prepareTemporary ? { status: 'temporary' } : await save(check); }
    catch { result = { status: 'failed', warning: { section: 'storage', code: 'unavailable' } }; }
    // A completed IDB write can outlive a freeze. Keep the lease and wait to
    // publish and settle its UI together, or wake without publishing on disposal.
    while (owns() && previewFrozen) await new Promise<void>(resolve => { lease.resume = resolve; });
    if (!owns()) return { status: 'obsolete' };
    if (result.status === 'committed' || result.status === 'temporary') publish(temporary);
    else if (result.status !== 'staged') rollback?.();
    return result;
  } finally { finish(); }
}
sessionLayoutWriter?.setDiscovering(true);
let writeWhenDrawable = false;
let authoredWorldBounds: ReturnType<typeof graphBounds>;
let initialPreviewBounds: ReturnType<typeof graphBounds>;

let stage: Konva.Stage | undefined;
let edgeNavigation: EdgeNavigation | undefined;
let wireLayer: TopologyLayer | undefined;
let traceLayer: TopologyLayer | undefined;
let tracePaint: Konva.Shape | undefined;
let cardLayer: TopologyLayer | undefined;
// Logical inspection survives render/geometry replacement. `trace` below is
// only the paint projection; move membership and keyboard focus are separate.
const inspection: {
  primary: string | undefined;
  view: ChooserContext | undefined;
  target: TraceTarget | undefined;
  exactIdentity: string | undefined;
  socketBindings: ReadonlyMap<string, string> | undefined;
  previousPrimary: string | undefined;
  revision: number;
} = { primary: undefined, view: undefined, target: undefined, exactIdentity: undefined, socketBindings: undefined, previousPrimary: undefined, revision: 0 };
// The committed trace drives inspection, port windows and hit visibility.
// The chooser's preview can replace its ink without taking any of that state.
let trace = traceConnections(undefined, edgeById, portIncidentEdges);
let paintedTrace = trace;
let overlapTrace: Trace | undefined;
let traceDescription = '';
let wireVisibility: WireVisibility = 'adaptive';
let nodeDetail: NodeDetail = 'adaptive';
let currentDetailBand: ReturnType<typeof detailBand> = 'detailed';
let detailFrame: number | undefined;
let activeVisibleWireIds: Set<string> | undefined;
let traceGeometryDirty = false;
let wheelZoomFrame: number | undefined;
let pendingWheelZoom: { factor: number; anchor: Point } | undefined;
let viewportWidth = 0;
let viewportHeight = 0;
let viewportDrawable = false;
const cardGroups = new Map<string, Konva.Group>();
interface PortRow { label: Konva.Text; socket: Konva.Circle; port: FixtureNode['ports'][number]; barWidth: number; treatment: LabelTreatment }
const socketRows = new Map<string, Map<string, PortRow>>();
const socketRow = (nodeId: string, portId: string) => socketRows.get(nodeId)?.get(portId);
const socketGesture = new SocketGesture<PortRow>();
const moveSelection = new SelectionController();
const selectionOutlines = new Map<string, Konva.Rect>();
let marqueeShape: Konva.Rect | undefined;
let marqueePreview: ReadonlySet<string> | undefined;
let canvasInput: ReturnType<typeof installCanvasInput> | undefined;
let resizeHandoff: { id: string; before: CardFootprint; finish(): void; cancel(): void } | undefined;
let focusingPointer = false;
let spacePress: { trace: { port: SocketId; label: string } | undefined; used: boolean } | undefined;

function focusCanvasFromPointer(): void {
  focusingPointer = true;
  stage?.container().removeAttribute('title');
  try { stageHost.focus({ preventScroll: true }); } finally { focusingPointer = false; }
}

function cancelCanvasInput(focusDestination: EventTarget | null = null): boolean {
  // Canvas → area editor is an internal focus handoff for the area only.
  // All other canvas owners must still cancel on blur.
  const areaCanceled = areas && !areas.ownsEditorFocus(focusDestination) ? areas.cancel() : false;
  spacePress = undefined;
  const handoff = resizeHandoff;
  handoff?.cancel();
  const canceled = (canvasInput?.cancel() ?? false) || !!handoff || areaCanceled;
  if (!activeCardMovement) return canceled;
  activeCardMovement.cancel();
  return true;
}

function canvasGestureBusy(): boolean {
  return !!(areas?.busy || resizeHandoff || canvasInput?.blocksCamera() || activeDrags.size || panOrigin || stage?.isDragging());
}

function canUseCanvasInput(intent: 'input' | 'layout' = 'input'): boolean {
  return sceneGenerationActive() && !previewFrozen && !pageDisposed && !layoutLease && !guardedMapEdit?.(intent) && !root.querySelector('dialog[open]');
}

const fromCompatibilityTouch = (event: Event) =>
  (typeof event.type === 'string' && (event.type.startsWith('mouse') || event.type === 'click')) &&
  (event as Event & { sourceCapabilities?: { firesTouchEvents?: boolean } }).sourceCapabilities?.firesTouchEvents === true;

const footprintRowPools = new Map<string, Record<PortSide, PortRow[]>>();
const materializedRowWindows = new Map<string, { footprint: CardFootprint; first: number; end: number }>();
const MIN_RESIZE_GRIP_SCALE = 0.45;
interface CardShapes { rect: Konva.Rect; header: Konva.Rect; divider: Konva.Line; dot?: Konva.Circle; title: Konva.Text; status: Konva.Text; titleTreatment: LabelTreatment; statusTreatment: LabelTreatment; titleBarWidth: number; statusBarWidth: number; host?: Konva.Group; hostImage?: Konva.Image; hostImageToken?: number; bin?: Konva.Group }
const cardShapes = new Map<string, CardShapes>();
const hostImageCache = createHostImageCache();
const resizeGrips = new Map<string, Konva.Rect>();
const sceneFootprintPreferences = new Map<string, FootprintPreference>();

function edgeCamera() {
  if (!stage) return;
  return { width: viewportWidth, height: viewportHeight, x: stage.x(), y: stage.y(), scale: stage.scaleX() };
}

function syncEdgeCamera(moving = false): void {
  const camera = edgeCamera();
  if (!camera) return;
  if (moving) edgeNavigation?.updateDuringCameraGesture(camera);
  else edgeNavigation?.updateViewport(camera);
  scheduleViewPaint();
}

function syncEdgeCardGeometry(node?: FixtureNode): void {
  const origin = node && activeDrags.get(node.id)?.origin;
  if (node) rememberedOccupancy?.update(origin ? { ...node, ...origin } : node);
  if (node && (rememberedState || rememberedOccupancy)) edgeNavigation?.updateCard({ id: node.id, x: origin?.x ?? node.x, y: origin?.y ?? node.y, width: node.width, height: cardHeight(node) });
  else edgeNavigation?.markGeometryDirty();
}

let footprintFrame: number | undefined;
const pendingFootprints = new Set<string>();
const FOOTPRINT_BATCH_SIZE = 8;
const FOOTPRINT_LOOKAHEAD = 32;
const footprintBlockers = new Map<string, ReadonlySet<string>>();
const blockedByCard = new Map<string, Set<string>>();
const restoredWindows = new Map<string, { preference: FootprintPreference; ports: FixtureNode['ports']; height: number; fitted: number; blockers: readonly string[] }>();
const minimumFootprintHeight = footprintHeight({ left: 0, right: 0 });

function rememberFootprintBlockers(id: string, next?: ReadonlySet<string>): void {
  for (const blocker of footprintBlockers.get(id) ?? []) {
    const waiters = blockedByCard.get(blocker);
    waiters?.delete(id);
    if (!waiters?.size) blockedByCard.delete(blocker);
  }
  if (!next?.size) { footprintBlockers.delete(id); return; }
  footprintBlockers.set(id, next);
  for (const blocker of next) {
    const waiters = blockedByCard.get(blocker) ?? new Set<string>();
    waiters.add(id); blockedByCard.set(blocker, waiters);
  }
}

function footprintObstructionChanged(id: string): void {
  for (const blocked of blockedByCard.get(id) ?? []) pendingFootprints.add(blocked);
  if (footprintBlockers.has(id)) pendingFootprints.add(id);
  scheduleFootprints();
}

function footprintPreferenceFor(node: FixtureNode): FootprintPreference {
  if (node.logicalKey && rememberedState && !rememberedState.retired) return rememberedState.footprintPreference(node.logicalKey);
  return sceneFootprintPreferences.get(node.id) ?? (node.logicalKey ? getFootprintPreferences().preference(node.logicalKey) : { mode: 'auto' });
}
const footprintModeFor = (node: FixtureNode) => footprintPreferenceFor(node).mode;
const refitPortWindows = new Set<string>();
const logicalVisiblePort = (node: FixtureNode, id: string) => node.footprint ? node.footprint.visiblePort(id) : socketRow(node.id, id)?.port;

function inspectedPorts(node: FixtureNode): string[] {
  const target = trace.target;
  const ids = target && 'edgeId' in target && target.preservePortWindows
    ? [] : [...(trace.ports.get(node.id) ?? [])].filter(id => logicalVisiblePort(node, id));
  if (target && 'port' in target && target.port.nodeId === node.id) ids.push(target.port.portId);
  if (activePortId && keyboardCardId === node.id) ids.push(activePortId);
  return ids;
}

function footprintDecision(node: FixtureNode, preference: FootprintPreference, height = viewportHeight, mounted = true,
  occupancy = rememberedOccupancy, explicit = false, footprint = node.footprint!, refit = false) {
  const { mode, compactRows, rows } = preference;
  const keep = mounted ? inspectedPorts(node) : [];
  const retain = !explicit && (mode === 'auto' || mode === 'expand');
  const size = (limit: number) => footprint.sized(mode, height, limit, keep, mounted, compactRows, rows, retain, !refit) ?? footprint;
  const desired = size(Infinity);
  const start = mounted && !refit ? footprint.height : minimumFootprintHeight;
  const room = desired.height > start ? occupancy?.growthLimit(node, start, desired.height) : undefined;
  const safeHeight = Math.max(start, Math.min(room?.height ?? desired.height, SESSION_LAYOUT_WORLD_LIMIT - node.y));
  const next = safeHeight < desired.height ? size(safeHeight) : desired;
  return { next, blockers: room?.blockers, requested:
    mode === 'custom' ? rows! : mode === 'expand' ? Math.max(footprint.counts.left, footprint.counts.right, desired.capacity) : desired.capacity,
    constrained: next.height < desired.height };
}

function applyFootprint(node: FixtureNode, next: CardFootprint, edges: Set<string>, { preview = false } = {}): boolean {
  if (next === node.footprint) return false;
  const group = cardGroups.get(node.id)!;
  const resized = next.height !== node.footprint?.height;
  node.footprint = next;
  if (resized) {
    cardShapes.get(node.id)?.rect.height(next.height);
    selectionOutlines.get(node.id)?.height(next.height - 6);
    localFraming?.updateCard(node);
    if (!preview) {
      syncEdgeCardGeometry(node);
    }
  }
  syncFootprintRows(node, group);
  for (const id of incidentEdges.get(node.id) ?? []) edges.add(id);
  return true;
}

function finishFootprints(dirty: Set<string>, repaintCards = true): void {
  settleSceneWires(dirty);
  if (dirty.size) wireLayer?.batchDraw();
  localFraming?.bounds();
  refreshActiveCardDescription();
  syncPortsControl();
  if (repaintCards) cardLayer?.batchDraw();
}

function footprintBusy(): boolean {
  return !canUseCanvasInput('layout') || canvasGestureBusy() || !!canvasInput?.hasPress();
}

function scheduleFootprints(): void {
  if (!pendingFootprints.size || footprintFrame !== undefined || !viewportDrawable || footprintBusy() || rememberedState?.loading) return;
  footprintFrame = requestAnimationFrame(() => {
    footprintFrame = undefined;
    if (!stage || !pendingFootprints.size || !viewportDrawable || footprintBusy() || rememberedState?.loading) return;
    const camera = edgeCamera()!;
    const view = { x: -camera.x / camera.scale, y: -camera.y / camera.scale, width: camera.width / camera.scale, height: camera.height / camera.scale };
    const first = pendingFootprints.values().next().value!;
    const near: string[] = [], far: string[] = [];
    // Reserve one FIFO seat so offscreen work always progresses. Prioritize
    // onscreen cards within bounded lookahead, not by rescanning the backlog.
    let checked = 0;
    for (const id of pendingFootprints) {
      if (id === first) continue;
      if (checked++ === FOOTPRINT_LOOKAHEAD) break;
      const card = nodeById.get(id);
      if (card && rectsTouch(view, { ...card, height: cardHeight(card) })) near.push(id); else far.push(id);
      if (near.length === FOOTPRINT_BATCH_SIZE - 1) break;
    }
    const dirty = new Set<string>();
    const inspectedCards = new Set<string>();
    let changed = false;
    let repaint = false;
    for (const id of [first, ...near, ...far].slice(0, FOOTPRINT_BATCH_SIZE)) {
      pendingFootprints.delete(id);
      const refit = refitPortWindows.delete(id);
      const node = nodeById.get(id);
      if (!node?.footprint) continue;
      const restored = restoredWindows.get(id);
      if (restored && !refit) {
        const preference = footprintPreferenceFor(node);
        const room = footprintDecision(node, preference);
        if (restored.height === viewportHeight && sameRememberedRow(restored.preference, preference) && restored.ports === node.ports &&
          restored.fitted === room.next.height && restored.blockers.join('\n') === [...room.blockers ?? []].sort().join('\n')) continue;
        restoredWindows.delete(id);
      }
      const preference = footprintPreferenceFor(node);
      const { next, blockers } = footprintDecision(node, preference, viewportHeight, true, rememberedOccupancy, refit);
      rememberFootprintBlockers(id, blockers);
      inspectedCards.add(id);
      if (next === node.footprint) continue;
      changed = true;
      if (cardLayer && outsideViewport(node.x, node.y, node.width, Math.max(node.footprint.height, next.height))) {
        cardLayer.withoutAutoDraw(() => applyFootprint(node, next, dirty));
      } else {
        applyFootprint(node, next, dirty);
        repaint = true;
      }
    }
    if (changed) finishFootprints(dirty, repaint);
    if (inspectedCards.size) refreshBindingDetails(inspectedCards, dirty);
    scheduleFootprints();
  });
}

function preserveRestoredWindow(node: FixtureNode): void {
  const preference = footprintPreferenceFor(node);
  const { next, blockers } = footprintDecision(node, preference);
  restoredWindows.set(node.id, { preference, ports: node.ports, height: viewportHeight, fitted: next.height, blockers: [...blockers ?? []].sort() });
  rememberFootprintBlockers(node.id, blockers);
}

function resumeFootprintWork(): void {
  scheduleFootprints();
  resumeRememberedDrain?.();
}

function fitSavedFootprint(node: FixtureNode, point: Point, height: number): void {
  if (!readablePortsEnabled || !node.footprint) return;
  const { next, blockers } = footprintDecision({ ...node, ...point }, footprintPreferenceFor(node), height, false);
  node.footprint = next;
  rememberFootprintBlockers(node.id, blockers);
}
interface OverflowRail {
  group: Konva.Group;
  label: Konva.Text;
  countHit: Konva.Rect;
  chevron: Konva.Line;
  pageHit: Konva.Rect;
  sockets: Record<TakeoffRole, Konva.Circle>;
  socketHits: Record<TakeoffRole, Konva.Rect>;
}
type CardRails = Partial<Record<PortSide, Record<OverflowDirection, OverflowRail>>>;
const overflowRails = new Map<string, CardRails>();
let bindingChooser: BindingChooser | undefined;
let nodeDestinations: ReadonlyMap<string, string> | undefined;

function setNodeDestinations(current?: ReadonlyMap<string, string>): void {
  if (pageDisposed) return;
  nodeDestinations = current;
  bindingChooser?.refreshNavigation();
}

function inspectorDestination(id: string): TitleDestination | undefined {
  const node = nodeById.get(id);
  if (!localMode || !node || !isUsableNodeName(node.name) || pageDisposed || previewFrozen) return;
  if (node.logicalKey && node.lastSeenAt === undefined && !ownerDiagnostics(node)?.presence) {
    const local = node.origin === 'local' && node.localPathName && isUsableNodeName(node.localPathName)
      ? (() => { try { return { href: localNodePath(node.localPathName), fallback: false }; } catch { return undefined; } })()
      : undefined;
    if (local) return local;
    const address = node.logicalKey && node.origin === 'referenced' && hasConfirmedPresence(node) && nodeDestinations?.get(node.logicalKey);
    if (address) return { href: address, fallback: false };
  }
  const href = networkNodeSearchHref(node.name);
  return href ? { href, fallback: true } : undefined;
}
let pageControls: HTMLElement | undefined;
const pageButtons: Array<{ side: PortSide; direction: OverflowDirection; button: HTMLButtonElement }> = [];
let restoreCardFocus: string | undefined;
let keyboardCardIndex = -1;
let hoveredCardId: string | undefined;
let hoveredHostId: string | undefined;
let keyboardCardId: string | undefined;
let activePortId: string | undefined;
let keyboardPortSide: PortSide | undefined;
let hoveredRail: { nodeId: string; side: PortSide; direction: OverflowDirection } | undefined;

function persistSessionLayout(): void {
  if (!stage || !nodes.length || sessionLayoutTemporary || layoutLease) return;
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
  const saved = writeSessionLayout(getSessionStorage, cards, lastValidSessionCamera, pendingSessionMoveIds, storagePathname);
  if (saved) pendingSessionMoveIds.clear();
  syncSessionSaveWarning(saved);
}

function syncSessionSaveWarning(saved: boolean): void {
  const warning = root.querySelector<HTMLElement>('[data-session-save-warning]');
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
  publishRouteStatus();
}

function readColors() {
  const paletteRoot = hosted ? stageHost : root;
  const style = getComputedStyle(paletteRoot);
  const resolve = (token: string, fallback: string) => style.getPropertyValue(token).trim() || fallback;
  // Resolve system colours and blends through CSS before passing them to Canvas2D.
  const probe = resolve('--topology-canvas-paint', '') ? document.createElement('span') : undefined;
  if (probe) {
    probe.hidden = true;
    probe.style.forcedColorAdjust = 'none';
    (hosted ? paletteRoot : document.body).append(probe);
  }
  const color = (token: string, fallback: string) => {
    const value = resolve(token, '');
    if (!value) return fallback;
    if (!probe) return value;
    probe.style.color = value;
    return getComputedStyle(probe).color;
  };
  const channels = (token: string, fallback: CardEdgeRgb): CardEdgeRgb => {
    const values = resolve(token, '').split(/\s+/).map(Number);
    return values.length === 3 && values.every(value => value >= 0 && value <= 255) ? [values[0]!, values[1]!, values[2]!] : fallback;
  };
  const accent = `rgb(${resolve('--nodel-accent', '40 115 200')})`;
  const membership = resolve('--nodel-topology-membership', '109 40 217');
  const wiringFault = `rgb(${resolve('--nodel-danger', '185 28 28')})`;
  const discoveryWarning = `rgb(${resolve('--nodel-warning-fill', '180 83 9')})`;
  const systemCardEdge = color('--topology-card-edge-paint', '');
  const surface = color('--topology-card-paint', `rgb(${resolve('--nodel-surface', '255 255 255')})`);
  const mutedCard = color('--topology-muted-card-paint', `rgb(${resolve('--topology-card-muted', '224 224 224')})`);
  const wire = `rgb(${resolve('--nodel-muted', '116 132 148')})`;
  const action = `rgb(${resolve('--nodel-topology-action', '37 99 235')})`;
  const event = `rgb(${resolve('--nodel-topology-event', '13 148 136')})`;
  const palette = {
    surface,
    systemCardEdge,
    cardEdge: channels('--topology-card-edge', [135, 148, 164]),
    cardEdgeOverview: channels('--topology-card-edge-overview', [105, 121, 139]),
    mutedCard,
    cardSecondary: color('--topology-card-secondary-paint', `rgb(${resolve('--topology-card-secondary', '90 103 117')})`),
    mutedText: color('--topology-muted-text-paint', `rgb(${resolve('--topology-muted-text', '82 82 82')})`),
    activeEdge: color('--topology-active-edge-paint', accent),
    background: `rgb(${resolve('--nodel-bg', '250 250 250')})`,
    foreground: color('--topology-card-text-paint', `rgb(${resolve('--nodel-fg', '32 42 53')})`),
    muted: color('--topology-muted-text-paint', `rgb(${resolve('--nodel-muted', '102 116 130')})`),
    border: `rgb(${resolve('--nodel-border', '215 222 229')})`,
    accent,
    grid: `rgb(${resolve('--nodel-border', '215 222 229')})`,
    wire,
    action,
    event,
    wireInk: { danger: systemCardEdge || wiringFault, action, event, wire },
    presenceInk: { ordinary: undefined, amber: systemCardEdge || discoveryWarning, red: systemCardEdge || wiringFault },
    inspectionInk: { normal: surface, muted: mutedCard },
    inspectionTextInk: { normal: color('--topology-card-secondary-paint', `rgb(${resolve('--topology-card-secondary', '90 103 117')})`),
      muted: color('--topology-muted-text-paint', `rgb(${resolve('--topology-muted-text', '82 82 82')})`) },
    selection: color('--nodel-topology-selection', '#B45309'),
    membership: color('--topology-membership-paint', `rgb(${membership})`),
    marquee: color('--topology-marquee-paint', `rgb(${membership} / .13)`)
  };
  probe?.remove();
  return palette;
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
        { stroke: colors.membership, fill: colors.marquee, strokeWidth: GROUP_CARD_STROKE });
      outline.cornerRadius(8);
      outline.sceneFunc(({ _context: ink }) => {
        const width = outline.width(), height = outline.height();
        paintInsetCardEdge(ink, width, height, 8, insetCardStroke(width, height, cardScaleInk().group), colors.membership);
      });
      cardGroups.get(id)!.add(outline);
      selectionOutlines.set(id, outline);
    }
  });
}

function setMarqueeInk(rect?: Rect): void {
  const shape = marqueeShape, layer = cardLayer;
  if (!shape || !layer || (!rect && !shape.visible())) return;
  layer.editSceneOnly(() => {
    if (rect && !shape.visible()) shape.moveToTop();
    if (rect) shape.setAttrs({ x: rect.left, y: rect.top, width: rect.right - rect.left, height: rect.bottom - rect.top });
    shape.visible(!!rect);
  });
}

function indexDiagnosticSamples(samples: readonly WiringSample[]) {
  let index = diagnosticSamples.get(samples);
  if (!index) {
    const byAssignment = new Map<string, WiringSample>(), faults = new Set<string>();
    for (const sample of samples) {
      const key = assignmentDiagnosticKey(sample);
      byAssignment.set(key, sample);
      if (bindingRuntimeFault(sample)) faults.add(key);
    }
    index = { byAssignment, faults };
    diagnosticSamples.set(samples, index);
  }
  return index;
}

function visualWireStates(samples: readonly WiringSample[]): ReadonlyMap<string, string> {
  const states = new Map<string, string>();
  for (const sample of samples) states.set(assignmentDiagnosticKey(sample), wireVisualKey(wirePresentationKey(false, sample.status)));
  return states;
}

const unconfirmedWireVisualKey = wireVisualKey(wirePresentationKey(false, undefined));

function sampleForEdge(edge: FixtureEdge): WiringSample | undefined {
  if (edge.historical) return;
  const key = edgeDiagnosticKeys.get(edge);
  const owner = key && diagnostics?.owners.get(key.ownerKey);
  return key && owner ? indexDiagnosticSamples(owner.samples).byAssignment.get(key.assignment) : undefined;
}

function indexDiagnosticWire(edge: FixtureEdge): void {
  const row = edge.rememberedAssignment;
  // Both local projections publish canonical owner/target identities on the
  // assignment. Never infer them from card IDs or display labels.
  if (!diagnostics || edge.historical || !row) return;
  const { ownerKey } = row;
  const assignment = assignmentDiagnosticKey(row);
  edgeDiagnosticKeys.set(edge, { ownerKey, assignment });
  let wires = diagnosticWires.get(ownerKey);
  if (!wires) diagnosticWires.set(ownerKey, wires = new Map<string, Set<string>>());
  let ids = wires.get(assignment);
  if (!ids) wires.set(assignment, ids = new Set());
  ids.add(edge.id);
  const sample = sampleForEdge(edge);
  if (sample && bindingRuntimeFault(sample)) {
    diagnosticRailChanges.add(ownerKey);
    queueDiagnosticPaint();
  }
}

function unindexDiagnosticWire(edge: FixtureEdge): void {
  const key = edgeDiagnosticKeys.get(edge);
  if (!key) return;
  const sample = sampleForEdge(edge);
  if ((sample && bindingRuntimeFault(sample)) || paintedDiagnostics.get(key.ownerKey)?.faults.has(key.assignment)) {
    diagnosticRailChanges.add(key.ownerKey);
    queueDiagnosticPaint();
  }
  edgeDiagnosticKeys.delete(edge);
  const wires = diagnosticWires.get(key.ownerKey);
  const ids = wires?.get(key.assignment);
  ids?.delete(edge.id);
  if (!ids?.size) wires?.delete(key.assignment);
  if (!wires?.size) diagnosticWires.delete(key.ownerKey);
}

function queueDiagnosticPaint(): void {
  if (diagnosticsQueued || pageDisposed) return;
  diagnosticsQueued = true;
  queueMicrotask(() => {
    diagnosticsQueued = false;
    if (pageDisposed || previewFrozen || !diagnostics) return;
    const changed = new Set(diagnosticChanges);
    diagnosticChanges.clear();
    const presenceChanged = new Set<string>();
    const presenceInkChanged = new Set<string>();
    let redrawWires = false, redrawTrace = false, redrawCards = false;
    for (const key of changed) {
      const owner = diagnostics.owners.get(key);
      const previous = paintedDiagnostics.get(key);
      const presence = owner?.presence;
      const confirmed = owner?.lastConfirmedAt !== undefined;
      if (previous?.presence !== presence) presenceInkChanged.add(key);
      if (presenceInkChanged.has(key) || (previous?.confirmed ?? false) !== confirmed) presenceChanged.add(key);
      const faults = owner && indexDiagnosticSamples(owner.samples).faults;
      const wireStates = owner ? visualWireStates(owner.samples) : new Map<string, string>();
      if (owner) paintedDiagnostics.set(key, { presence, confirmed, faults: faults ?? new Set<string>(), wireStates });
      else paintedDiagnostics.delete(key);
      const wires = diagnosticWires.get(key);
      if (!wires) continue;
      const invalidate = (assignment: string) => {
        const ids = wires.get(assignment);
        if (!ids) return;
        for (const id of ids) {
          const shape = wireShapes.get(id);
          if (!wireGeometry.has(id) || wireOutsideViewport(id)) continue;
          redrawWires ||= !!shape?.isVisible() && wireHitEnabled(id);
          redrawTrace ||= paintedTrace.edgeIds.has(id) && !!traceLayer?.isVisible() && !!tracePaint?.isVisible();
        }
      };
      const assignments = new Set([...(previous?.wireStates.keys() ?? []), ...wireStates.keys()]);
      for (const assignment of assignments) {
        // Only current wires are indexed here; no sample still paints unconfirmed ink.
        const before = previous?.wireStates.get(assignment) ?? unconfirmedWireVisualKey;
        const after = wireStates.get(assignment) ?? unconfirmedWireVisualKey;
        if (before !== after) invalidate(assignment);
      }
      let faultChanged = false;
      for (const assignment of faults ?? []) if (!previous?.faults.has(assignment)) faultChanged = true;
      for (const assignment of previous?.faults ?? []) if (!faults?.has(assignment)) faultChanged = true;
      if (faultChanged) diagnosticRailChanges.add(key);
    }
    const cardChanges = new Set([...presenceChanged, ...diagnosticRailChanges]);
    const activeKey = nodeById.get(keyboardCardId ?? hoveredCardId ?? inspection.primary ?? '')?.logicalKey;
    for (const key of cardChanges) {
      const node = diagnosticCards.get(key);
      const shapes = node && cardShapes.get(node.id), group = node && cardGroups.get(node.id);
      if (!node || !shapes || !group || !cardLayer) continue;
      let inkChanged = presenceInkChanged.has(key) || diagnosticRailChanges.has(key);
      cardLayer.withoutAutoDraw(() => {
        if (presenceInkChanged.has(key)) syncCardStatus(node, shapes);
        if (presenceChanged.has(key)) {
          syncTitleLink(node, shapes);
          const imageChanged = syncHostImageVisibility(node, shapes, false);
          inkChanged ||= imageChanged;
        }
        if (diagnosticRailChanges.has(key)) syncOverflowFaults(node);
      });
      redrawCards ||= inkChanged && group.isVisible() && !outsideViewport(group.x(), group.y(), node.width, cardHeight(node));
    }
    diagnosticRailChanges.clear();
    if (activeKey && cardChanges.has(activeKey)) refreshActiveCardDescription();
    refreshSavedEvidence?.(changed);
    bindingChooser?.refreshDiagnostics(changed, presenceChanged);
    if (redrawCards) cardLayer?.batchDrawScene();
    if (redrawWires) wireLayer?.batchDrawScene();
    if (redrawTrace) traceLayer?.batchDrawScene();
  });
}

function bindDiagnostics(model: TopologyDiagnostics): void {
  if (!localMode || diagnostics || stage || pageDisposed) return;
  diagnostics = model;
  const publish = (keys: Iterable<string>) => {
    if (pageDisposed || diagnostics !== model) return;
    for (const key of keys) diagnosticChanges.add(key);
    if (diagnosticChanges.size) queueDiagnosticPaint();
  };
  unsubscribeDiagnostics = model.subscribe(publish);
  publish(model.owners.keys());
}

function inspectFault(ownerKey: string, sample: WiringSample): boolean {
  if (!bindingChooser || !canUseCanvasInput() || canvasGestureBusy() || canvasInput?.hasPress() || !bindingRuntimeFault(sample)) return false;
  const ids = diagnosticWires.get(ownerKey)?.get(assignmentDiagnosticKey(sample));
  if (ids?.size !== 1) return false;
  const edge = edgeById.get(ids.values().next().value!);
  const owner = diagnosticCards.get(ownerKey);
  if (!edge || !owner || edge.ownerId !== owner.id || !sampleForEdge(edge)?.fault ||
      !nodeById.has(edge.from.nodeId) || !nodeById.has(edge.to.nodeId)) return false;
  bindingChooser.inspect({ nodeId: owner.id, binding: { id: edge.id, identity: bindingIdentity(edge) } }, true);
  return true;
}

function wireColor(edge: FixtureEdge): string {
  // Wiring health is meaningful only for this exact, current assignment. Never
  // transfer a sample onto remembered/historical ink or another wire.
  const sample = sampleForEdge(edge);
  const row = wireStates[wirePresentationKey(!!edge.historical, sample?.status)];
  return colors.wireInk[wireColourRole(row.colour, edge.bindingKind)];
}

function bindingFaultInk(): string {
  return colors.wireInk[wireColourRole(wireStates.fault.colour)];
}

function ownerDiagnostics(node: FixtureNode) {
  return node.logicalKey ? diagnostics?.owners.get(node.logicalKey) : undefined;
}

function hasConfirmedPresence(node: FixtureNode): boolean {
  const owner = ownerDiagnostics(node);
  return node.lastSeenAt === undefined && (!diagnostics || (!!owner && !owner.presence && owner.lastConfirmedAt !== undefined));
}

function ownerFaultCount(node: FixtureNode): number {
  const owner = ownerDiagnostics(node);
  const wires = node.logicalKey && diagnosticWires.get(node.logicalKey);
  if (!owner || !wires) return 0;
  let count = 0;
  for (const assignment of indexDiagnosticSamples(owner.samples).faults) count += wires.get(assignment)?.size ?? 0;
  return count;
}

function ownerPresenceColor(node: FixtureNode): string | undefined {
  const presence = ownerDiagnostics(node)?.presence;
  return colors.presenceInk[presencePresentation(presence ?? 'none').outline];
}

function paintCardStatusMarker(ink: CanvasRenderingContext2D, node: FixtureNode, width: number, height: number): void {
  const faults = ownerFaultCount(node);
  if (!faults) return;
  const scale = cardScaleInk();
  // A compact, shape-and-glyph cue remains legible independently of colour.
  if (scale.worldPerPixel > 0 && scale.worldPerPixel * 10 > Math.min(width, height) * .2) return;
  const size = Math.max(scale.worldPerPixel * 10, 7);
  const x = width - size * .72, y = size * .72;
  ink.save();
   ink.fillStyle = bindingFaultInk();
  ink.beginPath();
  ink.arc(x, y, size * .57, 0, 2 * Math.PI);
  ink.fill();
  ink.fillStyle = colors.surface;
  ink.font = `bold ${size * .78}px system-ui, sans-serif`;
  ink.textAlign = 'center';
  ink.textBaseline = 'middle';
  ink.fillText(String(Math.min(faults, 9)), x, y + size * .02);
  ink.restore();
}

const CARD_RADIUS = 10;
const ACTIVE_CARD_STROKE = 2.2;
const GROUP_CARD_STROKE = 2.5;
let scaleInk: { scale: number; worldPerPixel: number; normal: number; active: number; group: number; edge: string; quietEdge: string } | undefined;

function desaturateCardEdge(rgb: CardEdgeRgb): CardEdgeRgb {
  const [r, g, b] = rgb;
  const luma = .2126 * r + .7152 * g + .0722 * b;
  const mix = (channel: number) => Math.round(channel * .35 + luma * .65);
  return [mix(r), mix(g), mix(b)];
}

function cardScaleInk() {
  const scale = stage?.scaleX() ?? 1;
  // Also covers synchronous draws (resize/export) before a scheduled view update.
  if (scaleInk?.scale !== scale) {
    const worldPerPixel = scale > 0 ? 1 / scale : 0;
    scaleInk = { scale, worldPerPixel, normal: cardStrokeWidth(scale) * worldPerPixel,
      active: ACTIVE_CARD_STROKE * worldPerPixel, group: GROUP_CARD_STROKE * worldPerPixel,
      edge: colors.systemCardEdge || cardEdgeColor(scale, colors.cardEdgeOverview, colors.cardEdge),
      quietEdge: colors.systemCardEdge || cardEdgeColor(scale, desaturateCardEdge(colors.cardEdgeOverview), desaturateCardEdge(colors.cardEdge)) };
  }
  return scaleInk;
}

function paintInsetCardEdge(ink: CanvasRenderingContext2D, width: number, height: number, radius: number, lineWidth: number, color: string): void {
  if (!(lineWidth > 0)) return;
  // Fill the ring instead of stroking a hairline: Canvas2D may rasterize a
  // subpixel stroke into neighbouring pixels outside its nominal bounds.
  ink.beginPath();
  ink.roundRect(0, 0, width, height, radius);
  ink.roundRect(lineWidth, lineWidth, width - 2 * lineWidth, height - 2 * lineWidth, Math.max(0, radius - lineWidth));
  ink.fillStyle = color;
  ink.fill('evenodd');
}

function syncCardInk(node: FixtureNode, shapes: CardShapes): void {
  const fill = colors.inspectionInk[inspectionFill(node)];
  shapes.rect.fill(fill);
  shapes.header.fill(fill);
}

function cardSecondaryText(node: FixtureNode): string {
  return colors.inspectionTextInk[inspectionFill(node)];
}

function inspectionFill(node: FixtureNode): 'normal' | 'muted' {
  return node.inspectionKey ? inspectionPresentation(node.inspectionKey).fill : 'normal';
}

function syncCardText(node: FixtureNode, shapes: CardShapes): void {
  const fill = cardSecondaryText(node);
  shapes.title.fill(colors.foreground);
  shapes.status.fill(fill);
  shapes.host?.findOne<Konva.Path>('.host-question-mark')?.fill(fill);
  for (const { label } of socketRows.get(node.id)?.values() ?? []) label.fill(fill);
  const rails = overflowRails.get(node.id);
  if (rails) for (const side of PORT_SIDES) for (const direction of OVERFLOW_DIRECTIONS) rails[side]?.[direction].label.fill(fill);
}

function socketColor(port: FixtureNode['ports'][number]): { fill: string; stroke: string } {
  const state = !port.localKind ? 'synthetic' : port.localKind.startsWith('local-') ? 'local' : 'remote';
  const kind = port.localKind?.endsWith('action') ? 'action' : port.localKind ? 'event' : undefined;
  const presentation = socketPresentation(state, kind);
  const ink = colors[presentation.ink];
  return { fill: presentation.fill === 'kind' ? ink : colors.surface, stroke: ink };
}

function applyTheme(theme: NodelTheme): void {
  if (document.documentElement.dataset.theme === theme) return;
  document.documentElement.dataset.theme = theme;
  colors = readColors();
  updateCanvasColors();
}

function updateCanvasColors(): void {
  mapKeyController?.refresh();
  bindingChooser?.setWireInk(colors.wireInk);
  areas?.theme();
  scaleInk = undefined;
  for (const outline of selectionOutlines.values()) outline.stroke(colors.membership);
  marqueeShape?.stroke(colors.membership).fill(colors.marquee);
  for (const node of nodes) {
    const shapes = cardShapes.get(node.id);
    if (!shapes) continue;
    syncCardInk(node, shapes);
    syncCardText(node, shapes);
    shapes.divider.stroke(colors.border);
    if (shapes.host) repaintHostGlyph(shapes.host);
    for (const { socket, port } of socketRows.get(node.id)?.values() ?? []) {
      const appearance = socketColor(port);
      socket.fill(appearance.fill).stroke(appearance.stroke);
    }
    repaintOverflowRails(node);
  }
  wireLayer?.getChildren().forEach((shape) => {
    if (shape instanceof Konva.Shape) {
      const edge = edgeById.get(shape.id());
      if (edge) shape.stroke(wireColor(edge));
    }
  });
  wireLayer?.batchDraw();
  traceLayer?.batchDraw();
  cardLayer?.batchDraw();
}

function visibleWireIds(): Set<string> | undefined {
  if (wireVisibility !== 'selected') return undefined;
  const moved = moveSelection.snapshot.selected;
  const activeCard = keyboardCardId ?? hoveredCardId ?? inspection.primary;
  const primary = inspection.primary;
  const selected = primary && primary !== activeCard && !moved.has(primary) ? new Set([...moved, primary]) : moved;
  // The overlap preview is paint-only: it cannot add its own candidates to hit testing.
  return selectedWireIds(selected, activeCard, incidentEdges, trace.target ? trace.edgeIds : undefined);
}

function wireHitEnabled(id: string): boolean {
  if (wireVisibility === 'hidden') return false;
  return !activeVisibleWireIds || activeVisibleWireIds.has(id);
}

function syncWireOpacity(): void {
  // Canvas-element opacity composites the completed wire scene once; Konva
  // layer opacity would multiply alpha into every child and darken crossings.
  if (wireLayer) {
    const opacity = wireVisibility === 'adaptive' ? adaptiveWireOpacity(stage?.scaleX() ?? 1) : 1;
    const tracing = paintedTrace.edgeIds.size > 0;
    wireLayer.getNativeCanvasElement().style.opacity = String(opacity * (tracing ? 0.25 : 1));
  }
}

function syncWirePresentation(selectionOnly = false): void {
  const previous = activeVisibleWireIds;
  activeVisibleWireIds = visibleWireIds();
  const filterChanged = previous?.size !== activeVisibleWireIds?.size ||
    !!previous && [...previous].some(id => !activeVisibleWireIds?.has(id));
  const hidden = wireVisibility === 'hidden';
  syncWireOpacity();
  let hitChanged = false;
  const listeningEnabled = !hidden;
  if (wireLayer && wireLayer.listening() !== listeningEnabled) {
    wireLayer.listening(listeningEnabled);
    hitChanged = true;
  }
  if (filterChanged || hitChanged) for (const [id, shape] of wireShapes) {
    const listening = wireHitEnabled(id);
    if (shape.listening() !== listening) {
      shape.listening(listening);
      hitChanged = true;
    }
  }
  if (filterChanged || hitChanged) wireLayer?.batchDraw();
  const showTraceLayer = !hidden || alignmentOverlay?.active === true;
  if (traceLayer && traceLayer.visible() !== showTraceLayer) traceLayer.visible(showTraceLayer);
  if (tracePaint && tracePaint.visible() === hidden) tracePaint.visible(!hidden);
  if (!selectionOnly || filterChanged) syncConnectionFocus();
}

function syncTitleFontSize(node: FixtureNode, shapes: CardShapes, scale: number, adaptive: boolean): void {
  const baseSize = node.hostKind !== undefined ? 15 : 14;
  const size = adaptive ? adaptiveLabelBands.titleFontSize(baseSize, scale) : baseSize;
  if (size === shapes.title.fontSize()) return;
  shapes.title.fontSize(size);
  if (shapes.host) {
    positionHostGlyph(shapes.host, node, shapes.title);
    if (shapes.hostImage) positionHostImage(shapes.hostImage, shapes.host);
  }
  shapes.titleBarWidth = approximateLabelBarWidth(node.name, shapes.title.width(), size);
}

const adaptiveLabelBands = new AdaptiveLabelBands();

function updateNodeDetailForScale(scale: number, force = false): void {
  if (host && gridPaintScale !== scale) {
    gridPaintScale = scale;
    const opacity = String(gridDotOpacity(scale));
    if (host.dataset.gridOpacity !== opacity) {
      host.style.setProperty('--topology-grid-opacity', opacity);
      host.dataset.gridOpacity = opacity;
    }
  }
  if (!readablePortsEnabled) return;
  const next = nodeDetail === 'full' ? 'detailed' : detailBand(scale, currentDetailBand);
  const bandChanged = next !== currentDetailBand;
  if (!bandChanged && !force && labelTreatmentsAtScale === scale) return;
  currentDetailBand = next;
  labelTreatmentsAtScale = scale;
  adaptiveLabelBands.update(scale);
  for (const [id, card] of cardShapes) {
    const node = nodeById.get(id);
    if (node) syncTitleFontSize(node, card, scale, nodeDetail !== 'full');
    if (nodeDetail !== 'full') {
      card.titleTreatment = adaptiveLabelBands.treatment('title', scale, card.title.width(), card.title.fontSize());
      card.statusTreatment = adaptiveLabelBands.treatment('status', scale, card.status.width(), card.status.fontSize());
    } else {
      card.titleTreatment = 'text';
      card.statusTreatment = 'text';
    }
    card.title.visible(card.titleTreatment === 'text');
    card.status.visible(card.statusTreatment === 'text' && !!card.status.text());
    for (const row of socketRows.get(id)?.values() ?? []) {
      const treatment = adaptiveLabelBands.treatment('port', scale, row.label.width(), row.label.fontSize());
      row.treatment = nodeDetail === 'full' ? 'text' : treatment;
      row.label.visible(row.treatment === 'text');
    }
    card.rect.shadowEnabled(next === 'detailed');
    card.divider.visible(next !== 'network');
    if (card.dot) card.dot.visible(next !== 'network');
    if (node) syncHostImageVisibility(node, card);
    const rails = overflowRails.get(id);
    if (rails) for (const side of PORT_SIDES) for (const direction of OVERFLOW_DIRECTIONS) {
      const rail = rails[side]?.[direction];
      if (!rail) continue;
      const controls = overflowControlsVisible(next, nodeDetail);
      rail.group.visible(controls && !!nodeById.get(id)?.footprint?.overflowCount(side, direction));
      rail.group.listening(controls);
      syncOverflowCountVisibility(rail, scale, controls);
    }
  }
  if (keyboardCardId || hoveredCardId) refreshActiveCardDescription();
  refreshCanvasCursorAtPointer();
  cardLayer?.batchDraw();
}

let labelTreatmentsAtScale = Number.NaN;
let gridPaintScale = Number.NaN;

function scheduleViewPaint(): void {
  if (detailFrame !== undefined || previewFrozen || pageDisposed) return;
  detailFrame = requestAnimationFrame(() => {
    detailFrame = undefined;
    if (!stage) return;
    if (wireVisibility === 'selected') syncWirePresentation();
    else syncWireOpacity();
    updateNodeDetailForScale(stage.scaleX());
  });
}

function queueWheelZoom(inward: boolean, anchor: Point): void {
  const factor = inward ? 1.07 : 1 / 1.07;
  pendingWheelZoom = { factor: (pendingWheelZoom?.factor ?? 1) * factor, anchor };
  if (wheelZoomFrame !== undefined) return;
  wheelZoomFrame = requestAnimationFrame(() => {
    wheelZoomFrame = undefined;
    const pending = pendingWheelZoom;
    pendingWheelZoom = undefined;
    if (!pending || !stage || !canUseCanvasInput() || areas?.busy || canvasInput?.blocksCamera() || activeDrags.size) return;
    if (applyCameraAction(pending.factor, pending.anchor)) saveCamera();
  });
}

let snapToGuides = false;
function initializeTheme(): void {
  const media = getSystemThemeMediaQuery();
  const { signal } = rendererEvents;
  window.matchMedia?.('(forced-colors: active)')?.addEventListener('change', () => {
    if (pageDisposed || previewFrozen) return;
    colors = readColors();
    updateCanvasColors();
  }, { signal });
  const selector = root.querySelector<HTMLSelectElement>('[data-theme-select]');
  const viewButton = root.querySelector<HTMLButtonElement>('[data-view-preferences]');
  const popover = root.querySelector<HTMLElement>('[data-view-popover]');
  const visibilityOptions = root.querySelector<HTMLFieldSetElement>('[data-wire-visibility]');
  const detailOptions = root.querySelector<HTMLFieldSetElement>('[data-node-detail]');
  const hiddenNote = root.querySelector<HTMLElement>('[data-wire-hidden-note]');
  const directOptions = root.querySelector<HTMLFieldSetElement>('[data-direct-preferences]');
  if (directOptions) {
    directOptions.hidden = false;
    const key = `nodel.konva.direct-style.v1:${window.location.origin}${storagePathname}`;
    try {
      const saved = window.localStorage.getItem(key);
      if (saved === 'straight' || saved === 'soft') directStyle = saved;
    } catch { /* Device preferences are optional. */ }
    for (const input of directOptions.querySelectorAll<HTMLInputElement>('[data-direct-style]')) {
      input.checked = input.value === directStyle;
      input.addEventListener('change', () => {
        if (!ownsStoragePath() || !input.checked || input.value === directStyle) return;
        directStyle = input.value as DirectStyle;
        try { window.localStorage.setItem(key, directStyle); } catch { /* Keep the in-memory choice. */ }
        for (const edge of edgeById.values()) updateWireGeometry(edge);
        wireLayer?.batchDraw();
        flushTraceGeometry();
      }, { signal });
    }
  }
  // The preference helper resolves the current URL. A retained view must
  // not read or overwrite preferences for the route that replaced it.
  const viewPrefs = ownsStoragePath() ? readViewPreferences() : readViewPreferences({ getItem: () => null });
  const snap = root.querySelector<HTMLInputElement>('[data-snap-to-guides]');
  snapToGuides = viewPrefs.snapToGuides === true;
  if (snap) {
    snap.checked = snapToGuides;
    snap.addEventListener('change', () => {
      snapToGuides = snap.checked;
      if (ownsStoragePath()) saveViewPreferences({ ...readViewPreferences(), snapToGuides });
    }, { signal });
  }
  const fade = root.querySelector<HTMLInputElement>('[data-wire-fade]');
  if (fade) fade.checked = viewPrefs.fade ?? (viewPrefs.wireVisibility !== 'full');
  if (directStyle === 'soft') {
    root.querySelector('#topology-soft')?.removeAttribute('hidden');
    root.querySelector('[data-more-styles]')?.setAttribute('aria-expanded', 'true');
  }
  wireVisibility = viewPrefs.wireVisibility;
  nodeDetail = viewPrefs.nodeDetail;
  if (visibilityOptions) visibilityOptions.hidden = !readablePortsEnabled;
  if (detailOptions) detailOptions.hidden = !readablePortsEnabled;
  const renderViewChoices = () => {
    const all = wireVisibility === 'adaptive' || wireVisibility === 'full';
    if (fade) fade.disabled = !all;
    root.querySelectorAll<HTMLInputElement>('[data-wire-visibility-choice]').forEach(input => { input.checked = input.value === (all ? 'all' : wireVisibility); });
    root.querySelectorAll<HTMLInputElement>('[data-node-detail-choice]').forEach(input => { input.checked = nodeDetail === 'adaptive'; });
    if (hiddenNote) hiddenNote.hidden = wireVisibility !== 'hidden';
  };
  const applyNodeDetail = (detail: NodeDetail) => {
    nodeDetail = detail;
    const scale = stage?.scaleX() ?? 1;
    if (detail !== 'full') currentDetailBand = detailBand(scale);
    updateNodeDetailForScale(scale, true);
  };
  renderViewChoices();
  visibilityOptions?.addEventListener('change', () => {
    const mode = visibilityOptions.querySelector<HTMLInputElement>('[data-wire-visibility-choice]:checked')?.value;
    if (!ownsStoragePath() || !readablePortsEnabled || !mode) return;
    wireVisibility = mode === 'selected' || mode === 'hidden' ? mode : fade?.checked ? 'adaptive' : 'full';
    saveViewPreferences({ ...readViewPreferences(), wireVisibility, ...(fade ? { fade: fade.checked } : {}) });
    syncWirePresentation();
    renderViewChoices();
  }, { signal: rendererEvents.signal });
  root.querySelectorAll<HTMLInputElement>('[data-node-detail-choice]').forEach(input => input.addEventListener('change', () => {
    if (!ownsStoragePath() || !readablePortsEnabled) return;
    applyNodeDetail(input.checked ? 'adaptive' : 'full');
    saveViewPreferences({ ...readViewPreferences(), nodeDetail });
    renderViewChoices();
  }, { signal: rendererEvents.signal }));
  if (viewButton && popover) {
    const closePopover = (restoreFocus = false) => {
      popover.hidden = true;
      viewButton.setAttribute('aria-expanded', 'false');
      if (restoreFocus) viewButton.focus({ preventScroll: true });
    };
    dismissViewPopover = closePopover;
    const isViewFocus = (target: EventTarget | null) => target instanceof Element && !!target.closest('.view-preferences');
    const position = () => positionCanvasPopover(root, viewButton, popover);
    const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(position);
    resize?.observe(popover);
    root.querySelectorAll('.experiment-shell, .view-controls, [data-discovery-toggle]').forEach(element => resize?.observe(element));
    resize?.observe(root);
    signal.addEventListener('abort', () => resize?.disconnect(), { once: true });
    viewButton.addEventListener('click', () => {
      const open = popover.hidden;
      popover.hidden = !open;
      viewButton.setAttribute('aria-expanded', String(open));
      if (open) {
        position();
        [...popover.querySelectorAll<HTMLElement>('input:checked, select')].find(control => control.getClientRects().length > 0)?.focus();
      }
    }, { signal });
    root.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !popover.hidden) {
        event.preventDefault();
        event.stopPropagation();
        closePopover(true);
      }
    }, { capture: true, signal });
    document.addEventListener('focusin', event => {
      if (!popover.hidden && !isViewFocus(event.target)) closePopover();
    }, { signal });
    document.addEventListener('pointerdown', event => {
      if (!popover.hidden && event.target instanceof Node && !popover.contains(event.target) && !viewButton.contains(event.target)) closePopover();
    }, { signal, capture: true });
    window.addEventListener('resize', position, { signal });
    document.addEventListener('scroll', position, { signal, passive: true });
  }
  if (viewButton) viewButton.disabled = false;
  if (hosted) {
    selector?.closest('label')?.setAttribute('hidden', '');
    const observer = new MutationObserver(() => {
      if (previewFrozen || pageDisposed) return;
      colors = readColors();
      updateCanvasColors();
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    signal.addEventListener('abort', () => observer.disconnect(), { once: true });
    return;
  }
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
  }, { signal });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted && preference === 'system') setPreference('system');
  }, { signal });
  window.addEventListener('storage', (event) => {
    if (event.key === THEME_STORAGE_KEY || event.key === null) setPreference(getStoredTheme() ?? 'system');
  }, { signal });
  selector?.addEventListener('change', () => {
    if (selector.value === 'system') {
      try { window.localStorage.removeItem(THEME_STORAGE_KEY); } catch { /* Preference storage is optional. */ }
      setPreference('system');
    } else if (isNodelTheme(selector.value)) {
      storeTheme(selector.value);
      setPreference(selector.value);
    }
  }, { signal });
}

function drawWirePath(context: Konva.Context, curves: readonly Curve[], dashed = false): void {
  const { start } = curves[0]!;
  context.beginPath();
  context.moveTo(start.x, start.y);
  for (const { start, control1, control2, end } of curves) {
    // A retained run is represented by a cubic even when exactly straight.
    // Native lines avoid flattening long dashed cubics at every drag sample.
    // Keep actual bends, reversals, and the canonical hit path untouched.
    if (dashed && ((start.x === control1.x && start.x === control2.x && start.x === end.x &&
        monotone(start.y, control1.y, control2.y, end.y)) ||
        (start.y === control1.y && start.y === control2.y && start.y === end.y &&
        monotone(start.x, control1.x, control2.x, end.x)))) context.lineTo(end.x, end.y);
    else context.bezierCurveTo(control1.x, control1.y, control2.x, control2.y, end.x, end.y);
  }
}

const monotone = (a: number, b: number, c: number, d: number) =>
  (a <= b && b <= c && c <= d) || (a >= b && b >= c && c >= d);

function drawArrow(context: Konva.Context, { tip, left, right }: NonNullable<ReturnType<typeof curveArrow>>): void {
  context.beginPath();
  context.moveTo(tip.x, tip.y);
  context.lineTo(left.x, left.y);
  context.lineTo(right.x, right.y);
  context.closePath();
}

function updateWireGeometry(edge: FixtureEdge): boolean {
  // A progressive cut can retire an attachment one batch before its wire.
  // Do not paint or pick stale endpoints while the socket is absent.
  if (!hasMountedRouteSockets(edge)) {
    if (!wireGeometry.delete(edge.id)) return false;
    wirePicking.remove(edge.id);
    localFraming?.removeRoute(edge.id);
    if (paintedTrace.edgeIds.has(edge.id)) traceGeometryDirty = true;
    return true;
  }
  const id = edge.id;
  const geometry = renderedWire(directCurves(edge, nodeById, directStyle));
  const previous = wireGeometry.get(id);
  const sameInk = previous && sameWireGeometry(previous.curves, geometry.curves) && sameArrow(previous.arrow, geometry.arrow);
  // Keep press-time identities stable if an enrichment batch touched a card
  // but didn't actually change the displayed endpoints.
  if (sameInk) return false;
  wireGeometry.set(id, geometry);
  routeRevision++;
  wirePicking.update(id, geometry);
  localFraming?.updateRoute(id, geometry.curves, geometry.arrow);
  if (paintedTrace.edgeIds.has(id)) traceGeometryDirty = true;
  return true;
}

function wireOutsideViewport(id: string): boolean {
  const box = wirePicking.bounds(id);
  if (!box) return false;
  if (outsideViewport(box.x, box.y, box.width, box.height)) return true;
  // A long dogleg often encloses the entire viewport without painting a
  // single pixel there. Cull only if every cubic hull misses the padded view.
  const view = paintWindow, path = wireGeometry.get(id);
  if (!viewportDrawable || !view || !path || path.curves.length < 2) return false;
  for (const { start: a, control1: b, control2: c, end: d } of path.curves) {
    if (Math.max(a.x, b.x, c.x, d.x) >= view.left && Math.min(a.x, b.x, c.x, d.x) <= view.right &&
        Math.max(a.y, b.y, c.y, d.y) >= view.top && Math.min(a.y, b.y, c.y, d.y) <= view.bottom) return false;
  }
  return true;
}

function flushTraceGeometry(): void {
  if (!traceGeometryDirty) return;
  traceGeometryDirty = false;
  traceLayer?.drawScene();
}

function wireRoutingStatus() {
  const pending = Math.max(0, edgeById.size - wireGeometry.size);
  const gesture = !!layoutLease || canvasGestureBusy() || canvasInput?.hasPress() === true;
  return { ready: !pending && routeDrawnAt !== null && !previewFrozen && !pageDisposed && !gesture, pending,
    stylePending: false, gesture, revision: routeRevision, readyAtMs: routeDrawnAt, lastRouteDrawAtMs: routeDrawnAt,
    mounted: edgeById.size, failures: {}, style: directStyle };
}

function publishRouteStatus(): void {
  if (pageDisposed) return;
  const status = wireRoutingStatus();
  const ready = String(status.ready), detail = JSON.stringify(status);
  if (stageHost.dataset.routeReady !== ready) stageHost.dataset.routeReady = ready;
  if (stageHost.dataset.routeStatus !== detail) stageHost.dataset.routeStatus = detail;
}

function hasMountedRouteSockets(edge: FixtureEdge): boolean {
  return hasRouteSocket(nodeById.get(edge.from.nodeId), edge.from.portId) && hasRouteSocket(nodeById.get(edge.to.nodeId), edge.to.portId);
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

function paintCurves(context: Konva.Context, curves: readonly Curve[], color: string, width: number, dashed = false): void {
  context.strokeStyle = color;
  context.lineWidth = width;
  drawWirePath(context, curves, dashed);
  context.stroke();
}

function paintWire(context: Konva.Context, edge: FixtureEdge, selected = false): void {
  const geometry = wireGeometry.get(edge.id);
  if (!geometry) return;
  const presentationKey = wirePresentationKey(!!edge.historical, sampleForEdge(edge)?.status);
  const synthetic = edge.bindingKind === undefined && edge.ownerId === undefined && edge.rememberedAssignment === undefined;
  const pattern = wirePaintPattern(presentationKey, synthetic);
  const core = wireColor(edge);
  const opacity = wireOpacity(wireStates[presentationKey], selected);
  let coreWidth = 1.6;
  context.save();
  if (opacity !== 1) context.globalAlpha *= opacity;
  if (pattern === 'dashed' || pattern === 'dotted') {
    const scale = stage?.scaleX() ?? 1;
    const dotted = pattern === 'dotted';
    context.setLineDash(dotted
      ? [inkWidth(0.8, 0.7, 1.2, scale), inkWidth(6, 5.5, 10, scale)]
      : [inkWidth(6, 4, 18, scale), inkWidth(4, 3, 12, scale)]);
    context.lineCap = dotted ? 'round' : 'butt';
    if (selected) paintCurves(context, geometry.curves, colors.selection, dotted ? inkWidth(4, 3, 5, scale) : inkWidth(6, 3, 8, scale), true);
    paintCurves(context, geometry.curves, core, selected ? inkWidth(dotted ? 2.8 : 2, 1.1, 3, scale) : coreWidth, true);
    if (geometry.arrow) {
      context.setLineDash([]);
      drawArrow(context, geometry.arrow);
      context.fillStyle = core;
      context.fill();
    }
    context.restore();
    return;
  }
  context.setLineDash([]);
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
  context.restore();
}

let paintWindow: (Rect & { width: number; height: number }) | undefined;
const broadPadding = 80, inkPadding = 20;
function outsideViewport(x: number, y: number, width: number, height: number): boolean {
  if (!stage || !viewportDrawable) return false;
  // Stage._resizeDOM may synchronously draw before our change listener runs.
  if (!paintWindow || paintWindow.width !== stage.width() || paintWindow.height !== stage.height()) {
    const scale = stage.scaleX();
    if (!(scale > 0) || scale !== stage.scaleY() || stage.rotation() || stage.skewX() || stage.skewY() || stage.offsetX() || stage.offsetY()) return false;
    // Allow for shadows, external socket hit disks, stroke joins and rounding.
    const pad = broadPadding * scale + 12;
    paintWindow = { width: stage.width(), height: stage.height(), left: (-stage.x() - pad) / scale, top: (-stage.y() - pad) / scale,
      right: (stage.width() - stage.x() + pad) / scale, bottom: (stage.height() - stage.y() + pad) / scale };
  }
  return x > paintWindow.right || y > paintWindow.bottom || x + width < paintWindow.left || y + height < paintWindow.top;
}

type BoundsOptions = NonNullable<Parameters<Konva.Group['getClientRect']>[0]>;

/** makeCard keeps the header, glyph, divider and single-line text inside the
 * body. Only socket circles extend beyond it. Use those boundaries directly
 * instead of walking every descendant and allocating a matrix per child.
 * Complex cards use Konva. Never retain stale bounds across port edits. */
class ViewportCard extends Konva.Group {
  override getClientRect(options: BoundsOptions = {}) {
    const id = this.id(), card = cardShapes.get(id), rows = socketRows.get(id);
    if (!card?.rect.visible() || card.rect.parent !== this || overflowRails.has(id) ||
        this.children.length !== 6 + Number(resizeGrips.has(id)) + 2 * (rows?.size ?? 0) || card.title.text().includes('\n') ||
        card.status.text().includes('\n')) return super.getClientRect(options);
    const box = card.rect.getClientRect({ ...options, skipTransform: true });
    let right = box.x + box.width;
    if (rows) for (const { socket, label } of rows.values()) {
      if (label.text().includes('\n')) return super.getClientRect(options);
      if (!socket.visible()) continue;
      const radius = socket.radius() + (!options.skipStroke && socket.hasStroke() ? socket.strokeWidth() / 2 : 0);
      box.x = Math.min(box.x, socket.x() - radius);
      right = Math.max(right, socket.x() + radius);
    }
    box.width = right - box.x;
    return options.skipTransform ? box : this._transformedRect(box, options.relativeTo);
  }

  private outside(): boolean {
    const body = cardShapes.get(this.id())?.rect;
    if (!body) return false;
    const x = this.x(), y = this.y();
    if (outsideViewport(x, y, body.width(), body.height())) return true;
    const view = paintWindow;
    if (!viewportDrawable || !view) return false;
    // Only measure edge candidates. Keep 20 world units plus 12 screen pixels
    // around the ink for socket hits, selection rings and shadow falloff.
    const inset = broadPadding - inkPadding;
    const left = view.left + inset, top = view.top + inset;
    const right = view.right - inset, bottom = view.bottom - inset;
    if (x <= right && y <= bottom && x + body.width() >= left && y + body.height() >= top) return false;
    const box = this.getClientRect({ skipTransform: true });
    return x + box.x > right || y + box.y > bottom || x + box.x + box.width < left || y + box.y + box.height < top;
  }

  override drawScene(...args: Parameters<Konva.Group['drawScene']>): this {
    if (args[0] === cardLayer?.getCanvas()) this.syncVisibleRows();
    return args[0] && args[0] === cardLayer?.getCanvas() && this.outside() ? this : super.drawScene(...args);
  }

  override drawHit(...args: Parameters<Konva.Group['drawHit']>): this {
    if (args[0] === cardLayer?.getHitCanvas()) this.syncVisibleRows();
    return args[0] && args[0] === cardLayer?.getHitCanvas() && this.outside() ? this : super.drawHit(...args);
  }

  private syncVisibleRows(): void {
    const node = nodeById.get(this.id());
    if (!node?.footprint) return;
    cardLayer?.withoutAutoDraw(() => {
      syncMaterializedRows(node, this);
      syncResizeGrip(node, this);
    });
  }
}

class ViewportWire extends Konva.Shape {
  override drawScene(...args: Parameters<Konva.Shape['drawScene']>): this {
    return args[0] && args[0] === wireLayer?.getCanvas() && wireOutsideViewport(this.id()) ? this : super.drawScene(...args);
  }

  override drawHit(...args: Parameters<Konva.Shape['drawHit']>): this {
    return args[0] && args[0] === wireLayer?.getHitCanvas() && wireOutsideViewport(this.id()) ? this : super.drawHit(...args);
  }
}

function makeWire(edge: FixtureEdge): Konva.Shape {
  const shape = new ViewportWire({
    id: edge.id,
    name: 'topology-wire',
    listening: wireHitEnabled(edge.id),
    stroke: wireColor(edge),
    strokeWidth: 1.6,
    hitStrokeWidth: WIRE_HIT_WIDTH,
    sceneFunc(context) {
      if (!wireHitEnabled(edge.id)) return;
      const dim = directNeighbours.size && !directNeighbours.has(edge.id);
      if (dim) { context.save(); context.globalAlpha *= 0.18; }
      paintWire(context, edge);
      if (dim) context.restore();
    },
    hitFunc(context, self) {
      const geometry = wireGeometry.get(edge.id);
      if (!geometry) return;
      drawWirePath(context, geometry.curves);
      context.strokeShape(self);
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
  wireShapes.set(edge.id, shape);
  shape.on('click tap', (event: Konva.KonvaEventObject<MouseEvent | TouchEvent>) => {
    event.cancelBubble = true;
    // Physical input belongs to the press/release picker (including shared
    // branches). An explicit Konva activation names an exact shape instead.
    if (event.evt.isTrusted || canvasInput?.hasPress()) return;
    if (canUseCanvasInput() && wireHitEnabled(edge.id) && canvasInput?.allowsClick(event.evt) &&
        ((event.evt as MouseEvent).button ?? 0) === 0) setSelection({ trace: { edgeId: edge.id } });
  });
  return shape;
}

/** Use the existing scene shape for the socket and its ring; never affect hit ink. */
function paintSocket(context: Konva.Context, shape: Konva.Shape): void {
  const socket = shape as Konva.Circle;
  const nodeId = socket.getParent()?.id();
  const portId = socket.getAttr('portId') as string | undefined;
  const node = nodeId ? nodeById.get(nodeId) : undefined;
  const endpointFault = node && portId ? faultOnPort(node, portId) : undefined;
  const overflowFaults = Number(socket.getAttr('faultCount') ?? 0);
  const faultColor = endpointFault || overflowFaults ? bindingFaultInk() : undefined;
  if (socket.getAttr('connectionSelected')) {
    const width = inkWidth(1.8, 0.8, 2.5, stage?.scaleX() ?? 1);
    context.beginPath();
    context.arc(0, 0, socket.radius() + (socket.strokeWidth() + width) / 2, 0, 2 * Math.PI);
    context.strokeStyle = colors.selection;
    context.lineWidth = width;
    context.stroke();
  }
  // Draw the fault ring after selection so selected trace ink cannot hide it.
  if (faultColor) {
    const width = inkWidth(2, 1.5, 2.5, stage?.scaleX() ?? 1);
    context.beginPath();
    context.arc(0, 0, socket.radius() + (socket.strokeWidth() + width) / 2 + inkWidth(.5, .5, .5, stage?.scaleX() ?? 1), 0, 2 * Math.PI);
    context.strokeStyle = faultColor;
    context.lineWidth = width;
    context.stroke();
  }
  context.beginPath();
  context.arc(0, 0, socket.radius(), 0, 2 * Math.PI);
  context.closePath();
  context.fillStrokeShape(socket);
}

function faultOnPort(node: FixtureNode, portId: string): WiringSample | undefined {
  for (const id of portIncidentEdges.get(node.id)?.get(portId) ?? []) {
    const edge = edgeById.get(id);
    if (!edge || edge.historical) continue;
    const ownerEndpoint = edge.bindingKind === 'event' ? edge.to : edge.from;
    if (ownerEndpoint.nodeId !== node.id || ownerEndpoint.portId !== portId) continue;
    const sample = sampleForEdge(edge);
    if (sample && bindingRuntimeFault(sample)) return sample;
  }
  return undefined;
}

function overflowFaultCount(node: FixtureNode, side: PortSide, direction: OverflowDirection, role: TakeoffRole): number {
  const footprint = node.footprint;
  const owner = ownerDiagnostics(node);
  const wires = node.logicalKey && diagnosticWires.get(node.logicalKey);
  if (!footprint || !owner || !wires) return 0;
  let count = 0;
  for (const assignment of indexDiagnosticSamples(owner.samples).faults) for (const id of wires.get(assignment) ?? []) {
    const edge = edgeById.get(id);
    if (!edge || edge.historical) continue;
    const endpoint = edge.bindingKind === 'event' ? edge.to : edge.from;
    if (endpoint.nodeId !== node.id) continue;
    const attachment = footprint.attachment(endpoint.portId);
    if (!attachment || !('role' in attachment) || attachment.side !== side || attachment.direction !== direction || attachment.role !== role) continue;
    count += 1;
  }
  return count;
}

function setSocketSelection(socket: Konva.Circle, selected: boolean): boolean {
  const attrs = socket.getAttrs();
  if (attrs.connectionSelected === selected) return false;
  // Custom scene-only metadata, not a Konva geometry change. Using setAttr
  // here would request a full automatic scene + hit redraw for each layer.
  attrs.connectionSelected = selected;
  return true;
}

function presenceText(node: FixtureNode): string | undefined {
  const presence = ownerDiagnostics(node)?.presence;
  return presence && presencePresentation(presence).label;
}

const statusText = (node: FixtureNode) => presenceText(node) ?? node.displayQualifier ?? node.displayStatus ?? (node.status === 'online' ? 'Online' : 'Standby');

function syncCardStatus(node: FixtureNode, shapes: CardShapes): void {
  const subtitle = statusText(node);
  shapes.status.text(subtitle);
  shapes.statusBarWidth = approximateLabelBarWidth(subtitle, shapes.status.width(), shapes.status.fontSize());
  const statusTreatment = adaptiveLabelBands.treatment('status', stage?.scaleX() ?? 1, shapes.status.width(), shapes.status.fontSize());
  shapes.statusTreatment = nodeDetail === 'full' ? 'text' : statusTreatment;
  shapes.status.visible((nodeDetail === 'full' || shapes.statusTreatment === 'text') && Boolean(subtitle));
}
const statusDot = (node: FixtureNode) => node.statusKind === 'local' || (!node.statusKind && node.status === 'online') ? '#39a779' : '#d79a3b';
function makePortRow(group: Konva.Group, node: FixtureNode, port: FixtureNode['ports'][number], y: number): PortRow {
  const { side } = port;
  const bounds = portLabelBounds(node.width, side, false);
  const label = new Konva.Text({
    x: bounds.x, y: y - 7, width: bounds.width,
    align: side === 'left' ? 'left' : 'right', text: port.label,
    fontFamily: 'system-ui, sans-serif', fontSize: 11, listening: false, ellipsis: true, wrap: 'none', name: 'topology-port-label'
  });
  const socket = new Konva.Circle({ x: side === 'left' ? 0 : node.width, y, radius: 4, strokeWidth: 1.5, listening: false, sceneFunc: paintSocket });
  const row: PortRow = { label, socket, port, barWidth: approximateLabelBarWidth(port.label, bounds.width, 11), treatment: adaptiveLabelBands.treatment('port', stage?.scaleX() ?? 1, bounds.width, label.fontSize()) };
  bindPortRow(node, row, port);
  group.add(label, socket);
  return row;
}

function bindPortRow(node: FixtureNode, row: PortRow, port: FixtureNode['ports'][number]): void {
  if (row.port.id !== port.id) socketGesture.cancelSlot(row);
  row.port = port;
  row.label.text(port.label).fill(cardSecondaryText(node));
  row.barWidth = approximateLabelBarWidth(port.label, row.label.width(), 11);
  row.label.setAttr('adaptiveBarWidth', row.barWidth);
  row.treatment = adaptiveLabelBands.treatment('port', stage?.scaleX() ?? 1, row.label.width(), row.label.fontSize());
  row.label.visible(nodeDetail === 'full' || row.treatment === 'text');
  row.socket.name(`socket-${node.id}-${port.id}`);
  row.socket.setAttrs({ localKind: port.localKind, portId: port.id, accessibleDescription: port.label });
  const appearance = socketColor(port);
  row.socket.fill(appearance.fill).stroke(appearance.stroke);
  setSocketSelection(row.socket, paintedTrace.ports.get(node.id)?.has(port.id) ?? false);
  let rows = socketRows.get(node.id);
  if (!rows) socketRows.set(node.id, rows = new Map<string, PortRow>());
  rows.set(port.id, row);
}

function footprintPortY(footprint: CardFootprint, port: FixtureNode['ports'][number], row: number): number {
  const attachment = footprint.attachment(port.id);
  return attachment && 'compact' in attachment && attachment.compact ? footprint.compactRowCenter() : portRowCenter(row);
}

function positionRows(node: FixtureNode, visit: (port: FixtureNode['ports'][number], y: number) => void): void {
  const footprint = node.footprint;
  if (footprint) {
    for (const side of PORT_SIDES) {
      let row = 0;
      for (const port of footprint.visible(side)) visit(port, footprintPortY(footprint, port, row++));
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

type CanvasPressKind = 'native' | 'socket' | 'wire' | 'control' | 'card' | 'marquee' | 'pan' | 'resize' | 'blocked';
type WireHit = { edge: FixtureEdge; identity: string };

function wireTargets(point: Point, target: Konva.Shape | null): WireHit[] | undefined {
  if (!stage || !target?.hasName('topology-wire')) return;
  const world = stage.getAbsoluteTransform().copy().invert().point(point);
  const ids = wirePicking?.at(world, id => wireHitEnabled(id) ? wireGeometry.get(id) : undefined) ?? [target.id()];
  return ids.flatMap(id => {
    const edge = edgeById.get(id);
    return edge && wireGeometry.has(id) && wireHitEnabled(id) ? [{ edge, identity: bindingIdentity(edge) }] : [];
  });
}

interface CanvasPress {
  readonly kind: CanvasPressKind;
  readonly origin: PointerEvent;
  readonly start: Point;
  readonly additive: boolean;
  readonly target?: Konva.Shape | null;
  readonly wireHits?: ReadonlyMap<string, string> | undefined;
  readonly inspectionRevision: number;
  readonly cardId?: string;
  readonly titleHref?: string | undefined;
  readonly hostHref?: string | undefined;
  readonly camera: Readonly<Konva.Transform>;
  readonly selectedAtStart?: ReadonlySet<string>;
  readonly socket?: NonNullable<ReturnType<typeof socketAtPoint>>;
  compatibilityOrigin?: MouseEvent | TouchEvent;
  nativeDrag?: Konva.Group | Konva.Stage;
  nativePosition?: Point;
  inverse?: Konva.Transform;
  clientScale?: Point;
  nativeDelta?: Point;
  moved: boolean;
  move?: SelectionMoveSession | undefined;
  resize?: ReturnType<typeof beginFootprintResize>;
  pending?: Point | undefined;
}

function isCanvasControl(shape: Konva.Shape | null): boolean {
  return !!shape && (shape.hasName('topology-wire') || !!shape.findAncestor('.remove-saved-card') ||
    !!shape.findAncestor((node: Konva.Node) => node.name().startsWith('overflow-rail-')));
}

function refreshAreas(): void {
  if (!areas || layoutLease || previewFrozen || pageDisposed) return;
  areas.refresh();
  const note = root.querySelector<HTMLElement>('[data-arrange-areas]');
  if (note) note.hidden = !rememberedState?.areas.size;
}

/** Area commands share the scene lease, durable revision check and recovery
 * shell with card edits. Never publish a draft or inverse on a failed write. */
function changeArea(before: LayoutArea | undefined, after: LayoutArea | undefined,
  inverse?: ReplayableArea, done?: () => void): boolean {
  const state = rememberedState;
  const id = (after ?? before)?.id;
  const active = sceneGenerationActive;
  if (!id || !state || !canUseCanvasInput('layout') || state.loading || state.conflicted || canvasGestureBusy()) return false;
  const current = () => active() && (!inverse || layoutUndo === inverse) &&
    sameRememberedRow(state.areas.get(id) ?? null, before ?? null);
  if (!current()) { announceLayoutUndo?.('Cannot edit: the area changed.'); return false; }
  const delta = { areas: new Map([[id, after ?? null]]) };
  return layoutShell()?.saveGroupLayout(async temporary => {
    const unsaved = temporary || state.temporaryLayout;
    let publicationFailure: LayoutCommandResult | undefined;
    const result = await runLayoutCommand<LayoutCommandResult>(active, check => {
      if (!current() || !check()) return { status: 'obsolete' };
      return unsaved ? state.validateTemporaryLayout(delta) : state.commitLayout(delta, () => check() && current());
    }, localOnly => {
      const publication = state.publishLayout(delta, localOnly);
      if (publication.status !== 'published') { publicationFailure = publication; return; }
      areas?.cancel();
      invalidateCardMovement();
      if (inverse) done?.();
      else {
        layoutUndo = { kind: 'area', before, after };
        announceLayoutUndo?.(`${!after ? 'Area deleted' : before ? 'Area updated' : 'Area created'} · Undo`);
      }
    }, unsaved, true);
    const outcome = publicationFailure ?? result;
    if (unsaved && active() && outcome.status === 'failed' && outcome.warning.section === 'areas') {
      announceLayoutUndo?.(outcome.warning.code === 'limit' ? 'Area limit reached. No area change was applied.' : 'Invalid area edit. No area change was applied.');
    }
    return outcome;
  }, 'area') ?? false;
}

function installCanvasInput(beginMove: BeginSelectionMove) {
  let press: CanvasPress | undefined;
  let frame: number | undefined;
  let suppressNative = false;
  let controlEvent: PointerEvent | undefined;
  let gripClick: { nodeId: string; event: PointerEvent } | undefined;

  const down = (event: PointerEvent) => {
    if (!event.isPrimary || press || areas?.busy) { event.preventDefault(); event.stopPropagation(); return; }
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
    const group = target?.findAncestor('.topology-card') as Konva.Group | undefined;
    const grip = event.button === 0 && group && stage.scaleX() >= MIN_RESIZE_GRIP_SCALE && target === resizeGrips.get(group.id());
    const resize = grip && canUseCanvasInput('layout') ? beginFootprintResize(group.id()) : undefined;
    if (!resize) gripClick = undefined;
    const socket = event.button === 0 ? socketAtPoint(point, target) : undefined;
    const wireHits = event.button === 0 && !socket ? wireTargets(point, target) : undefined;
    if (areas && !target && !wireHits && !socket && !spacePress && areas.down(event, point)) {
      suppressNative = true;
      // A wheel queued before down must not change the captured transform,
      // even if the area press finishes before that frame runs.
      pendingWheelZoom = undefined;
      focusCanvasFromPointer();
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (group || socket || wireHits) areas?.cancel();
    const kind = grip ? resize ? 'resize' : 'blocked' : socket ? 'socket' : wireHits ? 'wire' : event.button === 0 && isCanvasControl(target) ? 'control' : !select ? 'native'
      : group ? 'card' : !target ? spacePress ? 'pan' : 'marquee' : 'blocked';
    suppressNative = kind !== 'native';
    socketGesture.begin(event, socket);
    press = { kind, origin: event, start: point, additive: event.shiftKey, target,
      wireHits: wireHits && new Map(wireHits.map(({ edge, identity }) => [edge.id, identity])), inspectionRevision: inspection.revision,
      ...(resize ? { resize } : {}),
      camera: stage.getAbsoluteTransform().copy(),
      ...(kind === 'native' && group ? { titleHref: cardTitleAt(group, point)?.href } : {}),
      ...(group && (kind === 'native' || kind === 'card') ? { hostHref: hostGlyphAt(group, point)?.href } : {}),
      ...(socket ? { socket, cardId: socket.nodeId } : group ? { cardId: group.id() } : {}),
      ...(kind === 'card' || kind === 'marquee' ? { selectedAtStart: moveSelection.snapshot.selected } : {}), moved: false };
    watchPress();
    publishRouteStatus();
    if (kind === 'native' || (kind === 'socket' && !select)) {
      const nativeDrag = group ?? stage;
      press.nativeDrag = nativeDrag;
      press.nativePosition = nativeDrag.position();
      if (group) press.inverse = stage.getAbsoluteTransform().copy().invert();
    }
    if (socket) press.inverse = stage.getAbsoluteTransform().copy().invert();
    if (group || socket || kind === 'pan') {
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
    if (kind === 'card' || kind === 'marquee' || kind === 'resize') press.inverse = stage.getAbsoluteTransform().copy().invert();
    if (kind === 'resize') stage.container().style.cursor = 'ns-resize';
    if (kind === 'marquee' || kind === 'pan') {
      finishPortWheel();
      moveSelection.beginGesture(kind, event.pointerId, point, event.shiftKey);
    }
    if (kind === 'card') moveSelection.beginGesture('move', event.pointerId, point, event.shiftKey);
  };
  const compatibilityDown = (event: MouseEvent | TouchEvent) => {
    const touch = 'touches' in event;
    if (previewFrozen || pageDisposed) {
      event.stopPropagation();
      if (touch && event.cancelable) event.preventDefault();
      return;
    }
    if (press && !press.compatibilityOrigin && (press.origin.pointerType === 'touch') === touch &&
      (touch ? event.touches.length === 1 : event.button === press.origin.button)) {
      press.compatibilityOrigin = event;
      if (press.kind === 'native' && press.origin.button !== 0) return;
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
    if (owner.resize) {
      owner.resize.update(owner.inverse!.point(point).y - owner.inverse!.point(owner.start).y);
      return;
    } else if (owner.kind === 'marquee') {
      const { rect, hits } = marquee(owner, point);
      const preview = new Set(hits);
      if (owner.additive) for (const id of owner.selectedAtStart ?? []) if (cardGroups.has(id)) preview.add(id);
      marqueePreview = preview;
      setMarqueeInk(rect);
    } else if (owner.kind === 'pan' && stage && panOrigin) {
      const origin = panOrigin.position;
      stage.position({ x: origin.x + point.x - owner.start.x, y: origin.y + point.y - owner.start.y });
      syncEdgeCamera(true);
    } else if (owner.move) {
      owner.move.update(owner.inverse!.point(point));
    }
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
  const socketInPressBasis = (owner: CanvasPress, event = owner.origin): CanvasPress['socket'] => {
    const hit = owner.socket;
    const group = hit && cardGroups.get(hit.nodeId);
    if (!hit || !group?.isVisible() || !owner.inverse || !owner.clientScale || socketRow(hit.nodeId, hit.portId) !== hit.slot) return;
    const world = owner.inverse.point(cardPointer(owner, event));
    return socketAtLocalPoint(hit.nodeId, group.getTransform().copy().invert().point(world)) === hit.slot ? hit : undefined;
  };
  const move = (event: PointerEvent) => {
    const owner = press;
    if (!owner || owner.origin.pointerId !== event.pointerId) return;
    if (owner.nativeDrag && owner.inverse && owner.clientScale) owner.nativeDelta = nativeDelta(owner, event);
    const startNative = () => {
      const origin = owner.compatibilityOrigin;
      if (!origin || !owner.nativeDrag || !stage || owner.nativeDrag.isDragging()) return;
      const pointerId = 'changedTouches' in origin ? origin.changedTouches[0]?.identifier : undefined;
      stage.setPointersPositions(origin);
      owner.nativeDrag.startDrag({ evt: origin, pointerId });
    };
    if (owner.kind === 'socket') {
      if (socketGesture.isArmed && !socketInPressBasis(owner)) socketGesture.cancel();
      const hit = socketGesture.move(event);
      // Preserve Pan's existing socket-to-single-card handoff. Select never
      // gives controls a native drag candidate.
      if (hit) startNative();
      return;
    }
    if (owner.kind === 'native') {
      if (!owner.moved && exceededPointerSlop(owner.origin, event)) {
        owner.moved = true;
        if (owner.origin.button === 0) startNative();
      }
      return;
    }
    crossThreshold(owner, event);
    if (!owner.moved || (!owner.move && !owner.resize && owner.kind !== 'pan' && owner.kind !== 'marquee')) return;
    owner.pending = owner.kind === 'card' || owner.kind === 'pan' || owner.resize ? cardPointer(owner, event) : canvasPoint(event);
    frame ??= requestAnimationFrame(() => {
      frame = undefined;
      if (press === owner && owner.pending) renderMove(owner, owner.pending);
    });
  };

  const release = (owner: CanvasPress) => {
    press = undefined;
    stopWatchingPress();
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    if (stageHost.hasPointerCapture?.(owner.origin.pointerId)) stageHost.releasePointerCapture(owner.origin.pointerId);
    queueMicrotask(publishRouteStatus);
  };
  const settlePan = (cancel: boolean) => {
    const origin = panOrigin;
    if (!origin || !stage) return;
    panOrigin = undefined;
    if (cancel) stage.position(origin.position);
    edgeNavigation?.setCameraMoving(false);
    syncEdgeCamera();
    // Scene-only camera paints do not rebuild Konva's hit buffers. The
    // settled camera must own the next physical card/wire interaction.
    cardLayer?.batchDraw();
    wireLayer?.batchDraw();
    setPersistenceGesture(activeDrags.size > 0);
    if (!cancel && (origin.position.x !== stage.x() || origin.position.y !== stage.y())) saveCamera();
  };
  const up = (event: PointerEvent) => {
    const owner = press;
    if (!owner || owner.origin.pointerId !== event.pointerId || !stage) return;
    const point = canvasPoint(event) ?? owner.pending ?? owner.start;
    const content = stage.getContent();
    const releasePoint = content.contains(document.elementFromPoint(event.clientX, event.clientY)) ? canvasPoint(event, true) : undefined;
    const target = releasePoint ? stage.getIntersection(releasePoint) : null;
    if (canUseCanvasInput()) crossThreshold(owner, event);
    else { cancel(event); return; }
    const camera = stage.getAbsoluteTransform().getMatrix();
    const sameCamera = owner.camera.getMatrix().every((value, index) => value === camera[index]);
    const clicked = !owner.moved && !Konva.isDragging() && sameCamera && owner.origin.button === event.button ? releasePoint : undefined;
    const mayInspect = owner.inspectionRevision === inspection.revision;
    const cardBody = (id: string): boolean => !!clicked && target === cardShapes.get(id)?.rect &&
      cardGroups.get(id)?.isVisible() === true && !socketAtPoint(clicked, target);
    if (owner.resize && owner.moved) renderMove(owner, cardPointer(owner, event));
    release(owner);
    queueMicrotask(resumeFootprintWork);
    if (owner.nativeDrag === stage && stage.isDragging()) stage.stopDrag(event);
    const native = activeCardMovement;
    if (owner.inverse && native?.native && owner.cardId === native.anchorId) {
      native.finish(nativeDelta(owner, event));
    }
    if (owner.resize) {
      const id = owner.cardId!;
      owner.resize.finish();
      if (clicked && target === owner.target) {
        const second = gripClick?.nodeId === id && gripClick.event.pointerType === event.pointerType &&
          event.timeStamp - gripClick.event.timeStamp <= 400 && !exceededPointerSlop(gripClick.event, event);
        gripClick = second ? undefined : { nodeId: id, event };
        if (second) announceFootprintResize(resizeCardPorts(id, { mode: 'expand' }));
      } else gripClick = undefined;
      refreshCanvasCursorAtPointer();
      return;
    }
    if (owner.kind === 'native') {
      if (!clicked || !mayInspect) return;
      if (!owner.target && !target && event.button === 0 && !owner.additive) { bindingChooser?.close(false); setSelection({}); return; }
      const node = owner.cardId ? nodeById.get(owner.cardId) : undefined;
      const group = owner.cardId ? cardGroups.get(owner.cardId) : undefined;
      if (!node || !group || !cardBody(node.id)) return;
      const hostLink = hostGlyphAt(group, clicked);
      if (owner.hostHref && hostLink?.href === owner.hostHref && (event.button === 0 || event.button === 1)) {
        navigateToHost(node, owner.hostHref);
        return;
      }
      const title = cardTitleAt(group, clicked);
      if (title?.href !== owner.titleHref) return;
      if (title && (event.button === 0 || event.button === 1)) { navigateToTitle(node, event); return; }
      if (event.button !== 0) return;
      setKeyboardCard(node.id);
      refreshActiveCardDescription();
      if (!owner.additive) { setTrace(); openBindingInspector({ nodeId: node.id }); }
      return;
    }
    if (owner.kind === 'socket') {
      const hit = socketGesture.finish(event, () => socketInPressBasis(owner, event));
      // Socket ownership has its own press-time coordinate basis so unrelated
      // resize/enrichment cannot move the logical port out from under a tap.
      if (hit && releasePoint && mayInspect) tracePort({ nodeId: hit.nodeId, portId: hit.portId }, hit.slot.port.label);
    } else if (owner.kind === 'wire' && clicked && mayInspect) {
      const hits = wireTargets(clicked, target);
      // Geometry and evidence may republish during a press. Both physical hit
      // tests must still identify exactly the same set of logical bindings.
      if (hits?.length && hits.length === owner.wireHits?.size && hits.every(({ edge, identity }) => owner.wireHits?.get(edge.id) === identity)) {
        const first = hits[0]!.edge;
        if (hits.length === 1) {
          const nodeId = first.ownerId ?? first.from.nodeId;
          setKeyboardCard(nodeId);
          openBindingInspector({ nodeId, binding: { id: first.id, identity: hits[0]!.identity } });
        } else openBindingChooser({ nodeId: first.from.nodeId, overlap: new Map(hits.map(({ edge, identity }) => [edge.id, identity])) });
      }
    } else if (owner.kind === 'control' && clicked && target && target === owner.target) {
      controlEvent = event;
      try { target.fire('click', { evt: event, target }, true); } finally { controlEvent = undefined; }
    } else if (owner.kind === 'marquee') {
      marqueePreview = undefined;
      setMarqueeInk();
      if (owner.moved) moveSelection.finishMarquee(event.pointerId, marquee(owner, point).hits);
      else {
        moveSelection.finishGesture(event.pointerId);
        if (clicked && !target && !owner.additive) {
          moveSelection.clear();
          if (mayInspect) { bindingChooser?.close(false); setSelection({}); }
        }
      }
    } else if (owner.kind === 'card') {
      if (owner.move) owner.move.finish(owner.inverse!.point(cardPointer(owner, event)));
      moveSelection.finishGesture(event.pointerId);
      if (owner.cardId && cardBody(owner.cardId)) {
        const group = cardGroups.get(owner.cardId);
        const hostLink = group && clicked ? hostGlyphAt(group, clicked) : undefined;
        if (clicked && mayInspect && owner.hostHref && hostLink?.href === owner.hostHref) {
          const node = nodeById.get(owner.cardId);
          if (node) { navigateToHost(node, owner.hostHref); return; }
        }
        moveSelection.clickCard(owner.cardId, owner.additive);
        setKeyboardCard(owner.cardId);
        refreshActiveCardDescription();
        if (!owner.additive && mayInspect) { setTrace(); openBindingInspector({ nodeId: owner.cardId }); }
      }
    } else if (owner.kind === 'pan') {
      if (owner.moved) renderMove(owner, cardPointer(owner, event));
      settlePan(false);
      moveSelection.finishGesture(event.pointerId);
      if (clicked && !target && mayInspect) bindingChooser?.close(false);
    }
  };
  const cancel = (event?: PointerEvent) => {
    const owner = press;
    if (event && owner?.origin.pointerId !== event.pointerId) return false;
    spacePress = undefined;
    gripClick = undefined;
    socketGesture.cancel();
    if (!owner) return false;
    suppressNative = true;
    release(owner);
    queueMicrotask(resumeFootprintWork);
    owner.move?.cancel();
    owner.resize?.cancel();
    if (owner.resize) refreshCanvasCursorAtPointer();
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
  const blur = (event: FocusEvent) => { cancelCanvasInput(event.currentTarget === stageHost ? event.relatedTarget : null); };
  // Delivery outside the stage is required only during an owned press.
  function watchPress() {
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', cancel, true);
    window.addEventListener('blur', blur);
  }
  function stopWatchingPress() {
    window.removeEventListener('pointermove', move, true);
    window.removeEventListener('pointerup', up, true);
    window.removeEventListener('pointercancel', cancel, true);
    window.removeEventListener('blur', blur);
  }
  const signal = rendererEvents.signal;
  stageHost.addEventListener('pointerdown', down, { capture: true, signal });
  stageHost.addEventListener('mousedown', compatibilityDown, { capture: true, signal });
  stageHost.addEventListener('touchstart', compatibilityDown, { capture: true, passive: false, signal });
  stageHost.addEventListener('lostpointercapture', cancel, { capture: true, signal });
  stageHost.addEventListener('blur', blur, { signal });
  return {
    cancel,
    bindingChanged(edge: FixtureEdge) {
      const socket = press?.socket;
      const keyboardSocket = spacePress?.trace?.port;
      const touches = (point: SocketId) => sameSocket(point, edge.from) || sameSocket(point, edge.to);
      // A slot may retain its identity while its binding is removed, added,
      // or retargeted. Disarm its tap/handoff without releasing pointer ownership.
      if (socket && touches(socket)) socketGesture.cancel();
      // Apply the same guard to held Space. Evidence-only promotion updates
      // the exact binding in place without calling bindingChanged.
      if (spacePress && keyboardSocket && touches(keyboardSocket)) spacePress.trace = undefined;
    },
    blocksCamera: () => !!press && (press.kind === 'card' || press.kind === 'marquee' || press.kind === 'pan' || press.kind === 'resize'),
    resizingCard: (id?: string) => !!press?.resize && (id === undefined || press.cardId === id),
    activeResize: () => press?.resize,
    ownsCard: (id: string) => press?.cardId === id || activeDrags.has(id),
    hasPress: () => press !== undefined,
    nativeCardDelta: (id: string) => press?.cardId === id ? press.nativeDelta : undefined,
    allowsClick: (event: Event) => event === controlEvent || (!suppressNative && !fromCompatibilityTouch(event)),
    dispose() { cancel(); stopWatchingPress(); }
  };
}

function syncPortLabelBounds(node: FixtureNode): void {
  const positioned = [...socketRows.get(node.id)?.values() ?? []];
  const layouts = portLabelLayouts(node.width, positioned.map(({ port, socket }) => ({ id: port.id, side: port.side, row: socket.y() })));
  for (const row of positioned) {
    const { port, socket } = row;
    const bounds = layouts.get(port.id)!;
    row.label.position({ x: bounds.x, y: socket.y() - 7 });
    row.label.width(bounds.width);
    row.barWidth = approximateLabelBarWidth(port.label, bounds.width, row.label.fontSize());
    row.label.setAttr('adaptiveBarWidth', row.barWidth);
  }
}

function refreshCanvasCursorAtPointer(): void {
  if (!stage) return;
  const pointer = stage.getPointerPosition();
  const content = stage.container();
  if (canvasInput?.resizingCard()) { content.style.cursor = 'ns-resize'; return; }
  if (!pointer) { content.style.cursor = ''; return; }
  const target = stage.getIntersection(pointer);
  const group = target?.findAncestor('.topology-card') as Konva.Group | undefined;
  const nextHoveredCardId = group?.id();
  if (hoveredCardId !== nextHoveredCardId) {
    hoveredCardId = nextHoveredCardId;
    if (!keyboardCardId) activePortId = undefined;
    refreshActiveCardDescription();
  }
  const hostLink = group && hostGlyphAt(group, pointer);
  setHoveredHost(hostLink ? group?.id() : undefined);
  if (!group) { content.style.cursor = target?.hasName('topology-wire') && wireHitEnabled(target.id()) ? 'pointer' : ''; return; }
  const local = group.getAbsoluteTransform().copy().invert().point(pointer);
  const isLink = moveSelection.tool === 'pan' && Boolean(cardTitleAt(group, pointer));
  content.style.cursor = stage.scaleX() >= MIN_RESIZE_GRIP_SCALE && target === resizeGrips.get(group.id()) ? 'ns-resize' : hostLink || isLink || Boolean(socketAtLocalPoint(group.id(), local)) ? 'pointer' : '';
}

function setHoveredHost(id?: string): void {
  if (hoveredHostId === id) return;
  const previous = hoveredHostId && cardShapes.get(hoveredHostId)?.host;
  hoveredHostId = id;
  if (previous) repaintHostGlyph(previous);
  const current = hoveredHostId && cardShapes.get(hoveredHostId)?.host;
  if (current) repaintHostGlyph(current);
  if (previous || current) cardLayer?.batchDrawScene();
}

function positionPortAtPoint(node: FixtureNode, x: number, y: number): FixtureNode['ports'][number] | undefined {
  return [...socketRows.get(node.id)?.values() ?? []].find(({ label, socket }) => {
    if (Math.abs(y - socket.y()) > 7) return false;
    return x >= label.x() && x <= label.x() + label.width();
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

function overflowSocketLayout(footprint: CardFootprint): string {
  return JSON.stringify(PORT_SIDES.flatMap(side => OVERFLOW_DIRECTIONS.flatMap(direction => roles.flatMap(role =>
    footprint.overflowCount(side, direction, role) > 0
      ? [[side, direction, role, footprint.overflowSocketOffset(side, direction, role)]] : []))));
}

function portsNeedingWindowGeometry(node: FixtureNode, moved: readonly string[], before: string): string[] {
  if (!moved.length) return [];
  return node.footprint && before !== overflowSocketLayout(node.footprint) ? node.ports.map(({ id }) => id) : [...moved];
}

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
    return { group: rail, label, countHit: hit, chevron, pageHit, sockets, socketHits };
  };
  for (const side of PORT_SIDES) {
    if (!rails[side] && footprint.overflowCount(side)) rails[side] = { above: makeRail(side, 'above'), below: makeRail(side, 'below') };
    for (const direction of OVERFLOW_DIRECTIONS) rails[side]?.[direction].group.moveToTop();
  }
  if (rails.left || rails.right) overflowRails.set(node.id, rails);
}

const hiddenPortDescription = (count: number, side: PortSide, direction: OverflowDirection) =>
  `${count} hidden ${side} ${count === 1 ? 'port' : 'ports'} ${direction} the window`;

function syncOverflowCountVisibility(rail: OverflowRail, scale: number, controls: boolean): void {
  const show = controls && (nodeDetail === 'full' || adaptiveLabelBands.treatment('port', scale, rail.label.width(), rail.label.fontSize()) === 'text');
  rail.label.visible(show);
  rail.countHit.listening(show);
}

function repaintOverflowRails(node: FixtureNode): void {
  const footprint = node.footprint;
  const rails = overflowRails.get(node.id);
  if (!footprint || !rails) return;
  for (const side of PORT_SIDES) {
    for (const direction of OVERFLOW_DIRECTIONS) {
      const rail = rails[side]?.[direction];
      if (!rail) continue;
      const count = footprint.overflowCount(side, direction);
      const detailControlsVisible = overflowControlsVisible(currentDetailBand, nodeDetail);
      rail.group.visible(count > 0 && detailControlsVisible);
      rail.group.listening(detailControlsVisible);
      if (!count) continue;
      rail.group.y(footprint.railTop(direction));
      const description = hiddenPortDescription(count, side, direction);
      rail.group.setAttr('accessibleDescription', `${description}. Open bindings.`);
      rail.countHit.setAttr('accessibleDescription', `${description}. Open bindings.`);
      rail.pageHit.setAttr('accessibleDescription', footprint.canScroll(side) ? `${description}. ${direction === 'above' ? 'Previous' : 'Next'} page.` : `${description}. Open bindings.`);
      rail.label.text(String(count)).fill(cardSecondaryText(node));
      syncOverflowCountVisibility(rail, stage?.scaleX() ?? 1, detailControlsVisible);
      rail.chevron.stroke(colors.muted);
      for (const role of roles) {
        const socket = rail.sockets[role];
        const hidden = footprint.overflowCount(side, direction, role);
        const offset = footprint.overflowSocketOffset(side, direction, role);
        socket.y(offset);
        rail.socketHits[role].y(offset - OVERFLOW_ROLE_HIT_HEIGHT / 2);
        socket.visible(hidden > 0);
        rail.socketHits[role].visible(hidden > 0);
        socket.stroke(colors.wire).fill(role === 'local' ? colors.wire : colors.surface);
      }
    }
  }
  syncOverflowFaults(node);
  paintRailSelection(node);
}

function syncOverflowFaults(node: FixtureNode): void {
  const footprint = node.footprint, rails = overflowRails.get(node.id);
  if (!footprint || !rails) return;
  for (const side of PORT_SIDES) for (const direction of OVERFLOW_DIRECTIONS) {
    const rail = rails[side]?.[direction];
    if (!rail) continue;
    for (const role of roles) {
      const hidden = footprint.overflowCount(side, direction, role);
      const faults = hidden ? overflowFaultCount(node, side, direction, role) : 0;
      const issue = faults ? `; ${faults} confirmed binding ${faults === 1 ? 'issue' : 'issues'}` : '';
      const description = `${hidden} hidden ${side} ${role === 'alias' ? 'remote aliases' : 'local endpoints'} ${direction} the window${issue}. Open bindings.`;
      // Metadata only; neither hit geometry nor shape order changes.
      const attrs = rail.sockets[role].getAttrs();
      attrs.faultCount = faults;
      attrs.accessibleDescription = rail.socketHits[role].getAttrs().accessibleDescription = description;
    }
  }
}
function paintRailSelection(node: FixtureNode): boolean {
  const rails = overflowRails.get(node.id);
  if (!rails || !node.footprint) return false;
  const selected = new Set<Konva.Circle>();
  for (const portId of paintedTrace.ports.get(node.id) ?? []) {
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

function syncMaterializedRows(node: FixtureNode, group: Konva.Group, force = false): void {
  const footprint = node.footprint!;
  let first = 0, end = Infinity;
  const camera = footprint.capacity > MAX_PORT_ROWS ? edgeCamera() : undefined;
  if (camera) {
    const overscan = 2;
    const screenLeft = camera.x + group.x() * camera.scale;
    if (screenLeft > camera.width + 20 || screenLeft + node.width * camera.scale < -20) end = 0;
    else {
      const top = (-camera.y / camera.scale - group.y() - portRowCenter(0)) / PORT_ROW_HEIGHT;
      const bottom = top + camera.height / camera.scale / PORT_ROW_HEIGHT;
      first = Math.max(0, Math.ceil(top) - overscan);
      end = Math.min(footprint.capacity, Math.floor(bottom) + 1 + overscan);
    }
  }
  const previous = materializedRowWindows.get(node.id);
  if (!force && previous?.footprint === footprint && previous.first === first && previous.end === end) return;
  materializedRowWindows.set(node.id, { footprint, first, end });
  const pools = footprintRowPools.get(node.id) ?? { left: [], right: [] };
  if (!footprintRowPools.has(node.id)) footprintRowPools.set(node.id, pools);
  socketRows.get(node.id)?.clear();
  for (const side of PORT_SIDES) {
    const pool = pools[side];
    let slot = 0;
    // A zero-row singleton has a rail-centred seat, half a row above row 0.
    for (const port of footprint.visible(side, first, end)) {
      const y = footprintPortY(footprint, port, first + slot);
      let row = pool[slot];
      if (!row) { row = makePortRow(group, node, port, y); pool.push(row); }
      else {
        bindPortRow(node, row, port);
        if (row.socket.y() !== y) {
          socketGesture.cancelSlot(row);
          row.label.y(y - 7);
          row.socket.y(y);
        }
      }
      slot++;
    }
    // Keep a small detached reserve to recycle while scrolling across either
    // end. Destroy excess objects rather than retaining the tallest old card.
    for (let i = slot; i < pool.length; i++) {
      const row = pool[i]!;
      socketGesture.cancelSlot(row);
      row.label.remove();
      row.socket.remove();
    }
    for (const { label, socket } of pool.splice(slot + 4)) { label.destroy(); socket.destroy(); }
    for (let i = 0; i < slot; i++) {
      const row = pool[i]!;
      if (!row.label.getParent()) group.add(row.label, row.socket);
    }
  }
  syncPortLabelBounds(node);
}

function syncFootprintRows(node: FixtureNode, group: Konva.Group): void {
  syncMaterializedRows(node, group, true);
  syncResizeGrip(node, group);
  refreshHoveredPortAfterGeometryChange(node, group);
  ensureOverflowRails(group, node);
  repaintOverflowRails(node);
}

function destroyFootprintRowPool(id: string): void {
  const pools = footprintRowPools.get(id);
  if (pools) for (const side of PORT_SIDES) for (const row of pools[side]) {
    socketGesture.cancelSlot(row);
    row.label.destroy(); row.socket.destroy();
  }
  footprintRowPools.delete(id);
  materializedRowWindows.delete(id);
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
    if (nodeId === keyboardCardId && activePortId && !logicalVisiblePort(node, activePortId)) {
      activePortId = undefined;
    }
    if (nodeId === keyboardCardId || nodeId === hoveredCardId) refreshActiveCardDescription();
    if (nodeId === (keyboardCardId ?? inspection.primary)) syncPortsControl();
    cardLayer?.batchDraw();
  }
  settleSceneWires(dirty);
  if (refreshChooser && changes.size) bindingChooser?.refreshIf(context => !context.overlap && !context.binding && changes.has(context.nodeId));
}

function flushPortWheel(): void {
  portWheelFrame = undefined;
  if (!canPagePorts()) { finishPortWheel(); return; }
  const changes = new Map<string, string[]>();
  for (const [id, windows] of pendingPortWindows) {
    const node = nodeById.get(id);
    const footprint = node?.footprint;
    if (!node || !footprint) continue;
    const beforeLayout = overflowSocketLayout(footprint);
    const moved = PORT_SIDES.flatMap(side => {
      const next = windows[side];
      return next === undefined ? [] : footprint.move(side, next);
    });
    if (moved.length) changes.set(id, portsNeedingWindowGeometry(node, moved, beforeLayout));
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
  if (!canPagePorts() || portWindowMode === 'chooser' || !localMode || event.ctrlKey || !viewportDrawable) return false;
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

const canPagePorts = () => !footprintBusy();

function turnPortPage(nodeId: string, side: PortSide, direction: OverflowDirection, byRow = false): void {
  const node = nodeById.get(nodeId);
  const footprint = node?.footprint;
  if (!node || !footprint?.canScroll(side) || !canPagePorts()) return;
  finishPortWheel();
  const beforeLayout = overflowSocketLayout(footprint);
  const delta = (direction === 'above' ? -1 : 1) * (byRow ? 1 : footprint.rows[side]);
  const moved = footprint.move(side, footprint.start(side) + delta);
  if (moved.length) updatePortWindows(new Map([[nodeId, portsNeedingWindowGeometry(node, moved, beforeLayout)]]));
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

let alignmentOverlay: ReturnType<typeof createAlignmentOverlay> | undefined;
let invalidateAlignmentCard: ((id: string) => void) | undefined;
let invalidateAlignmentView: (() => void) | undefined;

function alignmentCardRect(id: string): AlignmentRect | undefined {
  const group = cardGroups.get(id), body = cardShapes.get(id)?.rect;
  if (!stage || !group || group.getStage() !== stage || !group.isVisible() || body?.getParent() !== group) return;
  return { x: group.x(), y: group.y(), width: body.width(), height: body.height() };
}

function alignmentViewport(): AlignmentRect | undefined {
  if (!stage || !viewportDrawable) return;
  const scale = stage.scaleX();
  if (!(scale > 0) || scale !== stage.scaleY() || stage.rotation() || stage.skewX() || stage.skewY() || stage.offsetX() || stage.offsetY()) return;
  return { x: -stage.x() / scale, y: -stage.y() / scale, width: stage.width() / scale, height: stage.height() / scale };
}

function alignmentMoveBounds(members: readonly MoveMember[]): AlignmentRect | undefined {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const { node, before } of members) {
    const body = cardShapes.get(node.id)?.rect;
    if (!body) return;
    left = Math.min(left, before.x); top = Math.min(top, before.y);
    right = Math.max(right, before.x + body.width()); bottom = Math.max(bottom, before.y + body.height());
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

const sameAlignmentRect = (a: AlignmentRect | undefined, b: AlignmentRect | undefined): boolean =>
  a === b || !!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

function setAlignmentInk(ink?: GuideInk): void {
  const overlay = alignmentOverlay, layer = traceLayer;
  if (!overlay || !layer || !overlay.set(ink)) return;
  // Hiding wires must not hide the card movement overlay.
  layer.withoutAutoDraw(() => layer.visible(wireVisibility !== 'hidden' || !!ink));
  layer.batchDrawScene();
}

function settleSceneWires(ids: Iterable<string>): void {
  let changed = false;
  for (const id of ids) {
    const edge = edgeById.get(id);
    if (!edge) continue;
    changed = updateWireGeometry(edge) || changed;
  }
  if (changed) {
    wireLayer?.batchDraw();
    flushTraceGeometry();
    publishRouteStatus();
  }
}

function settleMovedCards(members: readonly MoveMember[], positions: readonly MovedCardPosition[], unresolvedPins?: ReadonlySet<string>, alreadySaved = false): void {
  const durable = new Map<string, SessionCardPosition>();
  members.forEach(({ node }, i) => {
    const { x, y, pinned } = positions[i]!;
    if (pinned) pinnedCardIds.add(node.id); else pinnedCardIds.delete(node.id);
    if (rememberedOccupancy) syncEdgeCardGeometry(node);
    if (node.logicalKey) durable.set(node.logicalKey, { x, y, pinned });
  });
  if (!rememberedState) syncEdgeCardGeometry();
  if (rememberedState) { if (!alreadySaved) rememberedState.operatorLayoutSettled({ positions: durable }, unresolvedPins); }
  else if (sessionLayoutWriter && !alreadySaved) {
    for (const { id } of positions) pendingSessionMoveIds.add(id);
    sessionLayoutWriter.schedule();
  }
}

function recordSettledMove(members: readonly MoveMember[], before: readonly MovedCardPosition[], after: readonly MovedCardPosition[],
  pendingPins = new Map<string, string>()): void {
  const blockedWindows = new Map<FixtureNode, { window: CardFootprint; preference: FootprintPreference }>();
  // Snapshot both kinds of waiters before the deferred fit pass runs: a
  // constrained card can leave its blocker just as the blocker can leave it.
  const waiters = new Set<string>();
  for (const { node } of members) {
    if (footprintBlockers.has(node.id)) waiters.add(node.id);
    for (const blocked of blockedByCard.get(node.id) ?? []) waiters.add(blocked);
  }
  for (const id of waiters) {
    const node = nodeById.get(id);
    if (node?.footprint) blockedWindows.set(node, { window: node.footprint, preference: footprintPreferenceFor(node) });
  }
  const completed: ReplayableMovement = {
    kind: 'move',
    record: Object.freeze({ generation: movementGeneration, get before() { return completed.before; }, after }),
    members, before, pendingPins, blockedWindows, generationActive: sceneGenerationActive
  };
  layoutUndo = completed;
  for (const listener of movementObservers) listener(completed.record);
}

const snapshotMove = (rows: readonly MovedCardPosition[]) => Object.freeze(rows.map(row => Object.freeze(row)));

function sessionMoveNeedsSave(points: readonly MovedCardPosition[]): boolean {
  if (!sessionLayoutWriter || sessionLayoutTemporary) return false;
  const cards = new Map<string, SessionCardPosition>();
  for (const id of pendingSessionMoveIds) {
    const node = nodeById.get(id);
    if (node) {
      const { x, y } = activeDrags.get(id)?.origin ?? node;
      cards.set(node.logicalKey ?? id, { x, y, pinned: pinnedCardIds.has(id) });
    }
  }
  for (const { id, x, y, pinned } of points) cards.set(nodeById.get(id)?.logicalKey ?? id, { x, y, pinned });
  return !fitsRememberedEditJournal(0, { cards, ...(lastValidSessionCamera ? { camera: lastValidSessionCamera } : {}) });
}

function commitSessionPositions(positions: ReadonlyMap<string, SessionCardPosition>, check: () => boolean): RememberedCommit {
  if (!check() || !stage) return { status: 'obsolete' };
  if (sessionLayoutTemporary) return { status: 'failed', warning: { section: 'storage', code: 'unavailable' } };
  const camera = captureSessionCamera(stage.position(), stage.scaleX(), { width: viewportWidth, height: viewportHeight }) ?? lastValidSessionCamera;
  const pins = new Set(pinnedCardIds);
  for (const [id, point] of positions) {
    if (point.pinned) pins.add(id); else pins.delete(id);
  }
  const rows = new Map(mergeSessionCardPositions(nodeById, pins, pendingLayoutCards, (id, point) => positions.get(id) ?? point));
  const saved = saveSessionLayout(getSessionStorage, rows, camera, new Set(rows.keys()), storagePathname);
  if (saved !== 'saved') return { status: 'failed', warning: { section: 'storage', code: saved } };
  sessionLayoutWriter?.cancel();
  pendingSessionMoveIds.clear();
  lastValidSessionCamera = camera;
  syncSessionSaveWarning(true);
  return { status: 'committed', revision: 0 };
}

function useTemporarySessionLayout(): void {
  sessionLayoutTemporary = true;
  sessionLayoutWriter?.cancel();
}

function beginSceneMovement(anchorId: string, ids: readonly string[], native: boolean): SceneMovement | undefined {
  if (activeCardMovement || !canUseCanvasInput('layout') || !viewportDrawable) return;
  const members = [...new Set(ids)].map(movementMember);
  if (members.some(member => !member)) return;
  const mounted = members as MoveMember[];
  const anchor = mounted.find(({ node }) => node.id === anchorId);
  if (!anchor) return;
  discardMovementCandidates();
  const epoch = movementHintEpoch;
  const range = movementRange(mounted.map(({ before }) => before));
  const active = sceneGenerationActive;
  // Discovery maintains this set on binding add/remove/retarget.
  const frameWires = incidentMovementEdges(ids, incidentEdges);
  const origin = { x: 0, y: 0 };
  const snap = snapToGuides;
  const movingIds = new Set(mounted.map(({ node }) => node.id));
  const guideIndex = new AlignmentGuideIndex();
  const guideCards = new Map<string, AlignmentRect>();
  const dirtyGuideCards = new Set<string>();
  let movingBounds = alignmentMoveBounds(mounted);
  let previousGuides: AlignmentHints = {};
  let delta = origin;
  let lastRaw: Point | undefined;
  let frame: number | undefined;
  const refreshGuideCard = (id: string) => {
    if (movingIds.has(id)) return;
    const ref = alignmentCardRect(id);
    if (sameAlignmentRect(ref, guideCards.get(id))) return;
    if (ref) { guideCards.set(id, ref); guideIndex.set(id, ref); }
    else { guideCards.delete(id); guideIndex.remove(id); }
    const { x, y } = previousGuides;
    if (x?.key === id || y?.key === id) previousGuides = { ...(x && x.key !== id && { x }), ...(y && y.key !== id && { y }) };
  };
  for (const id of cardGroups.keys()) refreshGuideCard(id);
  finishPortWheel();
  for (const { node, before } of mounted) activeDrags.set(node.id, { origin: before });
  setPersistenceGesture(true);
  const valid = () => viewportDrawable && canUseCanvasInput() && mounted.every(member => sameMountedMember(member) && member.group.isVisible());
  const pointAt = (before: Point, next: Point) => ({ x: next.x ? before.x + next.x : before.x, y: next.y ? before.y + next.y : before.y });
  const groupSample = (point: Point): Point | undefined => {
    const shown = pointAt(anchor.before, delta);
    if (shown.x === point.x && shown.y === point.y) return;
    // A programmatic change on one axis must not feed back snapped ink on the other.
    return {
      x: shown.x === point.x ? lastRaw?.x ?? 0 : point.x - anchor.before.x,
      y: shown.y === point.y ? lastRaw?.y ?? 0 : point.y - anchor.before.y,
    };
  };
  const resolve = (raw: Point): { next: Point; ink?: GuideInk } => {
    const free = clampMovementDelta(raw, range);
    const viewport = alignmentViewport();
    if ((!free.x && !free.y) || !movingBounds || !stage || !viewport) {
      previousGuides = {};
      return { next: free };
    }
    for (const id of dirtyGuideCards) refreshGuideCard(id);
    dirtyGuideCards.clear();
    const result = resolveAlignmentGuides(guideIndex, movingBounds, raw, { scale: stage.scaleX(), range, previous: previousGuides, viewport });
    const reference = (axis: 'x' | 'y') => {
      const hint = result.hints[axis];
      const ref = hint && guideCards.get(hint.key);
      // A pending drop must not retain a correction to a detached or changed shape.
      return hint && ref && sameAlignmentRect(ref, alignmentCardRect(hint.key)) ? { hint, rect: ref } : undefined;
    };
    const x = reference('x'), y = reference('y');
    previousGuides = { ...(x && { x: x.hint }), ...(y && { y: y.hint }) };
    const next = { x: snap && x ? result.snapped.x : free.x, y: snap && y ? result.snapped.y : free.y };
    return x || y ? { next, ink: { moving: { ...movingBounds, ...pointAt(movingBounds, next) }, snap, x, y } } : { next };
  };
  const applyDelta = (next: Point, wires: Iterable<string> = frameWires) => {
    for (const member of mounted) if (sameMountedMember(member)) {
      const { node, group, before } = member;
      placeMovedCard(node, group, pointAt(before, next));
    }
    settleSceneWires(wires);
    cardLayer?.batchDraw();
  };
  const requestMovementFrame = () => {
    if (!lastRaw) return;
    frame ??= requestAnimationFrame(() => {
      frame = undefined;
      if (lastRaw) movement.update(lastRaw);
    });
  };
  const settle = (raw?: Point, canceled = false) => {
    if (activeCardMovement !== movement) return;
    if (frame !== undefined) cancelAnimationFrame(frame);
    const canSettle = !canceled && valid() && positiveViewport(stageHost.getBoundingClientRect());
    const next = canSettle ? resolve(raw ?? lastRaw ?? origin).next : origin;
    const moved = canSettle && arrangePositionChanged(origin, next);
    activeCardMovement = undefined;
    invalidateAlignmentCard = undefined;
    invalidateAlignmentView = undefined;
    setAlignmentInk();
    for (const { node } of mounted) activeDrags.delete(node.id);
    if (movementResize && stage) {
      stage.position({ x: stage.x() + movementResize.x, y: stage.y() + movementResize.y });
      movementResize = undefined;
      syncEdgeCamera();
    }
    if (!moved) applyDelta(origin);
    setPersistenceGesture(!!panOrigin);
    if (!moved) { publishRouteStatus(); return; }

    const state = rememberedState;
    const after = snapshotMove(mounted.map(({ before }) => ({ id: before.id, ...pointAt(before, next), pinned: true })));
    const durable = new Map<string, SessionCardPosition>();
    for (const [i, { node }] of mounted.entries()) if (node.logicalKey) {
      const { x, y, pinned } = after[i]!;
      durable.set(node.logicalKey, { x, y, pinned });
    }
    const before = () => snapshotMove(mounted.map(({ before, node }) => ({ ...before, pinned: pinnedCardIds.has(node.id) })));
    const pins = () => new Map(mounted.flatMap(({ node: { id, logicalKey } }) =>
      logicalKey && state?.awaitingInitialPin(logicalKey) ? [[id, logicalKey]] : []));
    const deltaToSave = { positions: durable };
    const rememberedMove = state && !state.retired && durable.size === mounted.length;
    const oversizedSession = !state && readablePortsEnabled && sessionMoveNeedsSave(after);
    if (!rememberedMove && !oversizedSession) {
      const previous = before(), pendingPins = pins();
      applyDelta(next);
      settleMovedCards(mounted, after);
      if (!state?.conflicted) recordSettledMove(mounted, previous, after, pendingPins);
      publishRouteStatus();
      return;
    }

    const shell = layoutShell();
    // A hosted view can be retired before debounce; a same-document remount
    // cannot recover the reload journal. Publish only after its CAS commits.
    const durableMove = hosted && rememberedMove;
    const oversized = oversizedSession || state?.needsLayoutTransaction(deltaToSave);
    let showing = !durableMove && !oversized;
    const paint = (point: Point) => applyDelta(point, incidentMovementEdges(ids, incidentEdges));
    paint(showing ? next : origin);
    const current = () => active === sceneGenerationActive && active() && epoch === movementHintEpoch &&
      !activeCardMovement && state === rememberedState && mounted.every((member, i) => {
        const { node, group, before } = member;
        const expected = showing ? after[i]! : before;
        return sameMountedMember(member) && !arrangePositionChanged(node, expected) && !arrangePositionChanged(group.position(), expected);
      });
    const restore = () => { if (showing && current()) { showing = false; paint(origin); } };
    if (!shell?.saveGroupLayout(temporary => {
      if (!current() || state?.conflicted || state?.retired) { restore(); return Promise.resolve({ status: state?.conflicted ? 'conflict' : 'obsolete' }); }
      const publish = (previous: readonly MovedCardPosition[], pendingPins: Map<string, string>) => {
        paint(next);
        settleMovedCards(mounted, after, undefined, true);
        localFraming?.bounds();
        recordSettledMove(mounted, previous, after, pendingPins);
      };
      return runLayoutCommand(active, async check => {
        const ownsMove = () => check() && current();
        if (!ownsMove()) return { status: 'obsolete' };
        if (!state) return commitSessionPositions(new Map(after.map(point => [point.id, point])), ownsMove);
        // Hosted moves are admitted only after readback, so no wait or staging.
        if (durableMove) return state.commitLayout(deltaToSave, ownsMove);
        if (!state.needsLayoutTransaction(deltaToSave)) {
          const previous = before(), pendingPins = pins();
          if (!state.operatorLayoutSettled(deltaToSave)) return { status: 'obsolete' };
          // Publish the history in the same turn as staging. If initial readback
          // completes next, its prior-pin reconciliation must see this record.
          publish(previous, pendingPins);
          return { status: 'staged' };
        }
        restore();
        await state.waitForRead();
        return state.commitLayout(deltaToSave, ownsMove);
      }, unsaved => {
        const previous = before(), pendingPins = pins();
        if (state) state.publishLayout(deltaToSave, unsaved);
        else if (!state && unsaved) useTemporarySessionLayout();
        publish(previous, pendingPins);
      }, temporary || (state ? state.temporaryLayout : sessionLayoutTemporary), false, restore).then(result => {
        if (result.status !== 'committed' && result.status !== 'temporary' && result.status !== 'staged') restore();
        return result;
      });
    }, oversized ? 'group' : 'move')) restore();
  };
  const movement: SceneMovement = {
    anchorId, before: anchor.before, native, frameWires,
    update(raw, groupPosition) {
      if (activeCardMovement !== movement) return;
      if (!valid()) { cancelCanvasInput(); return; }
      const sample = groupPosition ? groupSample(raw) : raw;
      if (!sample) return;
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = undefined;
      lastRaw = sample;
      const { next, ink } = resolve(sample);
      if (groupPosition || next.x !== delta.x || next.y !== delta.y) applyDelta(next);
      delta = next;
      setAlignmentInk(ink);
    },
    queue(raw) {
      if (activeCardMovement !== movement) return;
      lastRaw = raw;
      requestMovementFrame();
    },
    finish: (raw, groupPosition) => settle(groupPosition && raw ? groupSample(raw) : raw),
    cancel: () => settle(undefined, true),
  };
  activeCardMovement = movement;
  invalidateAlignmentView = requestMovementFrame;
  invalidateAlignmentCard = id => {
    if (movingIds.has(id)) movingBounds = alignmentMoveBounds(mounted);
    else dirtyGuideCards.add(id);
    invalidateAlignmentView?.();
  };
  publishRouteStatus();
  return movement;
}

const beginSelectionMove: BeginSelectionMove = ({ anchorId, memberIds, startWorld }) => {
  const movement = beginSceneMovement(anchorId, memberIds, false);
  if (!movement) return;
  const delta = (point: Point) => ({ x: point.x - startWorld.x, y: point.y - startWorld.y });
  return { update: point => movement.update(delta(point)), finish: point => movement.finish(delta(point)), cancel: () => movement.cancel() };
};

function observeCardMovement(listener: (movement: CompletedCardMovement) => void): () => void {
  movementObservers.add(listener);
  return () => { movementObservers.delete(listener); };
}

function matchesMovementAfter({ record, members, generationActive }: ReplayableMovement): boolean {
  return generationActive() && generationActive === sceneGenerationActive && record.generation === movementGeneration && members.every((member, i) => {
    const expected = record.after[i]!;
    return sameMountedMember(member) && !arrangePositionChanged(member.node, expected) &&
      !arrangePositionChanged(member.group.position(), expected) && pinnedCardIds.has(expected.id) === expected.pinned;
  });
}

function canReplayCardMovement(record: CompletedCardMovement): boolean {
  const movement = moveUndo();
  return movement?.record === record && !rememberedState?.conflicted &&
    canUseCanvasInput() && viewportDrawable && !canvasInput?.hasPress() && !canvasGestureBusy() &&
    matchesMovementAfter(movement) && movement.members.every(({ group }) => group.isVisible());
}

/** Replay precisely this move's before-state. No history, camera or selection side effects. */
function replayCardMovement(record: CompletedCardMovement, done?: () => void): boolean {
  if (!canReplayCardMovement(record)) return false;
  const movement = moveUndo()!;
  if (localMode && readablePortsEnabled && !moveRestore(movement)) {
    announceLayoutUndo?.('Cannot undo move: the original space is now occupied.');
    return false;
  }
  const { members, pendingPins } = movement;
  const publish = () => {
    const sizes = moveRestore(movement);
    const dirty = new Set<string>();
    members.forEach(({ node, group }, i) => placeMovedCard(node, group, record.before[i]!));
    for (const { node } of members) if (!sizes?.has(node)) syncEdgeCardGeometry(node);
    for (const [node, footprint] of sizes ?? []) applyFootprint(node, footprint, dirty);
    for (const node of sizes?.keys() ?? []) {
      preserveRestoredWindow(node);
      refreshFootprintDetails(node.id);
    }
    const ids = incidentMovementEdges(record.before.map(({ id }) => id), incidentEdges);
    for (const id of dirty) ids.add(id);
    settleSceneWires(ids);
  };
  const state = rememberedState;
  const shell = layoutShell();
  if (state && shell && !state.retired) {
    const capture = () => {
      const positions = new Map<string, SessionCardPosition>();
      for (const [i, { node }] of members.entries()) if (node.logicalKey) {
        const { x, y, pinned } = record.before[i]!;
        positions.set(node.logicalKey, { x, y, pinned });
      }
      return positions;
    };
    const candidate = capture();
    const patch = (): RememberedLayoutDelta => ({ positions: capture() });
    // Before readback, a small inverse can still be journaled without guessing
    // unresolved pins. Once ready, don't publish any durable inverse until its
    // transaction succeeds, regardless of whether it would fit the journal.
    const resolved = !state.loading && !movement.pendingPins.size;
    if (candidate.size === members.length && (resolved || state.needsLayoutTransaction(patch()))) {
      const current = () => layoutUndo === movement && matchesMovementAfter(movement) && !!moveRestore(movement);
      return shell.saveGroupLayout(temporary => {
        if (state.conflicted) return Promise.resolve({ status: 'conflict' });
        if (!current()) return Promise.resolve({ status: 'obsolete' });
        if ((temporary || state.temporaryLayout) && movement.pendingPins.size) return Promise.resolve({ status: 'obsolete' });
        let delta = patch();
        return runLayoutCommand(movement.generationActive, async check => {
          await state.waitForRead();
          if (!check() || !current() || movement.pendingPins.size) return { status: 'obsolete' };
          delta = patch();
          return state.commitLayout(delta, () => check() && current());
        }, unsaved => {
          state.publishLayout(delta, unsaved);
          publish();
          for (const [i, { node }] of members.entries()) {
            if (record.before[i]!.pinned) pinnedCardIds.add(node.id); else pinnedCardIds.delete(node.id);
            syncEdgeCardGeometry(node);
          }
          invalidateCardMovement();
          done?.();
        }, temporary || state.temporaryLayout);
      }, 'move');
    }
  }
  if (readablePortsEnabled && !state && shell && sessionLayoutWriter) {
    const current = () => layoutUndo === movement && matchesMovementAfter(movement) && !!moveRestore(movement);
    const positions = new Map(record.before.map(point => [point.id, point]));
    return shell.saveGroupLayout(temporary => {
      if (!current()) return Promise.resolve({ status: 'obsolete' });
      return runLayoutCommand(movement.generationActive, check => commitSessionPositions(positions, () => check() && current()), unsaved => {
        publish();
        for (const [i, { node }] of members.entries()) {
          if (record.before[i]!.pinned) pinnedCardIds.add(node.id); else pinnedCardIds.delete(node.id);
          if (rememberedOccupancy) syncEdgeCardGeometry(node);
        }
        syncEdgeCardGeometry();
        if (unsaved) useTemporarySessionLayout();
        invalidateCardMovement();
        done?.();
      }, temporary || sessionLayoutTemporary);
    }, 'move');
  }
  const unresolved = pendingPins.size ? new Set(pendingPins.values()) : undefined;
  if (state && !state.retired) {
    const positions = new Map(members.flatMap(({ node }, i) => {
      const { x, y, pinned } = record.before[i]!;
      return node.logicalKey ? [[node.logicalKey, { x, y, pinned }]] : [];
    }));
    if (!state.operatorLayoutSettled({ positions }, unresolved)) return false;
  }
  publish();
  settleMovedCards(members, record.before, unresolved, !!state);
  invalidateCardMovement();
  done?.();
  return true;
}

function reconcileUndoPins(previousPin: ((key: string) => boolean | undefined) | undefined): void {
  const movement = moveUndo();
  if (!movement?.pendingPins.size) return;
  if (!previousPin) return; // Failed read: the scene can still undo, without saving guessed pins.
  movement.before = Object.freeze(movement.before.map(row => {
    const key = movement.pendingPins.get(row.id);
    const pinned = key === undefined ? undefined : previousPin(key);
    return pinned === undefined ? row : Object.freeze({ ...row, pinned });
  }));
  movement.pendingPins = new Map();
}

/** Validate the whole inverse against the latest mounted and reserved space. */
function restoreSpaceClear(targets: ReadonlyMap<string, LocalCardRectangle>): boolean {
  return layoutRestoreClear(nodes.map(rememberedPlacement.localCardRectangle), targets, pendingSavedAnchors?.() ?? []);
}

function moveRestore(movement: ReplayableMovement): Map<FixtureNode, CardFootprint> | undefined {
  const targets = new Map(movement.members.map(({ node }, i) => [node.id,
    { ...rememberedPlacement.localCardRectangle(node), ...movement.before[i]! }]));
  const sizes = new Map<FixtureNode, CardFootprint>();
  // Restore a grown member's original window at its destination, not its
  // post-move height. Stationary waiters must see those same target boxes.
  const restore = (node: FixtureNode, window: CardFootprint, rows = window.rows) => {
    sizes.set(node, node.footprint!.restoreWindow(rows, { left: window.start('left'), right: window.start('right') },
      { left: [...window.visible('left')].map(port => port.id), right: [...window.visible('right')].map(port => port.id) }));
  };
  for (const { node } of movement.members) {
    const prior = movement.blockedWindows.get(node);
    if (!prior || !node.footprint || node.footprint.height <= prior.window.height || !sameRememberedRow(prior.preference, footprintPreferenceFor(node))) continue;
    targets.get(node.id)!.height = prior.window.height;
    restore(node, prior.window);
  }
  for (const [node, { window, preference }] of movement.blockedWindows) {
    const current = node.footprint;
    if (targets.has(node.id) || !current || nodeById.get(node.id) !== node || current.height <= window.height ||
      !sameRememberedRow(preference, footprintPreferenceFor(node))) continue;
    const room = rememberedOccupancy?.growthLimit(node, window.height, current.height, targets);
    if (!room || room.height >= current.height || ![...room.blockers].some(id => targets.has(id))) continue;
    const rows = current.sized(preference.mode, viewportHeight, room.height, inspectedPorts(node), true,
      preference.compactRows, preference.rows, true, false)?.rows;
    if (rows) restore(node, window, rows);
  }
  const current = nodes.map(node => targets.has(node.id) ? rememberedPlacement.localCardRectangle(node) :
    { ...rememberedPlacement.localCardRectangle(node), height: sizes.get(node)?.height ?? cardHeight(node) });
  return layoutRestoreClear(current, targets, pendingSavedAnchors?.() ?? []) ? sizes : undefined;
}

function rememberArrangement(proposal: LayoutProposal): void {
  const members = proposal.affectedIds.flatMap(id => {
    const member = movementMember(id);
    return member ? [{ member, before: proposal.replay.before.get(id)!, after: proposal.replay.after.get(id)! }] : [];
  });
  if (members.length !== proposal.affectedIds.length || !members.length) return;
  layoutUndo = { kind: 'arrange', members, generationActive: sceneGenerationActive };
  refreshMoveUndo?.();
  announceLayoutUndo?.('Layout arranged · Undo');
}

function undoArrangement(undo: ReplayableArrange, done: () => void): boolean {
  const state = rememberedState;
  const shell = layoutShell();
  if (!shell || !undo.generationActive()) return false;
  const readTargets = () => {
    if (layoutUndo !== undo || state?.loading || undo.generationActive !== sceneGenerationActive || !undo.generationActive()) return;
    const positions = new Map<string, SessionCardPosition>();
    const changed = new Map<string, Point>();
    const sizes = new Map<string, CardFootprint>();
    const targets = new Map<string, LocalCardRectangle>();
    for (const { member, before, after } of undo.members) {
      const { node, group } = member;
      if (!sameMountedMember(member) || arrangePositionChanged(node, after) || arrangePositionChanged(group.position(), after) ||
        pinnedCardIds.has(node.id) !== after.pinned || node.width !== after.width || cardHeight(node) !== after.height ||
        node.footprint?.rows.left !== after.rows?.left || node.footprint?.rows.right !== after.rows?.right) return;
      if (before.rows && before.starts && before.visible && node.footprint &&
        (before.rows.left !== after.rows?.left || before.rows.right !== after.rows.right ||
          before.starts.left !== after.starts?.left || before.starts.right !== after.starts.right)) {
        sizes.set(node.id, node.footprint.restoreWindow(before.rows, before.starts, before.visible));
      }
      if (arrangePositionChanged(before, after)) {
        const key = state ? node.logicalKey : node.id;
        if (!key || positions.has(key)) return;
        const { x, y, pinned } = before;
        positions.set(key, { x, y, pinned });
        changed.set(node.id, { x, y });
      }
      targets.set(node.id, { id: node.id, ...before });
    }
    if (restoreSpaceClear(targets)) return { positions, changed, sizes };
    return undefined;
  };
  if (!readTargets()) { announceLayoutUndo?.('Cannot undo Arrange: cards or available space changed.'); return false; }
  return shell.saveGroupLayout(temporary => {
    if (state?.conflicted) return Promise.resolve({ status: 'conflict' });
    const target = readTargets();
    if (!target) return Promise.resolve({ status: 'obsolete' });
    const delta: RememberedLayoutDelta = { positions: target.positions };
    return runLayoutCommand(undo.generationActive, check => {
      const ownsTargets = () => check() && readTargets() !== undefined;
      return state ? state.commitLayout(delta, ownsTargets) : commitSessionPositions(target.positions, ownsTargets);
    }, unsaved => {
      if (state) state.publishLayout(delta, unsaved);
      else if (unsaved) useTemporarySessionLayout();
      arrangeScene({ positions: target.changed, sizes: target.sizes }, true, true);
      invalidateCardMovement();
      done();
    }, temporary || (state ? state.temporaryLayout : sessionLayoutTemporary));
  }, 'arrange');
}

function updateHostGlyphKind(glyph: Konva.Group, kind: NonNullable<FixtureNode['hostKind']>): void {
  glyph.name(`host-location-${kind}`);
  const glyphKind = hostPresentation(kind).glyph;
  for (const child of glyph.getChildren()) {
    if (child.name() === 'host-house') child.visible(glyphKind === 'house');
    if (child.name() === 'host-arrow') child.visible(glyphKind === 'arrow');
    if (child.name() === 'host-question-badge' || child.name() === 'host-question-mark') child.visible(glyphKind === 'question');
  }
}

function repaintHostGlyph(glyph: Konva.Group): void {
  const stroke = glyph.getParent()?.id() === hoveredHostId ? colors.accent : colors.muted;
  for (const child of glyph.getChildren()) {
    if (child.name() === 'host-question-mark') continue;
    if (child instanceof Konva.Shape) child.stroke(stroke);
    if (child instanceof Konva.Circle) child.fill(colors.surface);
  }
}

function makeHostGlyph(node: FixtureNode): Konva.Group {
  const kind = node.hostKind ?? 'unknown';
  const hostGlyph = hostPresentation(kind).glyph;
  const glyph = new Konva.Group({ x: 0, y: 0, listening: false, name: `host-location-${kind}` });
  const stroke = colors.muted;
  glyph.add(new Konva.Line({ points: [0, 0, 0, -6, 7, -12, 14, -6, 14, 0, 10, 0, 10, -4, 4, -4, 4, 0, 0, 0], stroke, strokeWidth: 1.4, lineJoin: 'round', lineCap: 'round', name: 'host-house', visible: hostGlyph === 'house' }));
  glyph.add(new Konva.Line({ points: [0, 6, 14, -8, 9, -8], stroke, strokeWidth: 1.6, lineCap: 'round', lineJoin: 'round', name: 'host-arrow', visible: hostGlyph === 'arrow' }));
  glyph.add(new Konva.Line({ points: [14, -8, 14, -3], stroke, strokeWidth: 1.6, lineCap: 'round', lineJoin: 'round', name: 'host-arrow', visible: hostGlyph === 'arrow' }));
  const badge = { x: 7, y: -2, visible: hostGlyph === 'question' };
  glyph.add(new Konva.Circle({ ...badge, radius: 6, stroke, strokeWidth: 1.4, fill: colors.surface, name: 'host-question-badge' }));
  // Centre the actual ink on the circle, independent of the system font's baseline.
  glyph.add(new Konva.Path({ ...badge, name: 'host-question-mark', fill: cardSecondaryText(node),
    data: 'M-2.4 -1.4 Q-2.4 -3.7 0 -3.7 Q2.4 -3.7 2.4 -1.6 C2.4 0 .7 0 .7 1.1 V1.4 H-.7 V1 C-.7 -.5 .9 -.6 .9 -1.6 Q.9 -2.4 0 -2.4 Q-.9 -2.4 -1 -1.4 Z M-.8 2.1 H.8 V3.7 H-.8 Z' }));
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

function positionHostImage(image: Konva.Image, glyph: Konva.Group): void {
  const bounds = visibleHostGlyphBounds(glyph);
  if (!bounds) return;
  const size = 16;
  image.position({ x: glyph.x() + (bounds.left + bounds.right - size) / 2, y: 40 - size / 2 });
}

function requestHostImage(node: FixtureNode, shapes: CardShapes, group: Konva.Group): void {
  const host = node.iconHost;
  const image = shapes.hostImage;
  if (!host || !image) {
    if (image) {
      const wasPainted = Boolean(image.isVisible() && group.isVisible() && !outsideViewport(node.x, node.y, node.width, cardHeight(node)));
      const clear = () => { image.image(undefined); image.hide(); image.setAttr('hostImageHost', undefined); };
      if (cardLayer) cardLayer.withoutAutoDraw(clear);
      else clear();
      if (wasPainted) cardLayer?.batchDrawScene();
    }
    return;
  }
  const token = (shapes.hostImageToken ?? 0) + 1;
  shapes.hostImageToken = token;
  const wasPainted = Boolean(image.isVisible() && group.isVisible() && !outsideViewport(node.x, node.y, node.width, cardHeight(node)));
  const prepare = () => {
    image.image(undefined);
    image.hide();
    image.setAttr('hostImageHost', host);
  };
  if (cardLayer) cardLayer.withoutAutoDraw(prepare);
  else prepare();
  if (wasPainted) cardLayer?.batchDrawScene();
  void hostImageCache.load(host).then(decoded => {
    if (pageDisposed || cardShapes.get(node.id) !== shapes || cardGroups.get(node.id) !== group ||
        shapes.hostImageToken !== token || node.iconHost !== host || image.getParent() !== group || image.getAttr('hostImageHost') !== host) return;
    const visible = hasConfirmedPresence(node) && currentDetailBand !== 'network' && (stage?.scaleX() ?? 1) >= 0.55 && group.isVisible() === true;
    const changed = image.image() !== decoded || image.visible() !== visible;
    if (!changed) return;
    const apply = () => { image.image(decoded); image.visible(visible); };
    if (cardLayer) cardLayer.withoutAutoDraw(apply);
    else apply();
    if (visible && !outsideViewport(node.x, node.y, node.width, cardHeight(node))) cardLayer?.batchDrawScene();
  }).catch(() => {
    // A failed decode is deliberately not retained by the cache; the glyph
    // continues to convey local/remote/unknown host semantics on its own.
  });
}

function syncHostImageVisibility(node: FixtureNode, shapes: CardShapes, draw = true): boolean {
  const image = shapes.hostImage;
  if (!image) return false;
  const visible = hasConfirmedPresence(node) && !!node.iconHost && !!image.image() && currentDetailBand !== 'network' &&
    (stage?.scaleX() ?? 1) >= 0.55 && cardGroups.get(node.id)?.isVisible() === true;
  if (image.visible() === visible) return false;
  const group = cardGroups.get(node.id);
  const onScreen = !!group && !outsideViewport(group.x(), group.y(), node.width, cardHeight(node));
  const wasPainted = Boolean(image.isVisible() && onScreen);
  const update = () => image.visible(visible);
  if (cardLayer) cardLayer.withoutAutoDraw(update);
  else update();
  if (draw && onScreen && (wasPainted || visible)) cardLayer?.batchDrawScene();
  return true;
}

function setCardAccessibleMessage(message: string): void {
  if (!failure) return;
  failure.classList.add('is-visually-hidden');
  if (failure.textContent !== message) failure.textContent = message;
  failure.hidden = false;
}

function refreshActiveCardDescription(): void {
  const activeId = keyboardCardId ?? hoveredCardId ?? inspection.primary;
  const node = activeId ? nodeById.get(activeId) : undefined;
  const group = activeId ? cardGroups.get(activeId) : undefined;
  if (node && group) {
    const destination = titleDestination(node);
    const hostDestination = inspectorDestination(node.id);
    const actionDestination = hostDestination ?? destination;
    const linkLabel = actionDestination?.fallback ? `Find ${node.name} on Network.` : actionDestination ? `Open ${node.name} in a new tab.` : '';
    const overflow = PORT_SIDES.flatMap(side => OVERFLOW_DIRECTIONS.flatMap(direction => {
      const count = node.footprint?.overflowCount(side, direction) ?? 0;
      return count ? [`${hiddenPortDescription(count, side, direction)}.`] : [];
    }));
    const portKeys = PORT_SIDES.some(side => node.footprint?.canScroll(side))
      ? 'Shift and Left or Right chooses a port side; Page Up and Page Down move by page.' +
        (portWindowMode === 'chooser' ? '' : ' Shift and Page Up or Page Down move by row.') : '';
    const port = activePortId ? logicalVisiblePort(node, activePortId) : undefined;
    const portDetail = port ? `Port: ${port.label}. Space traces this port.` : '';
    const inspectionKeys = 'Press [ and ] to inspect port names; P opens ports and bindings.';
    const presence = presenceText(node);
    const faults = ownerFaultCount(node);
    const faultText = faults ? `${faults} confirmed binding ${faults === 1 ? 'issue' : 'issues'}.` : '';
    const detail = [presence && `${presence}.`, node.tooltip, linkLabel, faultText, ...overflow, portDetail, inspectionKeys, portKeys].filter(Boolean).join(' ');
    const description = `${node.name}. ${detail}`;
    const titleNode = hoveredCardId ? nodeById.get(hoveredCardId) ?? node : node;
    const hoveredDestination = inspectorDestination(titleNode.id) ?? titleDestination(titleNode);
    const titleAction = hoveredDestination?.fallback ? `Find ${titleNode.name} on Network.` : hoveredDestination ? `Open ${titleNode.name} in a new tab.` : '';
    const titlePresence = presenceText(titleNode);
    const titleHost = titleNode.hostDescription?.replace(/\s+/g, ' ').trim();
    const titleStatus = titlePresence ?? titleNode.displayQualifier ?? titleNode.displayStatus;
    const hoverTitle = [
      `Name: ${titleNode.name}`,
      titleHost && `Host: ${titleHost.length > 64 ? `${titleHost.slice(0, 63)}…` : titleHost}`,
      titleStatus && `Status: ${titleStatus.length > 48 ? `${titleStatus.slice(0, 47)}…` : titleStatus}`,
      titleAction && `Action: ${titleAction.replace(/\.$/, '')}`
    ].filter(Boolean).join('\n');
    const rail = !hoveredCardId && !keyboardCardId && hoveredRail?.nodeId === node.id ? hoveredRail : undefined;
    const railCount = rail && node.footprint?.overflowCount(rail.side, rail.direction);
    const container = stage?.container();
    if (hoveredCardId || node.tooltip || cardShapes.get(node.id)?.titleTreatment !== 'text' || presence || linkLabel || node.hostDescription) {
      container?.setAttribute('title', rail && railCount ? `${hiddenPortDescription(railCount, rail.side, rail.direction)}. Open bindings.` :
        !hoveredCardId && port && node.tooltip ? `${port.label} — ${node.tooltip}` : hoverTitle);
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
  // The title, host glyph and inspector all consume the same current route
  // evidence. In particular, do not infer remote UI URLs from advertisements
  // or trigger discovery in response to a navigation gesture.
  return nodeById.get(node.id) === node ? inspectorDestination(node.id) : undefined;
}

function cardTitleAt(group: Konva.Group, screen: Point): TitleDestination | undefined {
  const node = nodeById.get(group.id());
  const shapes = cardShapes.get(group.id());
  const title = shapes?.title;
  if (!node || !title?.isVisible() || shapes?.titleTreatment !== 'text') return;
  const destination = titleDestination(node);
  if (!destination) return;
  const { x, y } = group.getAbsoluteTransform().copy().invert().point(screen);
  if (x >= title.x() && x <= title.x() + Math.min(title.width(), title.getTextWidth()) &&
      y >= title.y() && y <= title.y() + title.height()) return destination;
  return undefined;
}

function hostGlyphAt(group: Konva.Group, screen: Point): TitleDestination | undefined {
  const node = nodeById.get(group.id());
  const glyph = cardShapes.get(group.id())?.host;
  const destination = node && glyph && inspectorDestination(node.id);
  if (!node || !glyph || !destination || !glyph.isVisible() || !group.isVisible()) return;
  const point = group.getAbsoluteTransform().copy().invert().point(screen);
  const bounds = visibleHostGlyphBounds(glyph);
  if (!bounds) return;
  const padding = 3;
  return point.x >= glyph.x() + bounds.left - padding && point.x <= glyph.x() + bounds.right + padding &&
    point.y >= glyph.y() + bounds.top - padding && point.y <= glyph.y() + bounds.bottom + padding ? destination : undefined;
}

function navigateToHost(node: FixtureNode, expectedHref: string): void {
  const current = inspectorDestination(node.id);
  if (current?.href !== expectedHref || nodeById.get(node.id) !== node || pageDisposed || previewFrozen) return;
  window.open(current.href, '_blank', 'noopener,noreferrer');
}

function navigateToTitle(node: FixtureNode, event?: MouseEvent): void {
  const destination = titleDestination(node);
  if (!destination || nodeById.get(node.id) !== node || pageDisposed || previewFrozen) return;
  event?.preventDefault();
  window.open(destination.href, '_blank', 'noopener,noreferrer');
}

function syncTitleLink(node: FixtureNode, shapes: CardShapes): void {
  const destination = titleDestination(node);
  shapes.title.name(destination ? 'topology-node-title-link' : 'topology-node-title');
  if (destination) shapes.title.setAttr('navigationHref', destination.href);
  else shapes.title.setAttr('navigationHref', undefined);
}

function makeCard(node: FixtureNode): Konva.Group {
  const height = cardHeight(node);
  const Group = readablePortsEnabled ? ViewportCard : Konva.Group;
  const group = new Group({ x: node.x, y: node.y, draggable: moveSelection.tool === 'pan', id: node.id, name: 'topology-card' });
  const rect = new Konva.Rect({ x: 0, y: 0, width: node.width, height, stroke: '#000', strokeWidth: 1, cornerRadius: CARD_RADIUS,
    shadowColor: '#142536', shadowBlur: 11, shadowOpacity: 0.1, shadowOffsetY: 3, perfectDrawEnabled: false });
  rect.sceneFunc(context => {
    // Fill and shadow only. The stroke attribute is for the original hit path.
    context.beginPath();
    context._context.roundRect(0, 0, rect.width(), rect.height(), CARD_RADIUS);
    context.fillShape(rect);
  });
  // Paint all outlines inside the existing non-listening header child.
  const header = new Konva.Rect({ width: node.width, height: CARD_HEADER_HEIGHT, listening: false, sceneFunc(context) {
    const native = context._context;
    const scale = cardScaleInk(), width = rect.width(), height = rect.height();
    const primary = inspection.primary === node.id;
    const presence = ownerPresenceColor(node);
    const connected = !primary && connectionFocusCards.has(node.id);
    const keyboardFocused = keyboardCardId === node.id && document.activeElement === stageHost;
    const quiet = !primary && !connected && !keyboardFocused && !!(inspection.view || inspection.target || overlapTrace);
    const line = insetCardStroke(width, height, primary ? scale.active : connected ? 1.25 * scale.worldPerPixel : scale.normal);
    const detailed = nodeDetail === 'full' || currentDetailBand === 'detailed';
    const strip = !detailed && currentDetailBand !== 'intermediate' ? overviewStripHeight(height, scale.worldPerPixel) : 0;
    const bottom = detailed ? Math.min(CARD_HEADER_HEIGHT, height) : line + strip;
    if (bottom > line) {
      native.beginPath();
      native.roundRect(0, 0, width, height, CARD_RADIUS);
      native.save();
      native.clip();
      native.fillStyle = header.fill();
      native.fillRect(0, 0, width, bottom);
      if (primary && !colors.systemCardEdge) {
        native.globalAlpha *= presence ? 0.16 : 0.08;
        native.fillStyle = colors.activeEdge;
        native.fillRect(0, 0, width, bottom);
      }
      native.restore();
    }
    if (nodeDetail !== 'full') {
      const shapes = cardShapes.get(node.id);
      native.fillStyle = shapes?.status.fill() ?? colors.cardSecondary;
      if (shapes?.titleTreatment === 'bar') native.fillRect(shapes.title.x() + 1, shapes.title.y() + 5, shapes.titleBarWidth, 2.5);
      if (shapes?.statusTreatment === 'bar') native.fillRect(shapes.status.x() + 1, shapes.status.y() + 4, shapes.statusBarWidth, 2);
      for (const row of socketRows.get(node.id)?.values() ?? []) {
        if (row.treatment === 'bar') native.fillRect(row.label.x() + (row.label.align() === 'right' ? row.label.width() - row.barWidth : 0), row.label.y() + 4, row.barWidth, 2);
      }
    }
    // Tone down decorative ink only. Keep text, body, hit bounds and forced-colours contrast intact.
    const statusLine = presence ? insetCardStroke(width, height, Math.max(scale.normal, 2 * scale.worldPerPixel)) : line;
    paintInsetCardEdge(native, width, height, CARD_RADIUS, statusLine,
      presence ?? (primary ? colors.activeEdge : connected ? (colors.systemCardEdge || colors.muted) : quiet ? scale.quietEdge : scale.edge));
    if (presence && primary) {
      // At overview zoom give the selection ring priority over the gap.
      const room = Math.max(0, (Math.min(width, height) - scale.worldPerPixel) / 2 - statusLine);
      const innerWidth = Math.min(scale.active, room);
      const inset = statusLine + Math.min(scale.worldPerPixel, room - innerWidth);
      if (innerWidth > 0) {
        native.save();
        native.translate(inset, inset);
        paintInsetCardEdge(native, width - 2 * inset, height - 2 * inset,
          Math.max(0, CARD_RADIUS - inset), innerWidth, colors.activeEdge);
        native.restore();
      }
    }
    paintCardStatusMarker(native, node, width, height);
    if (keyboardFocused) {
      const size = scale.worldPerPixel;
      const maxWidth = width - 2 * line;
      const maxHeight = height - 2 * line;
      if (maxWidth > 0 && maxHeight > 0) {
        native.fillStyle = colors.systemCardEdge || colors.selection;
        native.fillRect(line + maxWidth * .35, height - line - Math.min(2 * size, maxHeight / 3), maxWidth * .3, Math.min(2 * size, maxHeight / 3));
      }
    }
  } });
  // The card remains the only listening shape for its ordinary sockets.
  // Add just their hit disks to its normal rounded body, including outside ink.
  rect.hitFunc(context => {
    rect._sceneFunc(context);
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
  group.add(rect, header);
  const realNode = node.hostKind !== undefined;
  const dot = realNode ? undefined : new Konva.Circle({ x: 18, y: 22, radius: 4, fill: statusDot(node), listening: false });
  const destination = realNode ? titleDestination(node) : undefined;
  const title = new Konva.Text({ x: realNode ? 16 : 30, y: realNode ? 12 : 13, width: node.width - (realNode ? 54 : 44), text: node.name, fontFamily: 'system-ui, sans-serif', fontSize: realNode ? 15 : 14, fontStyle: 'bold', fill: colors.foreground, listening: false, ellipsis: true, wrap: 'none', name: destination ? 'topology-node-title-link' : 'topology-node-title' });
  const status = new Konva.Text({ name: 'topology-card-status', x: realNode ? 16 : 30, y: 35, width: node.width - (realNode ? 54 : 44), text: statusText(node), fontFamily: 'system-ui, sans-serif', fontSize: 11, fill: cardSecondaryText(node), listening: false, ellipsis: true, wrap: 'none', visible: Boolean(statusText(node)) });
  const hostGlyph = realNode ? makeHostGlyph(node) : undefined;
  if (hostGlyph) positionHostGlyph(hostGlyph, node, title);
  const hostImage = realNode && node.iconHost ? new Konva.Image({ image: new Image(), width: 16, height: 16, listening: false, visible: false, name: 'topology-host-identicon' }) : undefined;
  if (hostImage && hostGlyph) positionHostImage(hostImage, hostGlyph);
  const divider = new Konva.Line({ points: [0, CARD_HEADER_HEIGHT, node.width, CARD_HEADER_HEIGHT], stroke: colors.border, strokeWidth: 1, listening: false });
  if (currentDetailBand !== 'detailed') {
    rect.shadowEnabled(false); status.hide();
    if (currentDetailBand === 'network') { divider.hide(); dot?.hide(); }
  }
  group.add(...(dot ? [dot] : []), title, status, ...(hostGlyph ? [hostGlyph] : []), ...(hostImage ? [hostImage] : []));
  if (node.tooltip) group.setAttr('accessibleDescription', node.tooltip);
  group.on('mouseenter', () => {
    hoveredCardId = node.id;
    if (resizeGrips.has(node.id)) cardLayer?.batchDrawScene();
    if (wireVisibility === 'selected' && !keyboardCardId) syncWirePresentation();
    if (!keyboardCardId) activePortId = undefined;
    refreshActiveCardDescription();
  });
  group.on('mouseleave', () => {
    if (hoveredCardId === node.id) hoveredCardId = undefined;
    if (hoveredHostId === node.id) setHoveredHost(undefined);
    if (resizeGrips.has(node.id)) cardLayer?.batchDrawScene();
    if (wireVisibility === 'selected' && !keyboardCardId) syncWirePresentation();
    if (hoveredRail?.nodeId === node.id) hoveredRail = undefined;
    if (!keyboardCardId) activePortId = undefined;
    if (stage) stage.container().style.cursor = '';
    refreshActiveCardDescription();
  });
  const initialScale = stage?.scaleX() ?? 1;
  const initialTitleBase = node.hostKind !== undefined ? 15 : 14;
  const initialTitleSize = adaptiveLabelBands.titleFontSize(initialTitleBase, initialScale);
  cardShapes.set(node.id, { rect, header, divider, ...(dot ? { dot } : {}), title, status,
    titleTreatment: nodeDetail === 'full' ? 'text' : adaptiveLabelBands.treatment('title', initialScale, title.width(), initialTitleSize),
    statusTreatment: nodeDetail === 'full' ? 'text' : adaptiveLabelBands.treatment('status', initialScale, status.width(), status.fontSize()),
    titleBarWidth: approximateLabelBarWidth(node.name, title.width(), title.fontSize()),
    statusBarWidth: approximateLabelBarWidth(status.text(), status.width(), status.fontSize()),
    ...(hostGlyph ? { host: hostGlyph } : {}), ...(hostImage ? { hostImage } : {}) });
  const initialShapes = cardShapes.get(node.id)!;
  syncTitleFontSize(node, initialShapes, initialScale, nodeDetail !== 'full');
  if (hostImage) requestHostImage(node, initialShapes, group);
  syncCardInk(node, initialShapes);
  title.visible(initialShapes.titleTreatment === 'text');
  status.visible(initialShapes.statusTreatment === 'text' && Boolean(status.text()));
  syncTitleLink(node, cardShapes.get(node.id)!);
  group.add(divider);
  // Keep the existing left-then-right child order on the initial mount.
  if (node.footprint) {
    if (readablePortsEnabled) {
      const grip = new Konva.Rect({ name: 'topology-resize-grip', fill: 'transparent', hitFunc(context, shape) {
        context.beginPath(); context.rect(0, 0, shape.width(), shape.height()); context.fillShape(shape);
      }, sceneFunc(context, shape) {
        const scale = stage?.scaleX() ?? 1;
        const emphasis = hoveredCardId === node.id || keyboardCardId === node.id || inspection.primary === node.id ||
          moveSelection.snapshot.selected.has(node.id) || canvasInput?.resizingCard(node.id);
        const ink = context._context;
        ink.save();
        ink.strokeStyle = emphasis ? colors.accent : colors.muted;
        ink.globalAlpha *= emphasis ? 0.9 : 0.45;
        ink.lineWidth = 2 / scale;
        ink.lineCap = 'round';
        const x = shape.width() / 2, y = shape.height() - 7 / scale;
        ink.beginPath(); ink.moveTo(x - 8 / scale, y); ink.lineTo(x + 8 / scale, y); ink.stroke();
        ink.restore();
      } });
      grip.setAttr('accessibleDescription', 'Resize card. Double-click to fit all ports, or press P for sizing controls.');
      resizeGrips.set(node.id, grip);
      group.add(grip);
    }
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
  group.on('mousemove', event => {
    if (!stage) return;
    // Hover must not displace an explicit keyboard selection. A pointer
    // click changes selection through setSelection and releases that priority.
    const pointer = stage.getPointerPosition();
    const point = pointer ? group.getAbsoluteTransform().copy().invert().point(pointer) : undefined;
    const hostLink = pointer && hostGlyphAt(group, pointer);
    setHoveredHost(hostLink ? node.id : undefined);
    const inTitle = pointer && cardTitleAt(group, pointer);
    stage.container().style.cursor = canvasInput?.resizingCard() || event.target === resizeGrips.get(node.id) ? 'ns-resize'
      : hostLink || (moveSelection.tool === 'pan' && inTitle) || (point && socketAtLocalPoint(node.id, point)) ? 'pointer' : '';
    refreshHoveredPortAfterGeometryChange(node, group);
  });
  group.on('dragstart', () => {
    stage?.container().removeAttribute('title');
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
      movement.update(group.position(), true);
    }
  });
  group.on('dragend', event => {
    queueMicrotask(publishRouteStatus);
    const movement = activeCardMovement;
    if (!movement?.native || movement.anchorId !== node.id) return;
    // Owned DOM pointerup finishes before Konva delivers dragend. An
    // unsolicited dragend cannot commit a canceled or incomplete gesture.
    if (event.evt instanceof Event) cancelCanvasInput();
    else movement.finish(group.position(), true);
  });
  group.on('visibleChange.cardMovement', () => {
    if (!group.isVisible() && (activeDrags.has(node.id) || canvasInput?.resizingCard(node.id))) cancelCanvasInput();
    invalidateAlignmentCard?.(node.id);
  });
  group.on('xChange.alignment yChange.alignment', () => {
    if (invalidateAlignmentCard && !activeDrags.has(node.id)) invalidateAlignmentCard(node.id);
  });
  rect.on('widthChange.alignment heightChange.alignment', () => invalidateAlignmentCard?.(node.id));
  return group;
}

function syncResizeGrip(node: FixtureNode, group: Konva.Group): void {
  const grip = resizeGrips.get(node.id);
  if (!grip || grip.getParent() !== group || !node.footprint) return;
  const scale = stage?.scaleX() ?? 1;
  const visible = scale >= MIN_RESIZE_GRIP_SCALE;
  if (grip.visible() !== visible) grip.visible(visible).listening(visible);
  if (!visible) return;
  const width = Math.min(node.width / 2, 44 / scale), height = 24 / scale;
  const x = (node.width - width) / 2, y = node.footprint.height - height;
  if (grip.x() !== x || grip.y() !== y || grip.width() !== width || grip.height() !== height) grip.setAttrs({ x, y, width, height });
}

function patchCard(patch: LocalCardPatch, reconcile = false): Iterable<string> {
  const { id } = patch;
  const node = nodeById.get(id)!;
  const group = cardGroups.get(id)!;
  const shapes = cardShapes.get(id)!;
  if (node.name !== patch.name) {
    node.name = patch.name;
    shapes.title.text(patch.name);
    shapes.titleBarWidth = approximateLabelBarWidth(patch.name, shapes.title.width(), shapes.title.fontSize());
    shapes.title.visible(nodeDetail === 'full' || shapes.titleTreatment === 'text');
  }
  if (node.origin !== patch.origin) node.origin = patch.origin;
  if (node.localPathName !== patch.localPathName) {
    if (patch.localPathName === undefined) delete node.localPathName;
    else node.localPathName = patch.localPathName;
  }
  if (node.displayStatus !== patch.displayStatus) {
    node.displayStatus = patch.displayStatus;
  }
  node.inspectionKey = patch.inspectionKey;
  node.displayQualifier = patch.displayQualifier;
  syncCardInk(node, shapes);
  syncCardText(node, shapes);
  const labelScale = stage?.scaleX() ?? 1;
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
  if (patch.iconHost !== node.iconHost) {
    if (patch.iconHost === undefined) delete node.iconHost;
    else node.iconHost = patch.iconHost;
    if (shapes.hostImage) {
      shapes.hostImageToken = (shapes.hostImageToken ?? 0) + 1;
      if (!patch.iconHost) {
        shapes.hostImage.destroy();
        delete shapes.hostImage;
      }
    }
    if (patch.iconHost && !shapes.hostImage) {
      shapes.hostImage = new Konva.Image({ image: new Image(), width: 16, height: 16, listening: false, visible: false, name: 'topology-host-identicon' });
      if (shapes.host) positionHostImage(shapes.hostImage, shapes.host);
      group.add(shapes.hostImage);
    }
    requestHostImage(node, shapes, group);
  }
  syncHostImageVisibility(node, shapes);
  if (patch.hostDescription !== undefined) node.hostDescription = patch.hostDescription;
  if (patch.tooltip !== undefined) {
    node.tooltip = patch.tooltip;
    group.setAttr('accessibleDescription', patch.tooltip);
  }
  if (shapes.dot && node.hostKind !== undefined) {
    shapes.dot.destroy();
    delete shapes.dot;
    shapes.title.x(16).width(node.width - 54);
    shapes.status.x(16).width(node.width - 54);
  } else if (!shapes.dot && node.hostKind === undefined) {
    shapes.dot = new Konva.Circle({ x: 18, y: 22, radius: 4, fill: statusDot(node), listening: false });
    group.add(shapes.dot);
    shapes.title.x(30).width(node.width - 44);
    shapes.status.x(30).width(node.width - 44);
  }
  syncTitleFontSize(node, shapes, labelScale, nodeDetail !== 'full');
  shapes.titleBarWidth = approximateLabelBarWidth(node.name, shapes.title.width(), shapes.title.fontSize());
  syncCardStatus(node, shapes);
  const titleTreatment = adaptiveLabelBands.treatment('title', labelScale, shapes.title.width(), shapes.title.fontSize());
  shapes.titleTreatment = nodeDetail === 'full' ? 'text' : titleTreatment;
  shapes.title.visible(nodeDetail === 'full' || shapes.titleTreatment === 'text');
  syncTitleLink(node, shapes);
  refreshActiveCardDescription();
  if (!patch.ports) return [];
  if (canvasInput?.resizingCard(id) &&
    (patch.ports.length !== node.ports.length || patch.ports.some((port, i) => port.id !== node.ports[i]?.id || port.side !== node.ports[i]?.side))) cancelCanvasInput();
  indexPortLabels(id, patch.ports);

  if (node.footprint) {
    // Append only the first time an ID is seen. Inventory ordering and new
    // references never change previously visible or overflow attachments.
    let geometryChanged = false;
    const prior = node.footprint.counts;
    const priorRailLayout = overflowSocketLayout(node.footprint);
    const ids = new Set(patch.ports.map(port => port.id));
    if (reconcile && node.ports.some(port => !ids.has(port.id))) {
      if (keyboardCardId === id && activePortId && !ids.has(activePortId)) activePortId = undefined;
      const target = trace.target;
      const keep = target && 'edgeId' in target && target.preservePortWindows ? []
        : [...(trace.ports.get(id) ?? [])].filter(portId => ids.has(portId) && logicalVisiblePort(node, portId));
      if (keyboardCardId === id && activePortId) keep.push(activePortId);
      node.footprint = node.footprint.reconcile(patch.ports, keep);
      // Only the authoritative overlay can remove ports. Refit Fit all at
      // the normal idle footprint boundary, not while a gesture is active.
      if (readablePortsEnabled && footprintModeFor(node) === 'expand') {
        refitPortWindows.add(id);
        restoredWindows.delete(id);
      }
      geometryChanged = true;
    } else node.footprint.append(patch.ports);
    node.ports = patch.ports;
    if (readablePortsEnabled && (geometryChanged || node.footprint.counts.left > prior.left || node.footprint.counts.right > prior.right)) {
      pendingFootprints.add(id);
      scheduleFootprints();
    }
    syncFootprintRows(node, group);
    if (geometryChanged) localFraming?.updateCard(node);
    refreshActiveCardDescription();
    if ((keyboardCardId ?? inspection.primary) === id) syncPortsControl();
    return geometryChanged || priorRailLayout !== overflowSocketLayout(node.footprint)
      ? incidentEdges.get(id) ?? [] : [];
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
  canvasInput?.bindingChanged(edge);
  if (activeDrags.has(edge.from.nodeId) || activeDrags.has(edge.to.nodeId)) activeCardMovement?.frameWires.add(edge.id);
  edgeById.set(edge.id, edge);
  if (edge.historical) historicalWires++;
  indexDiagnosticWire(edge);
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

function addCardShape(node: FixtureNode, progressive = false): void {
  if (node.lastSeenAt !== undefined) historyIds.add(node.id);
  indexPortLabels(node.id, node.ports);
  if (node.logicalKey) {
    diagnosticCards.set(node.logicalKey, node);
    if (node.lastSeenAt !== undefined) diagnostics?.remember?.(node.logicalKey, node.name);
  }
  const group = makeCard(node);
  cardGroups.set(node.id, group);
  if (node.lastSeenAt !== undefined) syncSavedCard(node);
  if (readablePortsEnabled && progressive && outsideViewport(node.x, node.y, node.width, cardHeight(node))) {
    cardLayer?.withoutAutoDraw(() => cardLayer?.add(group));
  } else cardLayer?.add(group);
  invalidateAlignmentCard?.(node.id);
  if (marqueeShape?.visible()) marqueeShape.moveToTop();
  localFraming?.updateCard(node);
  syncEdgeCardGeometry(node);
}

function setCardLastSeen(node: FixtureNode, lastSeenAt: number | undefined): void {
  if (lastSeenAt === undefined) {
    delete node.lastSeenAt;
    historyIds.delete(node.id);
  } else {
    node.lastSeenAt = lastSeenAt;
    historyIds.add(node.id);
  }
}

function publishSceneCounts(available: boolean): void {
  const detail: SceneCounts | undefined = available ? {
    nodes: splitSceneCount(nodeById.size, historyIds.size),
    connections: splitSceneCount(edgeById.size, historicalWires)
  } : undefined;
  root.dispatchEvent(new CustomEvent(sceneCountsEvent, { detail }));
}

function savedCardDecision(node: FixtureNode) {
  const key = node.logicalKey;
  if (!key || node.lastSeenAt === undefined || node.id !== rememberedCardId(key)) return 'current';
  // The displayed graph may retain saved assignments, even for a retired
  // owner. Only non-historical endpoints protect a card from local cleanup.
  for (const id of incidentEdges.get(node.id) ?? []) if (!edgeById.get(id)?.historical) return 'current';
  // Without rolling refresh, retain the original strict single-pass proof.
  return rememberedScan?.decision?.(key) ?? (rememberedScan?.eligibility(key) === 'eligible' ? 'confirmed' : 'waiting');
}

function savedCardInfo(node: FixtureNode) {
  const decision = savedCardDecision(node);
  const label = decision === 'confirmed' ? 'Not found in this scan' : 'Unconfirmed';
  let blocked = '';
  if (rememberedState?.loading) blocked = 'Waiting for saved layout.';
  else if (rememberedState?.conflicted) blocked = 'Saved map changed in another tab. Reload to review.';
  else if (!rememberedState?.canWrite) blocked = 'Saved map is not writable. Reload to retry.';
  else if (decision === 'current') blocked = 'Current or referenced nodes are protected.';
  else if (decision === 'waiting') blocked = rememberedScan?.stale?.() ? 'Bindings changed. Reload the map to review.' : 'Wait for discovery to finish or reload the map.';
  else if (decision === 'outage') blocked = 'Neither node list could be read. Refresh topology to retry.';
  const detail = blocked || (decision === 'unconfirmed' ? 'May reappear if rediscovered.' : '');
  return { label, detail, canRemove: !blocked, scope: REMEMBERED_EVIDENCE_SCOPE };
}

function savedCardExplanation(node: FixtureNode): string {
  if (node.lastSeenAt === undefined) return '';
  const time = new Date(Math.min(8.64e15, node.lastSeenAt)).toISOString();
  const { label, detail } = savedCardInfo(node);
  return `${label} · Last seen ${time}. ${detail || `Scan scope: ${REMEMBERED_EVIDENCE_SCOPE}.`}`;
}

function syncSavedCard(node: FixtureNode): void {
  const shapes = cardShapes.get(node.id), group = cardGroups.get(node.id);
  if (!shapes || !group) return;
  const history = node.lastSeenAt !== undefined;
  const available = history && savedCardInfo(node).canRemove;
  if (history) {
    const notFound = savedCardDecision(node) === 'confirmed';
    const inspectionKey = notFound ? 'saved-not-found' : 'saved-unconfirmed';
    const inspectionChanged = node.inspectionKey !== inspectionKey;
    node.inspectionKey = inspectionKey;
    node.displayStatus = node.displayQualifier = inspectionPresentation(node.inspectionKey).label;
    if (inspectionChanged) {
      syncCardInk(node, shapes);
      syncCardText(node, shapes);
    }
    node.tooltip = savedCardExplanation(node);
    group.setAttr('accessibleDescription', node.tooltip);
    syncCardStatus(node, shapes);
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

function removeSceneWire(edge: FixtureEdge): void {
  canvasInput?.bindingChanged(edge);
  unindexDiagnosticWire(edge);
  activeCardMovement?.frameWires.delete(edge.id);
  for (const { nodeId, portId } of [edge.from, edge.to]) {
    const incident = incidentEdges.get(nodeId);
    incident?.delete(edge.id);
    if (!incident?.size) incidentEdges.delete(nodeId);
    const byPort = portIncidentEdges.get(nodeId);
    const wires = byPort?.get(portId);
    wires?.delete(edge.id);
    if (!wires?.size) byPort?.delete(portId);
    if (!byPort?.size) portIncidentEdges.delete(nodeId);
  }
  wireGeometry.delete(edge.id);
  wirePicking?.remove(edge.id);
  edgeById.delete(edge.id);
  if (edge.historical) historicalWires--;
  wireShapes.get(edge.id)?.destroy();
  wireShapes.delete(edge.id);
  localFraming?.removeRoute(edge.id);
}

function removeSceneCards(ids: ReadonlySet<string>, committed = ids): void {
  // The transaction discarded layout even for cards kept mounted by discovery.
  // Keep their current screen position and selection, not the old pin or Undo.
  if (layoutUndo?.kind !== 'area' && layoutUndo?.members.some(entry => committed.has(('member' in entry ? entry.member : entry).node.id))) invalidateCardMovement();
  for (const id of committed) {
    pinnedCardIds.delete(id);
    restoredWindows.delete(id);
    sceneFootprintPreferences.delete(id);
    if (!ids.has(id) && readablePortsEnabled && nodeById.get(id)?.footprint) {
      refitPortWindows.add(id);
      pendingFootprints.add(id);
    }
  }
  if (!ids.size) return;
  const wires = new Set<string>();
  for (const id of ids) detachSceneCard(id, wires);
  nodes = nodes.filter(node => !ids.has(node.id));
  moveSelection.removeMissing(new Set(cardGroups.keys()));
  if (keyboardCardId && ids.has(keyboardCardId)) setKeyboardCard();
  if (!rememberedState) syncEdgeCardGeometry();
  reconcileInspection(ids, wires);
  if (wires.size) wireLayer?.batchDraw();
  cardLayer?.batchDraw();
}

function detachSceneCard(id: string, wires: Set<string>): void {
  if (activeDrags.has(id) || canvasInput?.ownsCard(id)) cancelCanvasInput();
  for (const edgeId of incidentEdges.get(id) ?? []) {
    wires.add(edgeId);
    removeSceneWire(edgeById.get(edgeId)!);
  }
  if (hoveredCardId === id) hoveredCardId = undefined;
  cardGroups.get(id)?.destroy();
  cardGroups.delete(id);
  invalidateAlignmentCard?.(id);
  selectionOutlines.delete(id);
  cardShapes.delete(id);
  socketRows.delete(id);
  destroyFootprintRowPool(id);
  resizeGrips.delete(id);
  overflowRails.delete(id);
  portLabels.delete(id);
  const key = nodeById.get(id)?.logicalKey;
  if (key && diagnosticCards.get(key)?.id === id) diagnosticCards.delete(key);
  nodeById.delete(id);
  historyIds.delete(id);
  rememberedOccupancy?.remove(id);
  pendingFootprints.delete(id);
  refitPortWindows.delete(id);
  rememberFootprintBlockers(id);
  localFraming?.removeCard(id);
  edgeNavigation?.removeCard(id);
}

function occupiedCards(excludeDragOriginOf?: string): FixtureNode[] {
  // A grip changes only the bottom edge. Reserve the union of preview and
  // rollback until the pointer releases ownership.
  const resize = canvasInput?.activeResize();
  const occupied = [...nodeById.values()].map(node => {
    if (resize?.id === node.id && resize.before.height > cardHeight(node)) return { ...node, footprint: resize.before };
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

function beginFootprintResize(id: string) {
  const node = nodeById.get(id), before = node?.footprint;
  if (!node || !before || !resizeGrips.get(id)?.isVisible() || rememberedState?.conflicted) return;
  finishPortWheel();
  let next = before;
  let requested = before.capacity;
  let closed = false;
  const generation = sceneGenerationActive;
  const current = () => !closed && generation === sceneGenerationActive && canUseCanvasInput() && nodeById.get(id) === node && node.footprint === next;
  const paint = (footprint: CardFootprint) => {
    // Bindings discovered during a resize use the same live geometry as those
    // present at pointerdown. Recompute current incident wires on rollback too.
    const dirty = new Set<string>();
    applyFootprint(node, footprint, dirty, { preview: true });
    settleSceneWires(dirty);
    refreshFootprintDetails(id);
  };
  const settle = (cancel: boolean) => {
    if (closed) return;
    const valid = current();
    closed = true;
    if (nodeById.get(id) !== node || node.footprint !== next) return;
    if (next !== before) paint(before);
    if (!cancel && valid && requested !== before.capacity) {
      announceFootprintResize(resizeCardPorts(id, { mode: 'custom', rows: requested }));
    }
  };
  return {
    id, before,
    update(delta: number) {
      if (!current() || !Number.isFinite(delta)) return;
      const rows = Math.max(0, Math.min(MAX_PHYSICAL_PORT_ROWS, before.capacity + Math.round(delta / PORT_ROW_HEIGHT)));
      if (rows === requested) return;
      requested = rows;
      const candidate = rows === before.capacity ? before : footprintDecision(node, { mode: 'custom', rows }, viewportHeight, true,
        rememberedOccupancy, true, before).next;
      if (sameFootprintWindow(candidate, next)) return;
      next = candidate;
      paint(next);
    },
    finish: () => settle(false),
    cancel: () => settle(true)
  };
}

function refreshFootprintDetails(id: string): void {
  localFraming?.bounds();
  refreshActiveCardDescription();
  syncPortsControl();
  refreshBindingDetails(new Set([id]), new Set());
  cardLayer?.batchDraw();
}

function announceFootprintResize(message: string): void {
  if (message) setCardAccessibleMessage(message);
}

function sameFootprintWindow(a: CardFootprint, b: CardFootprint): boolean {
  return PORT_SIDES.every(side => a.rows[side] === b.rows[side] && a.start(side) === b.start(side));
}

function publishResizedFootprint(node: FixtureNode, footprint: CardFootprint): void {
  const dirty = new Set<string>();
  if (applyFootprint(node, footprint, dirty)) finishFootprints(dirty);
  refreshFootprintDetails(node.id);
}

function rememberResize(member: MoveMember, before: LayoutReplayCard, beforePreference: RememberedSize | null,
  afterPreference: RememberedSize | null): void {
  layoutUndo = { kind: 'resize', generationActive: sceneGenerationActive, members: [member], before, beforePreference, afterPreference };
  refreshMoveUndo?.();
  announceLayoutUndo?.('Card resized · Undo');
}

function undoResize(undo: ReplayableResize, done: () => void): boolean {
  const [member] = undo.members;
  const { node } = member, id = node.id;
  const state = rememberedState?.retired ? undefined : rememberedState;
  const key = state && node.logicalKey;
  const target = () => {
    const before = undo.before;
    if (layoutUndo !== undo || undo.generationActive !== sceneGenerationActive || !undo.generationActive() ||
      !sameMountedMember(member) || !node.footprint || !before.rows || !before.starts || !before.visible ||
      arrangePositionChanged(node, before) || pinnedCardIds.has(id) !== before.pinned || node.width !== before.width ||
      !sameRememberedRow(key ? state.sizes.get(key) ?? null : sceneFootprintPreferences.get(id) ?? null, undo.afterPreference)) return;
    const footprint = node.footprint.restoreWindow(before.rows, before.starts, before.visible);
    if (footprint.height > node.footprint.height && (node.y + footprint.height > SESSION_LAYOUT_WORLD_LIMIT ||
      (rememberedOccupancy?.growthLimit(node, node.footprint.height, footprint.height).height ?? Infinity) < footprint.height)) return;
    return sameFootprintWindow(footprint, node.footprint) ? node.footprint : footprint;
  };
  if (!target()) { announceLayoutUndo?.('Cannot undo resize: the card, its size preference or available space changed.'); return false; }
  const finish = (footprint: CardFootprint) => {
    restoredWindows.delete(id);
    pendingFootprints.delete(id);
    publishResizedFootprint(node, footprint);
    preserveRestoredWindow(node);
    invalidateCardMovement();
    done();
  };
  if (!key || !state) {
    const footprint = target()!;
    if (undo.beforePreference) sceneFootprintPreferences.set(id, undo.beforePreference); else sceneFootprintPreferences.delete(id);
    finish(footprint);
    return true;
  }
  return layoutShell()?.saveGroupLayout(temporary => {
    const footprint = target();
    if (!footprint || state.conflicted) return Promise.resolve({ status: state.conflicted ? 'conflict' : 'obsolete' });
    const ephemeral = temporary || state.temporaryLayout;
    const delta = { sizes: new Map([[key, undo.beforePreference]]) };
    return runLayoutCommand(undo.generationActive, check => {
      const owns = () => check() && !!target();
      return state.commitLayout(delta, owns);
    }, unsaved => { state.publishLayout(delta, unsaved); finish(footprint); }, ephemeral, false, undefined, undefined, true);
  }, 'undo-resize') ?? false;
}

/** One operator command for pointer and inspector; preview never stages a size. */
function resizeCardPorts(nodeId: string, request: FootprintResizeRequest): string {
  if (footprintBusy()) return 'Card sizing is unavailable while a canvas interaction is active.';
  finishPortWheel();
  const { mode } = request;
  if (mode === 'custom') {
    try { validateCustomRows(request.rows); } catch (error) { return (error as Error).message; }
  }
  const node = nodeById.get(nodeId);
  const group = cardGroups.get(nodeId);
  const shapes = cardShapes.get(nodeId);
  const oldFootprint = node?.footprint;
  if (!node || !group || !shapes || !oldFootprint) return 'Card sizing is not available.';
  if (!readablePortsEnabled) {
    const proposed = mode === 'auto' || mode === 'custom' ? undefined : oldFootprint.resize(mode, inspectedPorts(node));
    if (proposed && mode === 'expand' && (!canExpandFootprint(node, proposed, occupiedCards(nodeId)) || pendingAnchorOverlaps?.(node, proposed.height))) {
      return 'Not enough room to expand. Move this card away from its neighbours and try again.';
    }
    if (proposed) publishResizedFootprint(node, proposed);
    return mode === 'expand' ? 'Ports expanded.' : 'Ports compacted.';
  }
  const member = movementMember(nodeId);
  if (!member) return 'Card sizing is not available.';
  const state = rememberedState?.retired ? undefined : rememberedState, key = state && node.logicalKey;
  const size: RememberedSize | null = request.mode === 'auto' ? null : request.mode === 'compact'
    ? { mode: request.mode, compactRows: oldFootprint.compactBaseline } : request;
  const preference = size ?? { mode: 'auto' as const };
  const decide = () => footprintDecision(node, preference, viewportHeight, true, rememberedOccupancy, true);
  const publish = (decision: ReturnType<typeof decide>, before: LayoutReplayCard, prior: RememberedSize | null) => {
    pendingFootprints.delete(nodeId);
    restoredWindows.delete(nodeId);
    rememberFootprintBlockers(nodeId, decision.blockers);
    publishResizedFootprint(node, decision.next);
    rememberResize(member, before, prior, size);
    return mode === 'auto' ? 'Automatic port sizing restored.' : mode === 'compact' ? 'Ports compacted.'
      : `Requested ${decision.requested} rows; fitted ${decision.next.capacity}.${decision.constrained ? ' Growth will retry when space clears.' : ''}`;
  };
  if (!state || !key) {
    const prior = sceneFootprintPreferences.get(nodeId) ?? null;
    const decision = decide();
    if (sameRememberedRow(prior ?? { mode: 'auto' }, preference) && decision.next === oldFootprint) return 'Card sizing unchanged.';
    sceneFootprintPreferences.set(nodeId, preference);
    pendingFootprints.delete(nodeId);
    restoredWindows.delete(nodeId);
    rememberFootprintBlockers(nodeId, decision.blockers);
    const before = captureLayoutCard(node, member.before.pinned);
    publishResizedFootprint(node, decision.next);
    rememberResize(member, before, prior, preference);
    return mode === 'auto' ? 'Automatic port sizing restored.' : mode === 'compact' ? 'Ports compacted.'
      : `Requested ${decision.requested} rows; fitted ${decision.next.capacity}.${decision.constrained ? ' Growth will retry when space clears.' : ''}`;
  }
  if (state.conflicted) return 'Size preference not saved: this map changed in another tab.';
  const generation = sceneGenerationActive;
  const current = () => generation === sceneGenerationActive && generation() && sameMountedMember(member) &&
    node.footprint === oldFootprint && !arrangePositionChanged(node, member.before) && !state.retired;
  const admitted = layoutShell()?.saveGroupLayout(temporary => {
    if (!current() || state.conflicted) return Promise.resolve({ status: state.conflicted ? 'conflict' : 'obsolete' });
    const ephemeral = temporary || state.temporaryLayout, loading = state.loading;
    const abort = new AbortController();
    const delta = { sizes: new Map([[key, size]]) };
    let before: LayoutReplayCard, prior: RememberedSize | null, decision: ReturnType<typeof decide>;
    return runLayoutCommand(generation, async check => {
      const owns = () => check() && current() && !abort.signal.aborted;
      if (state.loading) await new Promise<void>(resolve => {
        abort.signal.addEventListener('abort', () => resolve(), { once: true });
        void state.waitForRead().then(() => resolve());
      });
      if (!owns()) return { status: 'obsolete' };
      prior = state.sizes.get(key) ?? null;
      const baseline = loading && prior ? footprintDecision(node, prior, viewportHeight, true, rememberedOccupancy, true).next : oldFootprint;
      before = captureLayoutCard(node, pinnedCardIds.has(nodeId), node, baseline);
      decision = decide();
      if (sameRememberedRow(prior, size) && decision.next === oldFootprint) return { status: 'unchanged' };
      return ephemeral ? { status: 'temporary' } : state.commitLayout(delta, owns);
    }, unsaved => { state.publishLayout(delta, unsaved); announceFootprintResize(publish(decision, before, prior)); },
    ephemeral, true, undefined, () => abort.abort(), true);
  }, 'resize');
  return admitted ? 'Saving port sizing preference.' : 'Card sizing is not available while a layout command is active.';
}

function syncPortsControl(): void {
  const id = keyboardCardId ?? inspection.primary;
  const card = id ? nodeById.get(id) : undefined;
  const footprint = card?.footprint;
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

function openBindingChooser(context: ChooserContext, focus = false): void {
  if (!canUseCanvasInput() || canvasGestureBusy()) return;
  finishPortWheel();
  bindingChooser?.choose(context, focus);
  mapKeyController?.checkOverlap();
}

function adjustPrimaryForInspector(nodeId: string | undefined = inspection.primary, keepOnscreen = false): boolean {
  const subject = nodeId ? nodeById.get(nodeId) : undefined;
  const group = subject ? cardGroups.get(subject.id) : undefined;
  const panel = root.querySelector<HTMLElement>('#topology-binding-chooser:not([hidden])');
  if (!stage || !subject || !group || !panel) return false;
  panel.classList.remove('canvas-binding-chooser--left');

  const viewRect = stageHost.getBoundingClientRect();
  if (!viewRect.width || !viewRect.height) return false;
  const scale = stage.scaleX();
  const localBounds = group.getClientRect({ skipTransform: true });
  const point = group.getAbsoluteTransform().point({ x: localBounds.x, y: localBounds.y });
  const card = { x: point.x, y: point.y, width: localBounds.width * scale, height: localBounds.height * scale };
  const toLocalRect = (rect: DOMRect) => ({ x: rect.left - viewRect.left, y: rect.top - viewRect.top, width: rect.width, height: rect.height });
  const intersects = (a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) =>
    a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
  let panelRect = toLocalRect(panel.getBoundingClientRect());
  const panelCoversCard = () => intersects(card, panelRect);

  if (panelCoversCard() && viewRect.width >= 720) {
    panel.classList.add('canvas-binding-chooser--left');
    panelRect = toLocalRect(panel.getBoundingClientRect());
    if (panelCoversCard()) {
      panel.classList.remove('canvas-binding-chooser--left');
      panelRect = toLocalRect(panel.getBoundingClientRect());
    }
  }
  mapKeyController?.checkOverlap();
  if (!panelCoversCard() && !keepOnscreen) return false;

  const delta = inspectionPan(
    { width: viewRect.width, height: viewRect.height }, panelRect, card,
    { x: card.x + card.width / 2, y: card.y + card.height / 2 }
  );
  if (!delta.x && !delta.y) return false;
  stage.position({ x: stage.x() + delta.x, y: stage.y() + delta.y });
  syncEdgeCamera();
  scheduleViewPaint();
  stage.batchDraw();
  saveCamera();
  return true;
}

function primaryVisible(): boolean {
  const subject = inspection.primary ? nodeById.get(inspection.primary) : undefined;
  const group = subject ? cardGroups.get(subject.id) : undefined;
  if (!stage || !subject || !group || !viewportWidth || !viewportHeight) return false;
  const localBounds = group.getClientRect({ skipTransform: true });
  const point = group.getAbsoluteTransform().point({ x: localBounds.x, y: localBounds.y });
  const scale = stage.scaleX();
  const card = { x: point.x, y: point.y, width: localBounds.width * scale, height: localBounds.height * scale };
  // updateViewport runs after responsive CSS has already moved the panel. Use
  // the prior stage dimensions only to decide whether this primary was in view;
  // adjustPrimaryForInspector measures the new panel and new viewport later.
  return card.x < viewportWidth && card.x + card.width > 0 && card.y < viewportHeight && card.y + card.height > 0;
}

function openBindingInspector(context: ChooserContext, focus = false): void {
  areas?.cancel();
  if (!canUseCanvasInput() || canvasGestureBusy()) return;
  finishPortWheel();
  bindingChooser?.dismissTemporary();
  if (!context.binding && (inspection.primary !== context.nodeId || inspection.target && 'edgeId' in inspection.target)) setTrace();
  bindingChooser?.inspect(context, focus);
  adjustPrimaryForInspector(context.nodeId);
}

// Sample at dispatch, not on every pan frame. Use the actual card body, not
// the padded paint window or a DOM measurement for each queued owner.
function ownerInView(key: string): boolean {
  if (!stage || !viewportDrawable || previewFrozen || pageDisposed) return false;
  const card = diagnosticCards.get(key);
  if (!card) return false;
  const group = cardGroups.get(card.id);
  if (!group?.isVisible()) return false;
  const scale = stage.scaleX();
  const x = stage.x() + group.x() * scale, y = stage.y() + group.y() * scale;
  return x < viewportWidth && x + card.width * scale > 0 && y < viewportHeight && y + cardHeight(card) * scale > 0;
}

function locateDiscoveryNode(key: string): boolean {
  // Both renderers derive the card ID from the logical SimpleName key.
  const id = rememberedCardId(key);
  if (!stage || !viewportDrawable || !bindingChooser || !cardGroups.has(id) || !nodeById.has(id) ||
    !canUseCanvasInput() || canvasGestureBusy() || canvasInput?.hasPress()) return false;
  setKeyboardCard(id);
  setTrace();
  openBindingInspector({ nodeId: id }, true);
  adjustPrimaryForInspector(id, true);
  return true;
}

function focusPortsStage(nodeId?: string): void {
  if (!nodeId || !cardGroups.has(nodeId)) { focusCanvasFromPointer(); return; }
  // Restoring DOM focus must not replace the exact binding selection.
  restoreCardFocus = nodeId;
  stageHost.focus({ preventScroll: true });
  restoreCardFocus = undefined;
  keyboardCardId = nodeId;
  moveSelection.setFocus(nodeId);
  if (nodes[keyboardCardIndex]?.id !== nodeId) keyboardCardIndex = nodes.findIndex(node => node.id === nodeId);
  refreshActiveCardDescription();
  cardLayer?.batchDrawScene();
}

function installBindingChooser(host: HTMLElement): void {
  pageControls = document.createElement('div');
  pageControls.className = 'canvas-port-page-controls';
  for (const side of PORT_SIDES) for (const direction of OVERFLOW_DIRECTIONS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = `${direction === 'above' ? 'Previous' : 'Next'} ${side} port page`;
    button.addEventListener('click', () => {
      const id = keyboardCardId ?? inspection.primary;
      if (!id || !canPagePorts()) return;
      keyboardPortSide = side;
      turnPortPage(id, side, direction);
    });
    pageControls.append(button);
    pageButtons.push({ side, direction, button });
  }
  host.append(pageControls);
  syncPortsControl();
  bindingChooser = new BindingChooser(host, {
    nodeDestination: inspectorDestination,
    ...(diagnostics ? {
      diagnostics: () => diagnostics,
      diagnosticKey: (id: string) => nodeById.get(id)?.logicalKey,
      sample({ id, identity }) {
        const edge = currentBinding(edgeById, id, identity);
        return edge && sampleForEdge(edge);
      },
    } : {}),
    healthChecksEnabled: () => healthChecksEnabled,
    loadHostImage: hostName => hostImageCache.load(hostName),
    camera: () => stage && viewportDrawable ? { ...stage.position(), scale: stage.scaleX() } : undefined,
    restoreCamera(saved, subjectEnd) {
      if (!stage || !canUseCanvasInput() || !viewportDrawable || canvasGestureBusy()) return;
      // Back publishes the validated subject before restoring its camera.
      // Keep subsequent P/port navigation on that subject, not the last peer.
      const subject = inspection.view;
      if (subject && nodeById.has(subject.nodeId)) {
        setKeyboardCard(subject.nodeId);
        const binding = subject.binding && currentBinding(edgeById, subject.binding.id, subject.binding.identity);
        const preferred = binding && subjectEnd && binding[subjectEnd];
        const endpoint = preferred?.nodeId === subject.nodeId ? preferred
          : binding && (binding.from.nodeId === subject.nodeId ? binding.from : binding.to);
        activePortId = endpoint?.nodeId === subject.nodeId ? endpoint.portId : undefined;
        keyboardPortSide = activePortId ? nodeById.get(subject.nodeId)?.footprint?.attachment(activePortId)?.side : undefined;
        refreshActiveCardDescription();
      }
      stage.scale({ x: saved.scale, y: saved.scale });
      stage.position({ x: saved.x, y: saved.y });
      syncEdgeCamera();
      scheduleViewPaint();
      stage.batchDraw();
      saveCamera();
    },
    navigate(choice, end) {
      if (!stage || !canUseCanvasInput() || !viewportDrawable || canvasGestureBusy() || canvasInput?.hasPress()) return false;
      const endpoint = currentBinding(edgeById, choice.id, choice.identity)?.[end];
      if (!endpoint) return false;
      const node = nodeById.get(endpoint.nodeId);
      if (!node || !hasRouteSocket(node, endpoint.portId)) return false;
      if (node.footprint) {
        const before = overflowSocketLayout(node.footprint);
        const moved = node.footprint.reveal(endpoint.portId);
        if (moved.length) updatePortWindows(new Map([[node.id, portsNeedingWindowGeometry(node, moved, before)]]), false);
      }
      setKeyboardCard(node.id);
      setInspectionPrimary(node.id);
      activePortId = endpoint.portId;
      keyboardPortSide = node.footprint?.attachment(endpoint.portId)?.side;
      setTrace({ edgeId: choice.id, preservePortWindows: true });
      refreshActiveCardDescription();
      const viewport = stageHost.getBoundingClientRect();
      const panel = host.querySelector<HTMLElement>('#topology-binding-chooser:not([hidden])')?.getBoundingClientRect();
      const transform = stage.getAbsoluteTransform();
      const scale = stage.scaleX();
      const delta = inspectionPan(viewport, panel && { x: panel.left - viewport.left, y: panel.top - viewport.top,
        width: panel.width, height: panel.height }, { ...transform.point(node), width: node.width * scale, height: cardHeight(node) * scale },
      transform.point(portPoint(node, endpoint.portId)));
      if (delta.x || delta.y) {
        stage.position({ x: stage.x() + delta.x, y: stage.y() + delta.y });
        syncEdgeCamera();
        scheduleViewPaint();
        stage.batchDraw();
        saveCamera();
      }
      return true;
    },
    inspectionChanged(context, userAction, clearTrace) {
      if (pageDisposed) return;
      if (userAction) inspection.revision++;
      const wasOpen = !!inspection.view;
      inspection.view = context;
      const binding = context?.binding;
      const edge = binding && currentBinding(edgeById, binding.id, binding.identity);
      if (context) {
        const key = nodeById.get(context.nodeId)?.logicalKey;
        const owner = edge?.ownerId ? nodeById.get(edge.ownerId)?.logicalKey : undefined;
        diagnostics?.inspect(key, owner);
      } else diagnostics?.inspect();
      if (!context) { setTrace(); return; }
      if (!wasOpen) cardLayer?.batchDrawScene();
      setInspectionPrimary(context.nodeId);
      if (clearTrace) { setTrace(); return; }
      if (binding && edge &&
          (inspection.exactIdentity !== binding.identity || !inspection.target || !('edgeId' in inspection.target) || inspection.target.edgeId !== binding.id)) {
        setTrace({ edgeId: binding.id });
      }
    },
    bindingUnavailable: ({ id }) => edgeById.has(id) ? 'This binding was reassigned.' : 'This binding was removed.',
    read(context, temporary) {
      const { nodeId, side, direction, role, overlap, binding } = context;
      const emptyControls = { overflowBySide: { left: 0, right: 0 }, canExpand: false, canCompact: false };
      if (overlap) {
        // Refresh the surviving rows of this publication, never borrow an
        // identity from the replacement plan or a reused binding ID.
        const wires = [...overlap].flatMap(([id, identity]) => {
          const edge = currentBinding(edgeById, id, identity);
          return edge ? [edge] : [];
        });
        if (!wires.length) return;
        return { name: 'Choose an exact binding', choices: bindingChoices(undefined, wires, nodeById), ...emptyControls };
      }
      const node = nodeById.get(nodeId);
      if (!node) return;
      const iconHost = hasConfirmedPresence(node) ? node.iconHost : undefined;
      if (binding) {
        const edge = currentBinding(edgeById, binding.id, binding.identity);
        if (!edge || !nodeById.has(edge.from.nodeId) || !nodeById.has(edge.to.nodeId)) return;
        return { name: node.name, ...(iconHost ? { iconHost } : {}), ...(node.hostDescription ? { hostDescription: node.hostDescription } : {}), choices: bindingChoices(undefined, [edge], nodeById), ...emptyControls };
      }
      const wires = [...(incidentEdges.get(nodeId) ?? [])].flatMap(id => {
        const edge = edgeById.get(id);
        return edge ? [edge] : [];
      });
      const choices = bindingChoices(node, wires, nodeById, context);
      const footprint = node.footprint;
      if (!footprint) return { name: node.name, ...(iconHost ? { iconHost } : {}), ...(node.hostDescription ? { hostDescription: node.hostDescription } : {}), choices, ...emptyControls };
      if (temporary && !choices.length) return;
      const preference = footprintPreferenceFor(node);
      const requestedRows = preference.mode === 'custom' ? preference.rows! : preference.mode === 'expand'
        ? Math.max(footprint.counts.left, footprint.counts.right, footprint.capacity) : footprint.capacity;
      return { name: node.name, ...(iconHost ? { iconHost } : {}), ...(node.hostDescription ? { hostDescription: node.hostDescription } : {}), choices, ...(side ? {
        overflowPorts: footprint.overflowCount(side, direction, role),
        overflowDirections: { above: footprint.overflowCount(side, 'above'), below: footprint.overflowCount(side, 'below') },
        overflowRoles: { alias: footprint.overflowCount(side, direction, 'alias'), local: footprint.overflowCount(side, direction, 'local') }
      } : {}),
        overflowBySide: { left: footprint.overflowCount('left'), right: footprint.overflowCount('right') },
        canExpand: !temporary && footprint.canExpand, canCompact: !temporary && footprint.canCompact,
        ...(!temporary && readablePortsEnabled ? { footprintMode: preference.mode, footprintRows: requestedRows, fittedRows: footprint.capacity,
          ...(requestedRows > footprint.capacity ? { footprintConstraint: footprintBlockers.has(nodeId)
            ? 'Growth will retry when there is room below this card.' : 'The card has reached a safe layout limit.' } : {}) } : {}),
        ...(temporary || node.lastSeenAt === undefined ? {} : { savedMap: {
          ...savedCardInfo(node), lastSeenAt: node.lastSeenAt
        } }) };
    },
    resize: ({ nodeId }, mode) => resizeCardPorts(nodeId, { mode }),
    resizeFootprint: ({ nodeId }, request) => resizeCardPorts(nodeId, request),
    forget(context) { const node = nodeById.get(context.nodeId); if (node) requestForget?.(node); },
    isTraced({ id, identity }) {
      const target = trace.target;
      return !!(target && 'edgeId' in target && target.edgeId === id && currentBinding(edgeById, id, identity));
    },
    previewOverlap(choices) {
      overlapTrace = choices ? traceWireSet(choices.map(({ id }) => id), edgeById) : undefined;
      applyTracePaint();
    },
    select(context, { id: edgeId, identity }, temporary) {
      if (!canUseCanvasInput() || canvasGestureBusy() || canvasInput?.hasPress()) return false;
      const node = nodeById.get(context.nodeId);
      const edge = currentBinding(edgeById, edgeId, identity);
      if (!edge) return false;
      if (context.overlap) {
        if (context.overlap.get(edgeId) !== identity) return false;
        // Unlike a rail choice this is inspection, not a port-window reveal.
        setTrace({ edgeId, preservePortWindows: true });
        return true;
      }
      if (!node) return false;
      const ports = [edge.from, edge.to].filter(point => bindingEndpointMatches(node, point, context));
      if (!ports.length) return false;
      const beforeLayout = node.footprint ? overflowSocketLayout(node.footprint) : '';
      const moved = ports.flatMap(({ portId }) => node.footprint?.reveal(portId) ?? []);
      if (moved.length) updatePortWindows(new Map([[node.id, portsNeedingWindowGeometry(node, moved, beforeLayout)]]), false);
      if (temporary) {
        // Overflow choices keep keyboard access to the newly revealed port;
        // neither this focus nor tracing mutates the move selection set.
        setKeyboardCard(node.id);
        setInspectionPrimary(inspection.view?.nodeId ?? node.id);
        setTrace({ edgeId });
        keyboardPortSide = context.side ?? node.footprint?.attachment(ports[0]!.portId)?.side;
        activePortId = ports.find(({ portId }) => logicalVisiblePort(node, portId))?.portId;
        refreshActiveCardDescription();
      } else setTrace({ edgeId });
      return true;
    },
    restoreFocus: previous => {
      if (previous && previous !== stageHost && previous.isConnected && !previous.closest('[hidden], [inert], :disabled')) previous.focus({ preventScroll: true });
      else if (inspection.primary ?? keyboardCardId) focusPortsStage(inspection.primary ?? keyboardCardId);
      else focusCanvasFromPointer();
    }
  });
  bindingChooser.setWireInk(colors.wireInk);
  bindingChooser.setSuspended(previewFrozen);
  mapKeyController?.checkOverlap(); // The chooser is mounted after the key controller.
}

function createMapKey(document: Document): { panel: HTMLElement; refresh: () => void } {
  const descriptionPrefix = `map-key-description-${++mapKeyDescriptionSequence}`;
  const key = document.createElement('div');
  key.className = 'canvas-map-key';
  key.setAttribute('aria-label', mapKeyCopy.title);
  const content = document.createElement('div');
  content.className = 'canvas-map-key-content';
  const paints: Array<() => void> = [];
  const makeSample = (spec: MapKeySample) => {
    const sample = document.createElement('span');
    sample.className = `canvas-map-key-sample canvas-map-key-${spec.shape}`;
    sample.setAttribute('aria-hidden', 'true');
    if (spec.shape === 'lines') {
      for (const { kind, ink, pattern, opacity, arrow } of spec.lines) {
        const line = document.createElement('span');
        line.className = `canvas-map-key-line canvas-map-key-line-${kind}`;
        line.style.borderBlockStartStyle = pattern;
        line.style.opacity = String(opacity);
        paints.push(() => { line.style.borderColor = colors.wireInk[ink]; });
        if (arrow) line.classList.add('canvas-map-key-line-arrow');
        sample.append(line);
      }
      if (spec.faultMark) {
        const mark = document.createElement('span');
        mark.className = 'canvas-map-key-fault';
        mark.textContent = spec.faultMark;
        paints.push(() => { mark.style.color = bindingFaultInk(); });
        sample.append(mark);
      }
    } else if (spec.shape === 'card') {
      const { outline, fill } = spec;
      paints.push(() => {
        sample.style.borderColor = colors.presenceInk[outline] ?? (colors.systemCardEdge || cardEdgeColor(1, colors.cardEdgeOverview, colors.cardEdge));
        if (fill) sample.style.backgroundColor = colors.inspectionInk[fill];
      });
      if (spec.innerRing) {
        const ring = document.createElement('span');
        ring.className = 'canvas-map-key-inner-ring';
        paints.push(() => { ring.style.borderColor = colors.activeEdge; });
        sample.append(ring);
      }
    } else if (spec.shape === 'sockets') {
      for (const socket of spec.sockets) {
        const dot = document.createElement('span');
        dot.className = `canvas-map-key-socket-${socket.state}-${socket.kind}`;
        dot.style.cssText = 'display:inline-block;width:.6rem;height:.6rem;border:2px solid;border-radius:50%;margin-inline-end:.15rem';
        paints.push(() => {
          const presentation = socketPresentation(socket.state, socket.kind);
          const ink = colors[presentation.ink];
          dot.style.borderColor = ink;
          dot.style.backgroundColor = presentation.fill === 'kind' ? ink : colors.surface;
        });
        sample.append(dot);
      }
    } else if (spec.shape === 'count') {
      sample.textContent = String(spec.value);
      paints.push(() => {
        sample.style.backgroundColor = bindingFaultInk();
        sample.style.color = colors.surface;
      });
    } else {
      sample.textContent = spec.mark;
      paints.push(() => { sample.style.color = colors.muted; });
    }
    return sample;
  };
  for (const { title, rows } of mapKeyGroups()) {
    const section = document.createElement('section'); section.className = 'canvas-map-key-group';
    const heading = document.createElement('h3'); heading.textContent = title;
    const list = document.createElement('ul');
    for (const row of rows) {
      const item = document.createElement('li'); item.className = 'canvas-map-key-item'; item.dataset.state = row.keys.join(' ');
      item.tabIndex = -1;
      const description = `${row.description} ${row.explanation}`;
      item.dataset.hint = description;
      const accessible = document.createElement('span');
      accessible.hidden = true;
      accessible.id = `${descriptionPrefix}-${row.keys[0]}`;
      accessible.textContent = description;
      item.setAttribute('aria-describedby', accessible.id);
      const copy = document.createElement('span');
      const label = document.createElement('strong'); label.textContent = row.label;
      copy.append(label);
      item.append(makeSample(row.sample), copy, accessible); list.append(item);
    }
    section.append(heading, list); content.append(section);
  }
  key.append(content);
  const refresh = () => { if (colors) for (const paint of paints) paint(); };
  refresh();
  return { panel: key, refresh };
}

function refreshBindingDetails(cards: ReadonlySet<string>, wires: ReadonlySet<string>): void {
  const edgeAffected = (id: string) => {
    if (wires.has(id)) return true;
    const edge = edgeById.get(id);
    return !!edge && (cards.has(edge.from.nodeId) || cards.has(edge.to.nodeId));
  };
  bindingChooser?.refreshIf(({ nodeId, binding, overlap }) => {
    if (cards.has(nodeId)) return true;
    if (binding) return edgeAffected(binding.id);
    for (const id of overlap?.keys() ?? incidentEdges.get(nodeId) ?? []) if (edgeAffected(id)) return true;
    return false;
  });
}

/** Consume the published scene, never an inspection snapshot from a pending read. */
function reconcileInspection(cards: ReadonlySet<string>, wires: ReadonlySet<string>): void {
  const primary = inspection.primary;
  if (primary && cards.has(primary) && !nodeById.has(primary)) {
    bindingChooser?.close();
    setInspectionPrimary(undefined);
  }
  const { target, exactIdentity } = inspection;
  if (target) {
    const staleSocketBinding = 'port' in target && [...(inspection.socketBindings ?? [])].find(([id, identity]) =>
      wires.has(id) && !currentBinding(edgeById, id, identity));
    const valid = 'edgeId' in target ? exactIdentity !== undefined && currentBinding(edgeById, target.edgeId, exactIdentity) !== undefined
      : !staleSocketBinding && portLabels.get(target.port.nodeId)?.has(target.port.portId);
    if (!valid) {
      inspection.target = undefined;
      inspection.exactIdentity = undefined;
      if ('port' in target && !inspection.view && inspection.previousPrimary && nodeById.has(inspection.previousPrimary)) {
        setInspectionPrimary(inspection.previousPrimary);
      }
      projectInspectionTrace();
      if ('port' in target && inspection.view) {
        bindingChooser?.reportBindingChange(staleSocketBinding && edgeById.has(staleSocketBinding[0])
          ? 'A traced binding was reassigned.' : 'A traced binding or port was removed.');
      }
    } else if ('edgeId' in target ? wires.has(target.edgeId) : cards.has(target.port.nodeId) ||
        [...trace.edgeIds].some(id => wires.has(id)) || [...(portIncidentEdges.get(target.port.nodeId)?.get(target.port.portId) ?? [])].some(id => wires.has(id))) {
      projectInspectionTrace();
    }
  }
  if (wires.size && (wireVisibility === 'selected' || inspection.primary)) syncWirePresentation();
  if (keyboardCardId && cards.has(keyboardCardId)) refreshActiveCardDescription();
  refreshBindingDetails(cards, wires);
}

function localSceneChanges(newWires: Set<string>, changedGeometryWires: Set<string>, changedCards?: Set<string>) {
  return {
    nodes: nodeById,
    occupiedNodes: () => occupiedCards(),
    patchCard(card: LocalCardPatch) {
      changedCards?.add(card.id);
      const incident = [...patchCard(card)];
      for (const edgeId of incident) changedGeometryWires.add(edgeId);
      return incident;
    },
    addCard(node: FixtureNode) {
      changedCards?.add(node.id);
      restoreLateCard?.(node);
      nodes.push(node);
      nodeById.set(node.id, node);
      addCardShape(node, true);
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
  const added = new Set<string>();
  const addedCards = new Set<string>();
  const more = projection.drainFrame(localSceneChanges(added, new Set(), addedCards));
  for (const id of added) wireLayer?.add(makeWire(edgeById.get(id)!));
  if (added.size) settleSceneWires(added);
  reconcileInspection(addedCards, added);
  publishRouteStatus();
  if (nodes.length > cardCount) markPlacementDirty();
  if (localFraming.revision !== before) {
    localFraming.bounds();
    cardLayer?.batchDraw();
  }
  return more;
}

interface SceneArrangement {
  positions: ReadonlyMap<string, Point>;
  sizes: ReadonlyMap<string, CardFootprint>;
}

function arrangeScene({ positions, sizes }: SceneArrangement, saved = false, restoring = false): boolean {
  if (pageDisposed || !stage || !localFraming || (!saved && canvasGestureBusy())) return false;
  const affected = new Set<string>();
  let moved = false;
  for (const [id, point] of positions) {
    const node = nodeById.get(id);
    const group = cardGroups.get(id);
    if (!node || !group || pinnedCardIds.has(id) || !arrangePositionChanged(node, point)) continue;
    node.x = point.x;
    node.y = point.y;
    group.position(point);
    localFraming.updateCard(node);
    if (rememberedOccupancy) syncEdgeCardGeometry(node);
    if (!saved) saveCardPosition(node, true);
    moved = true;
    for (const edgeId of incidentEdges.get(id) ?? []) affected.add(edgeId);
  }
  if (sizes.size) {
    for (const [id, size] of sizes) {
      const node = nodeById.get(id);
      if (node) {
        restoredWindows.delete(id);
        applyFootprint(node, size, affected);
      }
    }
  }
  if (sizes.size) {
    if (restoring) for (const id of sizes.keys()) preserveRestoredWindow(nodeById.get(id)!);
    finishFootprints(affected);
  } else if (affected.size) {
    settleSceneWires(affected);
    wireLayer?.batchDraw();
  }
  if (moved || (saved && sizes.size)) {
    if (!saved) invalidateCardMovement();
    if (!rememberedState) syncEdgeCardGeometry();
    if (!saved) rememberedState?.operatorSettled();
    if (!sizes.size) { localFraming.bounds(); cardLayer?.batchDraw(); }
  }
  if (moved && !saved) sessionLayoutWriter?.schedule();
  for (const id of footprintBlockers.keys()) pendingFootprints.add(id);
  scheduleFootprints();
  bindingChooser?.refresh();
  return true;
}

function applyEnrichment(changes: RemoteEnrichmentBatch<LocalGraph>, projection: LocalEnrichmentProjection): void {
  if (pageDisposed || !stage || !localFraming) return;

  const dirtyWires = new Set<string>();
  const newWires = new Set<string>();
  const changedGeometryWires = new Set<string>();
  const changedCards = new Set<string>();
  const scene = localSceneChanges(newWires, changedGeometryWires, changedCards);
  // Keep accepted order for first insertion, but compute each dirty route and reduce extents once.
  const before = localFraming.revision;
  if (changes.localSnapshot) {
    for (const id of projection.applyLocalInventory(changes.localSnapshot, scene)) dirtyWires.add(id);
  }
  projection.applyDiscoveries(changes.discoveries, scene);
  for (const result of changes.results) {
    for (const id of projection.apply(result, scene)) dirtyWires.add(id);
  }
  for (const id of newWires) dirtyWires.add(id);
  for (const id of dirtyWires) {
    const edge = edgeById.get(id)!;
    updateWireGeometry(edge);
    if (newWires.has(id)) wireLayer?.add(makeWire(edge));
  }
  if (newWires.size) tracePaint?.moveToTop();
  const eligibleForSettlement = new Set([...newWires, ...dirtyWires, ...changedGeometryWires]);
  for (const id of changedGeometryWires) {
    const edge = edgeById.get(id);
    if (edge && !dirtyWires.has(id)) updateWireGeometry(edge);
  }
  if (localFraming.revision !== before) localFraming.bounds();
  reconcileInspection(changedCards, eligibleForSettlement);
  if (eligibleForSettlement.size) wireLayer?.batchDraw();
  flushTraceGeometry();
  if (changes.localSnapshot || changes.discoveries.length || changes.results.length || changes.finish) cardLayer?.batchDraw();
  if (nodes.length && failure && !failure.classList.contains('is-visually-hidden')) failure.hidden = true;
}

function setKeyboardCard(focused?: string): void {
  if (focused) moveSelection.setFocus(focused);
  keyboardCardIndex = focused ? nodes.findIndex(({ id }) => id === focused) : -1;
  if (keyboardCardId !== focused) {
    keyboardCardId = focused;
    keyboardPortSide = undefined;
    activePortId = undefined;
    syncPortsControl();
    if (wireVisibility === 'selected') syncWirePresentation();
    cardLayer?.batchDrawScene();
  }
}

function setInspectionPrimary(id?: string): void {
  if (inspection.primary !== id) {
    inspection.primary = id;
    syncPortsControl();
    syncWirePresentation();
  }
}

function setSelection(next: Selection): void {
  setKeyboardCard(next.nodeId);
  setInspectionPrimary(next.nodeId);
  setTrace(next.trace);
  refreshActiveCardDescription();
}

function describeTrace(): string {
  const { target, edgeIds, kinds } = paintedTrace;
  if (overlapTrace) return `Overlapping wire targets: ${edgeIds.size} ${edgeIds.size === 1 ? 'binding' : 'bindings'} highlighted.`;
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

function tracePort(port: SocketId, label: string): void {
  bindingChooser?.dismissTemporary();
  if (inspection.primary !== port.nodeId) inspection.previousPrimary = inspection.primary;
  setKeyboardCard(port.nodeId);
  setInspectionPrimary(port.nodeId);
  setTrace({ port, label });
  if (inspection.view && bindingChooser) {
    openBindingInspector({ nodeId: port.nodeId });
    bindingChooser.clearBindingHighlight();
  }
}

function setTrace(target?: TraceTarget): void {
  const edge = target && 'edgeId' in target ? edgeById.get(target.edgeId) : undefined;
  inspection.revision++;
  inspection.target = target;
  inspection.exactIdentity = edge && bindingIdentity(edge);
  if (!target || 'edgeId' in target) inspection.previousPrimary = undefined;
  projectInspectionTrace();
}

function projectInspectionTrace(): void {
  trace = traceConnections(inspection.target, edgeById, portIncidentEdges);
  inspection.socketBindings = inspection.target && 'port' in inspection.target
    ? new Map([...trace.edgeIds].map(id => [id, bindingIdentity(edgeById.get(id)!)])) : undefined;
  if (!overlapTrace) applyTracePaint();
  syncWirePresentation();
}

function syncConnectionFocus(): void {
  const visible = wireVisibility !== 'hidden';
  const focus = visible && !paintedTrace.target && !paintedTrace.edgeIds.size
    ? (inspection.primary ? incidentEdges.get(inspection.primary) : activeVisibleWireIds) : undefined;
  const next = new Set<string>();
  connectionFocusCards = visible ? new Set(paintedTrace.ports.keys()) : new Set();
  // Neighbourhoods stay underneath cards. Reserve the foreground for an
  // explicit binding or socket trace, especially on a high-degree card.
  for (const id of focus ?? []) {
    const edge = edgeById.get(id);
    if (!edge || !wireHitEnabled(id)) continue;
    next.add(id);
    connectionFocusCards.add(edge.from.nodeId);
    connectionFocusCards.add(edge.to.nodeId);
  }
  if (next.size !== directNeighbours.size || [...next].some(id => !directNeighbours.has(id))) wireLayer?.batchDrawScene();
  directNeighbours = next;
  syncWireOpacity();
  cardLayer?.batchDrawScene();
}

function applyTracePaint(): void {
  const next = overlapTrace ?? trace;
  const changed = traceChanges(paintedTrace, next);
  const hadTrace = !!traceDescription;
  paintedTrace = next;
  syncConnectionFocus();
  const railIds = new Set<string>();
  let cardsChanged = false;
  for (const { nodeId, portId } of changed.sockets) {
    const row = socketRow(nodeId, portId);
    if (row) {
      if (setSocketSelection(row.socket, next.ports.get(nodeId)?.has(portId) ?? false)) cardsChanged = true;
    } else if (overflowRails.has(nodeId)) railIds.add(nodeId);
  }
  for (const id of railIds) if (paintRailSelection(nodeById.get(id)!)) cardsChanged = true;
    if (changed.wiresChanged) traceLayer?.batchDrawScene();
  if (cardsChanged) cardLayer?.batchDrawScene();
  traceDescription = describeTrace();
  if (traceDescription) setCardAccessibleMessage(traceDescription);
  else if (hadTrace) setCardAccessibleMessage('Connection selection cleared.');
}

type DrawableViewport = { width: number; height: number };
const positiveViewport = ({ width, height }: DrawableViewport) => Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0;
const clampCameraScale = (scale: number) => Math.max(localMode ? SESSION_LAYOUT_MIN_SCALE : 0.04, Math.min(1.6, scale));

function centerCamera(preferred?: NonNullable<ReturnType<typeof graphBounds>>): boolean {
  const rendered = localFraming?.bounds();
  const authored = authoredWorldBounds;
  const bounds = preferred ?? (!localMode && authored && rendered ? {
    left: Math.min(authored.left, rendered.left), top: Math.min(authored.top, rendered.top),
    right: Math.max(authored.right, rendered.right), bottom: Math.max(authored.bottom, rendered.bottom)
  } : rendered ?? authored);
  if (!stage || !bounds || (localMode && !viewportDrawable)) return false;
  const graphLeft = bounds.left;
  const graphTop = bounds.top;
  const graphWidth = bounds.right - bounds.left;
  const graphHeight = bounds.bottom - bounds.top;
  // Fit new views below the floating controls, but keep the whole stage
  // available for user pan/zoom and never transform a saved camera on load.
  const tools = root.querySelector<HTMLElement>('.view-controls');
  const discovery = root.querySelector<HTMLElement>('[data-discovery-toggle]');
  const controlsBottom = Math.max(
    tools?.offsetHeight ? tools.offsetTop + tools.offsetHeight : 0,
    discovery?.offsetHeight ? discovery.offsetTop + discovery.offsetHeight : 0);
  // Respect the measured controls unless they consume the entire viewport.
  const inset = Math.min(controlsBottom, Math.max(0, viewportHeight - 1));
  const fittedScale = fittedCameraScale(Math.max(41, viewportWidth), Math.max(37, viewportHeight - inset), graphWidth, graphHeight);
  const scale = localMode ? clampCameraScale(fittedScale) : fittedScale;
  stage.scale({ x: scale, y: scale });
  stage.position({ x: Math.round((viewportWidth - graphWidth * scale) / 2 - graphLeft * scale), y: Math.round((viewportHeight + inset - graphHeight * scale) / 2 - graphTop * scale) });
  stage.batchDraw();
  syncEdgeCamera();
  scheduleFootprints();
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
  scheduleViewPaint();
  return changed;
}

// No 1×1 stage transform should reach storage. Early controls apply after
// the first valid viewport and after its one-time initial camera is resolved.
const queuedCameraActions: Array<'reset' | number> = [];

function applyCameraAction(action: 'reset' | number, anchor?: Point): boolean {
  if (!canUseCanvasInput() || areas?.busy || canvasInput?.blocksCamera() || activeDrags.size) return false;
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

let previousWindowSize = { width: window.innerWidth, height: window.innerHeight };

function updateViewport(rect: DrawableViewport): void {
  if (previewFrozen || pageDisposed) return;
  const explicitWindowResize = window.innerWidth !== previousWindowSize.width || window.innerHeight !== previousWindowSize.height;
  previousWindowSize = { width: window.innerWidth, height: window.innerHeight };
  const preserveVisiblePrimary = explicitWindowResize && viewportDrawable && !canvasGestureBusy()
    && activeDrags.size === 0 && !panOrigin && !stage?.isDragging() && primaryVisible();
  // Resize validates a world-space cut, so a status-line reflow (including
  // the initial IDB status disappearing) does not invalidate its ownership.
  if (layoutLease && (!layoutLease.worldOnly || !positiveViewport(rect))) {
    if (rect.width === viewportWidth && rect.height === viewportHeight && viewportDrawable) delete layoutLease.viewport;
    else { layoutLease.viewport = rect; layoutLease.cancelWork?.(); }
    return;
  }
  if (!stage) return;
  if (!positiveViewport(rect) || (!localMode && !activeCardMovement && (rect.width !== viewportWidth || rect.height !== viewportHeight))) cancelCanvasInput();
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
  if (preserveVisiblePrimary) adjustPrimaryForInspector(undefined, true);
  let changed = false;
  for (const action of queuedCameraActions.splice(0)) changed = applyCameraAction(action) || changed;
  if (changed) saveCamera();
  if (changed || writeWhenDrawable) {
    writeWhenDrawable = false;
    markPlacementDirty();
  }
  stage.batchDraw();
  syncEdgeCamera();
  resumeFootprintWork();
}

function syncViewport(rect: DrawableViewport): void {
  updateViewport(rect);
}

function cancelRendererFrames(): void {
  if (detailFrame !== undefined) cancelAnimationFrame(detailFrame);
  detailFrame = undefined;
  if (wheelZoomFrame !== undefined) cancelAnimationFrame(wheelZoomFrame);
  wheelZoomFrame = undefined;
  pendingWheelZoom = undefined;
  if (footprintFrame !== undefined) cancelAnimationFrame(footprintFrame);
  footprintFrame = undefined;
  pausePreviewDraw?.();
}

function quiesceInput(): void {
  cancelCanvasInput();
  finishPortWheel();
  bindingChooser?.dismissTemporary();
  if (stage?.isDragging()) stage.stopDrag();
  sessionLayoutWriter?.flush();
}

function syncFrozen(): void {
  const frozen = hostSuspended || viewFrozen || legacyVisibilitySuspended;
  if (pageDisposed || previewFrozen === frozen) return;
  previewFrozen = frozen;
  if (frozen) { bindingChooser?.setSuspended(true); mapKeyController?.setSuspended(true); }
  bindingChooser?.refreshNavigation();
  stageHost.inert = frozen;
  if (frozen && alignmentOverlay?.active) {
    setAlignmentInk();
    traceLayer?.drawScene();
  }
  for (const layer of [areas?.layer, wireLayer, cardLayer, traceLayer]) layer?.setFrozen(frozen);
  if (frozen) {
    dismissViewPopover?.();
    if (layoutLease) { layoutLease.invalid = true; layoutLease.cancelWork?.(); }
    resizeObserver?.disconnect();
    quiesceInput();
    stage?.draggable(false);
    cancelRendererFrames();
    edgeNavigation?.setCameraMoving(false);
    freezeView?.(true);
  } else {
    if (diagnosticChanges.size || diagnosticRailChanges.size) queueDiagnosticPaint();
    stage?.draggable(moveSelection.tool === 'pan');
    if (stage) {
      colors = readColors();
      updateCanvasColors();
      updateViewport(stageHost.getBoundingClientRect());
      resizeObserver?.observe(stageHost);
    }
    freezeView?.(false);
    for (const publish of frozenPublications.splice(0)) {
      if (pageDisposed) break;
      publish();
    }
    layoutLease?.resume?.();
    resumePreviewDraw?.();
    resumePreviewControls?.();
    bindingChooser?.setSuspended(false);
    mapKeyController?.setSuspended(false);
    areas?.refresh();
    resumeFootprintWork();
    scheduleViewPaint();
  }
  refreshMoveUndo?.();
  publishRouteStatus();
}

function suspend(): void { hostSuspended = true; syncFrozen(); }
function resume(): void { hostSuspended = false; syncFrozen(); }
function setViewFrozen(frozen: boolean): void { viewFrozen = frozen; syncFrozen(); }

function dispose(): void {
  nodeDestinations = undefined;
  if (pageDisposed) return;
  if (!previewFrozen) suspend();
  pageDisposed = true;
  unsubscribeDiagnostics?.();
  diagnostics?.inspect();
  unsubscribeDiagnostics = undefined;
  diagnostics = undefined;
  diagnosticChanges.clear();
  diagnosticRailChanges.clear();
  paintedDiagnostics.clear();
  diagnosticCards.clear();
  diagnosticWires.clear();
  mapKeyController?.dispose();
  mapKeyController = undefined;
  hostImageCache.clear();
  if (standalone === api) standalone = undefined;
  rendererEvents.abort();
  frozenPublications.length = 0;
  discardLayoutLease();
  cancelPreviewDraw?.();
  cancelPreviewControls?.();
  destroyStage?.();
  disposeView?.();
  destroyStage = disposeView = freezeView = undefined;
  cancelPreviewControls = resumePreviewControls = undefined;
  sessionLayoutWriter?.dispose();
  movementObservers.clear();
  startupShell = undefined;
  nodeById.clear();
  edgeById.clear();
  historyIds.clear();
  historicalWires = 0;
  cardGroups.clear();
  cardShapes.clear();
  wireShapes.clear();
  wireGeometry.clear();
  incidentEdges.clear();
  nodes = [];
  edges = [];
  stageHost.remove();
}

function onVisibilityChange(): void {
  const hidden = document.visibilityState === 'hidden';
  if (rememberedState) {
    legacyVisibilitySuspended = hidden;
    syncFrozen();
  } else if (hidden && !previewFrozen) quiesceInput();
}

function onPageShow(event: PageTransitionEvent): void {
  if (!event.persisted) return;
  if (document.visibilityState === 'visible') legacyVisibilitySuspended = false;
  resume();
}

function onPageHide(event: PageTransitionEvent): void {
  // Retain the same stage/transform on BFCache, after cancelling input and
  // flushing settled session edits. Only the standalone adapter uses this.
  if (event.persisted) suspend();
  else dispose();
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
    // Setting width and height on a populated stage synchronously redraws all
    // layers twice before the restored camera is applied. Size empty buffers.
    const initialSize = rememberedState && stageHost.getBoundingClientRect();
    const camera = initialSessionCamera;
    const restored = camera && initialSize && positiveViewport(initialSize) && sessionCameraPosition(camera, initialSize);
    stage = new Konva.Stage({ container: stageHost, width: initialSize?.width || 1, height: initialSize?.height || 1, draggable: !previewFrozen,
      ...(camera && restored ? { ...restored, scaleX: camera.scale, scaleY: camera.scale } : {}) });
    // Invalidate synchronously, including native stage drags and direct Konva
    // navigation. Both scene and hit traversals read the same padded window.
    paintWindow = undefined;
    stage.on('xChange yChange scaleXChange scaleYChange widthChange heightChange rotationChange skewXChange skewYChange offsetXChange offsetYChange', () => {
      paintWindow = undefined;
      invalidateAlignmentView?.();
    });
    stage.on('scaleXChange', scheduleViewPaint);
    edgeNavigation = new EdgeNavigation({
      container: host,
      enabled: hosted || query.get('testEdgeNavigation') !== 'off',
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
    const signal = rendererEvents.signal;
    stageHost.addEventListener('pointermove', refreshCanvasCursorAtPointer, { signal });
    stageHost.addEventListener('pointerleave', () => {
      if (stage) stage.container().style.cursor = '';
      if (hoveredCardId) { hoveredCardId = undefined; refreshActiveCardDescription(); }
      setHoveredHost(undefined);
    }, { signal });
    wireLayer = new TopologyLayer('wires', true);
    traceLayer = new TopologyLayer('trace-ink', true);
    traceLayer.listening(false);
    cardLayer = new TopologyLayer('cards', localMode);
    if (previewFrozen) for (const layer of [wireLayer, traceLayer, cardLayer]) layer.setFrozen(true);
    // Only the non-listening inspection overlay sits above cards. A line
    // underneath a card must never steal its click, socket or resize grip.
    if (rememberedState) {
      const state = rememberedState;
      areas = createAreaController(root, stage, {
        records: () => state.areas,
        available: () => !state.loading && !state.conflicted && (state.canImport || state.temporaryLayout) && canUseCanvasInput('layout'),
        change: (before, after) => { changeArea(before, after); },
        display: () => { bindingChooser?.dismiss(false); },
        cameraChanged: () => { syncEdgeCamera(); scheduleViewPaint(); saveCamera(); },
        settled: resumeFootprintWork,
        notify: message => announceLayoutUndo?.(message)
      });
      areas.layer.setFrozen(previewFrozen);
      stage.add(areas.layer);
      refreshAreas();
    }
    stage.add(wireLayer, cardLayer, traceLayer);
    wireLayer.on('draw.direct', () => {
      routeDrawnAt = performance.now();
      publishRouteStatus();
    });
    for (const edge of edges) {
      updateWireGeometry(edge);
      const shape = makeWire(edge);
      wireLayer.add(shape);
    }
    // Render only selected scenes on top; the original wire children alone
    // render into the hit canvas, at their original relative insertion order.
    tracePaint = new Konva.Shape({ name: 'connection-selection-paint', listening: false, sceneFunc(context) {
      for (const id of paintedTrace.edgeIds) {
        const edge = edgeById.get(id);
        if (edge) paintWire(context, edge, true);
      }
    } });
    alignmentOverlay = createAlignmentOverlay(() => stage?.scaleX() ?? 1, () => colors.systemCardEdge);
    traceLayer.add(tracePaint, alignmentOverlay.shape);
    for (const node of nodes) addCardShape(node);
    syncWirePresentation();
    publishRouteStatus();
    marqueeShape = createMarquee({ left: 0, top: 0, right: 0, bottom: 0 }, { stroke: colors.membership, fill: colors.marquee });
    marqueeShape.hide();
    cardLayer.add(marqueeShape);
    canvasInput = installCanvasInput(beginSelectionMove);
    const undoButton = root.querySelector<HTMLButtonElement>('[data-canvas-undo]');
    const moveStatus = root.querySelector<HTMLElement>('[data-move-status]');
    let undoPresentation: ReturnType<typeof bindMoveUndo> | undefined;
    const undo = () => {
      const record = layoutUndo;
      if (!record || !canUseCanvasInput() || !viewportDrawable || canvasInput?.hasPress() || canvasGestureBusy() || rememberedState?.conflicted) return false;
      const done = () => undoPresentation?.undone(record.kind);
      if (record.kind === 'area') return changeArea(record.after, record.before, record, done);
      if (record.kind === 'arrange') return undoArrangement(record, done);
      if (record.kind === 'resize') return undoResize(record, done);
      if (!matchesMovementAfter(record)) { announceLayoutUndo?.('Cannot undo move: the affected cards changed.'); return false; }
      return replayCardMovement(record.record, done);
    };
    if (undoButton && moveStatus) {
      const presentation = undoPresentation = bindMoveUndo(undoButton, moveStatus, undo);
      announceLayoutUndo = presentation.announce;
      refreshMoveUndo = () => presentation.render(layoutUndo?.kind === 'area' ? 1 : layoutUndo?.members.length ?? 0,
        previewFrozen || !!layoutLease || rememberedState?.conflicted === true, layoutUndo?.kind);
      refreshMoveUndo();
      const stop = observeCardMovement(record => {
        refreshMoveUndo?.();
        presentation.moved(record.after.length);
      });
      unbindMoveUndo = () => { stop(); refreshMoveUndo = undefined; announceLayoutUndo = undefined; presentation.dispose(); };
    }
    const toolbar = findSelectionToolbarElements(root);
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
      updateSavedSelection?.();
      syncSelectionInk();
      syncWirePresentation(true);
    });
    installBindingChooser(host);
    stage.on('wheel', (event) => {
      event.evt.preventDefault();
      const pointer = stage?.getPointerPosition();
      if (!pointer || !stage || !event.evt.deltaY) return;
      if (!canUseCanvasInput() || areas?.busy || canvasInput?.blocksCamera() || activeDrags.size) return;
      if (!event.evt.ctrlKey && (stage.isDragging() || activeDrags.size)) return;
      if (scrollPortsAtPointer(event.target, event.evt, pointer)) return;
      finishPortWheel();
      queueWheelZoom(event.evt.deltaY < 0, pointer);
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
      resumeFootprintWork();
      if (event.target !== stage) return;
      edgeNavigation?.setCameraMoving(false);
      syncEdgeCamera();
      cardLayer?.batchDraw();
      wireLayer?.batchDraw();
      publishRouteStatus();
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
    const preventNativeWheel = (event: WheelEvent) => { if (!previewFrozen) event.preventDefault(); };
    stageHost.addEventListener('wheel', preventNativeWheel, { passive: false, signal });
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect) syncViewport(rect);
    });
    resizeObserver = observer;
    if (!previewFrozen) observer.observe(stageHost);
    const onEscape = (event: KeyboardEvent) => {
      if (previewFrozen || pageDisposed || event.key !== 'Escape' || event.defaultPrevented || event.repeat || event.isComposing || root.querySelector('dialog[open]')) return;
      // Discovery owns Escape from its controls (including dismissal of its hints).
      if (event.target instanceof Element && event.target.closest('[data-discovery-panel]:not([hidden]), [data-discovery-toggle][aria-expanded="true"]')) return;
      if (cancelCanvasInput() || bindingChooser?.dismiss()) { event.preventDefault(); return; }
      if (document.activeElement === stageHost && canUseCanvasInput()) {
        event.preventDefault();
        moveSelection.clear();
        setSelection({});
      }
    };
    // A standalone preview has a whole-page root; hosted shortcuts never
    // capture keys in a sibling page or control outside their owner.
    root.addEventListener('keydown', onEscape, { signal });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || document.activeElement !== stageHost || !canUseCanvasInput()) return;
      if (isMoveUndoShortcut(event)) {
        if (undo()) event.preventDefault();
        return;
      }
      if (canvasGestureBusy() || event.ctrlKey || event.altKey || event.metaKey) return;
      const select = moveSelection.tool === 'select';
      if (select && event.key === 'Delete' && !event.shiftKey && !event.repeat && requestSelectedRemoval &&
        moveSelection.snapshot.selected.size && !root.querySelector('dialog[open], [data-more-popover]:not([hidden]), .canvas-binding-node-menu:not([hidden])')) {
        event.preventDefault();
        requestSelectedRemoval();
        return;
      }
      if (!keyboardCardId && inspection.primary) setKeyboardCard(inspection.primary);
      if (select && event.key === ' ' && event.shiftKey) {
        const focused = moveSelection.snapshot.focused ?? nodes[0]?.id;
        if (!focused) return;
        event.preventDefault();
        if (!event.repeat) {
          moveSelection.setFocus(focused);
          handleSelectionKey(moveSelection, event.key, [], true);
          setKeyboardCard(focused);
          refreshActiveCardDescription();
        }
        return;
      }
      if (select && event.key === ' ' && !event.shiftKey) {
        event.preventDefault();
        if (!event.repeat && !spacePress) {
          const node = keyboardCardId ? nodeById.get(keyboardCardId) : undefined;
          const port = node && activePortId ? logicalVisiblePort(node, activePortId) : undefined;
          spacePress = { used: false, trace: port && node ? { port: { nodeId: node.id, portId: port.id }, label: port.label } : undefined };
        }
        return;
      }
      if (event.key.toLowerCase() === 'p' && !event.repeat) {
        const nodeId = keyboardCardId ?? inspection.primary ?? moveSelection.snapshot.focused ?? nodes[0]?.id;
        if (nodeId) { event.preventDefault(); openBindingInspector({ nodeId }, true); }
        return;
      }
      if (!localMode && !select) return;
      if (keyboardCardId) {
        const node = nodeById.get(keyboardCardId);
        const footprint = node?.footprint;
        if (event.key === ' ' && activePortId) {
          const port = node && logicalVisiblePort(node, activePortId);
          if (port) {
            event.preventDefault();
            if (!event.repeat) {
              socketGesture.cancel();
              tracePort({ nodeId: keyboardCardId, portId: activePortId }, port.label);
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
      if (event.key === 'Enter' && keyboardCardId) {
        const node = nodeById.get(keyboardCardId);
        if (node && titleDestination(node)) {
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
          // Browse keyboard focus without committing a new inspection subject or trace.
          setKeyboardCard(focusId);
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
      if (card) {
        setKeyboardCard(node.id);
        refreshActiveCardDescription();
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key !== ' ' || !spacePress) return;
      const { trace: target, used } = spacePress;
      spacePress = undefined;
      if (document.activeElement !== stageHost || !canUseCanvasInput() || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      const node = target && nodeById.get(target.port.nodeId);
      if (!used && node && target && keyboardCardId === target.port.nodeId && activePortId === target.port.portId &&
          logicalVisiblePort(node, target.port.portId)?.label === target.label) {
        tracePort(target.port, target.label);
      }
    };
    stageHost.addEventListener('keydown', onKeyDown, { signal });
    stageHost.addEventListener('keyup', onKeyUp, { signal });
    if (localMode) stageHost.addEventListener('focus', () => {
      if (!canUseCanvasInput() || restoreCardFocus || focusingPointer || socketGesture.isArmed) return;
      if (keyboardCardIndex < 0 && inspection.primary) keyboardCardIndex = nodes.findIndex(({ id }) => id === inspection.primary);
      if (keyboardCardIndex < 0) keyboardCardIndex = 0;
      const node = nodes[keyboardCardIndex];
      const card = node ? cardGroups.get(node.id) : undefined;
      if (node && card) { setKeyboardCard(node.id); refreshActiveCardDescription(); }
    }, { signal });
    stageHost.addEventListener('blur', (event) => {
      if (previewFrozen || pageDisposed) return;
      if (event.relatedTarget === undoButton) return;
      if (event.relatedTarget instanceof Element && event.relatedTarget.closest('.view-controls, .canvas-map-key-trigger, .canvas-map-key-panel')) return;
      if (!localMode && !keyboardCardId) return;
      keyboardCardId = undefined;
      if (wireVisibility === 'selected') syncWirePresentation();
      syncPortsControl();
      cardLayer?.batchDrawScene();
      refreshActiveCardDescription();
    }, { signal });
    if (summary) summary.textContent = localMode ? `${nodes.length} nodes · ${edges.length} configured` : `${nodes.length} nodes · ${edges.length} edges`;
    const zoomOut = root.querySelector<HTMLButtonElement>('[data-view="zoom-out"]');
    const zoomIn = root.querySelector<HTMLButtonElement>('[data-view="zoom-in"]');
    const reset = root.querySelector<HTMLButtonElement>('[data-view="reset"]');
    const onZoomOut = () => { if (applyCameraAction(1 / 1.15)) saveCamera(); };
    const onZoomIn = () => { if (applyCameraAction(1.15)) saveCamera(); };
    const onReset = () => { if (applyCameraAction('reset')) saveCamera(); };
    zoomOut?.addEventListener('click', onZoomOut, { signal });
    zoomIn?.addEventListener('click', onZoomIn, { signal });
    reset?.addEventListener('click', onReset, { signal });
    destroyStage = () => {
      pendingSessionMoveIds.clear();
      observer.disconnect();
      resizeObserver = undefined;
      edgeNavigation?.dispose();
      edgeNavigation = undefined;
      canvasInput?.dispose();
      canvasInput = undefined;
      activeCardMovement?.cancel();
      alignmentOverlay = undefined;
      unbindToolbar?.();
      unobserveSelection?.();
      unbindMoveUndo?.();
      selectionOutlines.clear();
      marqueeShape = undefined;
      bindingChooser?.destroy();
      pageControls?.remove();
      pageButtons.length = 0;
      portIncidentEdges.clear();
      portLabels.clear();
      for (const id of footprintRowPools.keys()) destroyFootprintRowPool(id);
      resizeGrips.clear();
      sceneFootprintPreferences.clear();
      overflowRails.clear();
      socketRows.clear();
      activeDrags.clear();
      invalidateCardMovement();
      pinnedCardIds.clear();
      pendingLayoutCards = undefined;
      initialSessionCamera = undefined;
      lastValidSessionCamera = undefined;
      restoreLateCard = undefined;
      pendingSavedAnchors = undefined;
      pendingAnchorOverlaps = undefined;
      if (footprintFrame !== undefined) cancelAnimationFrame(footprintFrame);
      footprintFrame = undefined;
      pendingFootprints.clear();
      refitPortWindows.clear();
      restoredWindows.clear();
      footprintBlockers.clear();
      blockedByCard.clear();
      resumeRememberedDrain = undefined;
      panOrigin = undefined;
      queuedCameraActions.length = 0;
      areas?.dispose(); areas = undefined;
      stage?.destroy();
      wireLayer = undefined;
      cardLayer = undefined;
      traceLayer = undefined;
      tracePaint = undefined;
      stage = undefined;
    };
    if (failure && !localMode) failure.hidden = true;
    return true;
  } catch {
    resizeObserver?.disconnect();
    canvasInput?.dispose();
    canvasInput = undefined;
    activeCardMovement?.cancel();
    alignmentOverlay = undefined;
    unbindToolbar?.();
    unobserveSelection?.();
    unbindMoveUndo?.();
    edgeNavigation?.dispose();
    edgeNavigation = undefined;
    bindingChooser?.destroy();
    pageControls?.remove();
    pageButtons.length = 0;
    stage?.container().removeAttribute('title');
    areas?.dispose(); areas = undefined;
    stage?.destroy();
    stage = undefined;
    dispose();
    if (failure) {
      if (localMode) failure.textContent = 'Local topology canvas could not be rendered.';
      failure.hidden = false;
    }
    return false;
  }
}

function setAccessibleMessage(message: string): void {
  if (!failure) return;
  failure.classList.remove('is-visually-hidden');
  failure.textContent = message;
  failure.hidden = false;
}

function installGraph(nextNodes: FixtureNode[], nextEdges: FixtureEdge[], generationActive: () => boolean): boolean {
  if (pageDisposed || stage || !generationActive()) return false;
  attachStageHost();
  sceneGenerationActive = generationActive;
  nodes = nextNodes;
  edges = nextEdges;
  for (const node of nodes) nodeById.set(node.id, node);
  for (const edge of edges) rememberWire(edge);
  const mounted = initialize();
  if (!mounted) return false;
  (hosted ? root : document).dispatchEvent(new Event('topology-graph-mounted'));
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
let pausePreviewDraw: (() => void) | undefined;
let resumePreviewDraw: (() => void) | undefined;
let cancelPreviewControls: (() => void) | undefined;
let resumePreviewControls: (() => void) | undefined;

interface RefreshPatchOptions {
  /** The accepted model if startup ended without handing a graph to the renderer. */
  graph?: LocalGraph;
  /** Session/epoch guard, checked again before deferred publication. */
  isCurrent?: () => boolean;
  applied?: () => void;
}

function createRefreshPublication(active: () => boolean, applyingMapEdit: () => boolean = () => false) {
  type Entry = { publish: () => boolean; options?: RefreshPatchOptions };
  const pending: Entry[] = [];
  const ready = () => active() && !previewFrozen && !layoutLease && !canvasGestureBusy() && !applyingMapEdit() && !root.querySelector('dialog[open]');
  let draining = false;
  function drain() {
    if (draining) return;
    draining = true;
    try {
      while (pending.length && ready()) {
        const { publish, options } = pending.shift()!;
        if (options?.isCurrent?.() === false) continue;
        if (publish() && active()) options?.applied?.();
      }
    } finally { draining = false; }
  }
  root.addEventListener('close', event => {
    if (!(event.target instanceof HTMLDialogElement) || !active() || previewFrozen || root.querySelector('dialog[open]')) return;
    refreshAreas();
    // This also drains refresh publication via resumeRememberedDrain.
    resumeFootprintWork();
  }, { capture: true, signal: rendererEvents.signal });
  return { ready, drain, clear: () => { pending.length = 0; }, submit(publish: Entry['publish'], options?: RefreshPatchOptions) {
    if (!active() || options?.isCurrent?.() === false) return;
    pending.push({ publish, ...(options ? { options } : {}) });
    drain();
  } };
}

function refreshCardPatch(node: FixtureNode, patch: LocalCardPatch): LocalCardPatch | undefined {
  const { ports, ...status } = patch;
  const rowsChanged = ports && (ports.length !== node.ports.length || ports.some((port, index) => {
    const before = node.ports[index]!;
    return before.id !== port.id || before.label !== port.label || before.side !== port.side || before.direction !== port.direction || before.localKind !== port.localKind;
  }));
  if (rowsChanged) return patch;
  return status.iconHost !== node.iconHost || Object.keys(status).some(key =>
    status[key as keyof typeof status] !== node[key as keyof typeof status]) ? status : undefined;
}

function patchStableWire(before: FixtureEdge, edge: FixtureEdge): boolean {
  const historyChanged = !!before.historical !== !!edge.historical;
  if (historyChanged) historicalWires += edge.historical ? 1 : -1;
  const oldKey = edgeDiagnosticKeys.get(before), row = edge.rememberedAssignment;
  const identityChanged = !!diagnostics && !historyChanged && !edge.historical && (row
    ? oldKey?.ownerKey !== row.ownerKey || oldKey.assignment !== assignmentDiagnosticKey(row) : !!oldKey);
  if (historyChanged || identityChanged) unindexDiagnosticWire(before);
  if (row) before.rememberedAssignment = row;
  else delete before.rememberedAssignment;
  before.historical = edge.historical === true;
  if (historyChanged || identityChanged) indexDiagnosticWire(before);
  if (!historyChanged && !identityChanged) return false;
  wireLayer?.withoutAutoDraw(() => wireShapes.get(edge.id)?.setAttr('historical', before.historical));
  if (!wireOutsideViewport(edge.id)) wireLayer?.batchDrawScene();
  if (paintedTrace.edgeIds.has(edge.id)) traceGeometryDirty = true;
  return true;
}

/** Synchronous owner cut: remove old shapes, reconcile exact rows, then install replacements. */
function applyLiveRefresh(batch: RemoteEnrichmentBatch<LocalGraph>, project: LocalEnrichmentProjection) {
  const dirty = new Set<string>(), cards = new Set<string>(), wires = new Set<string>(), added = new Set<string>();
  let removed = false;
  const scene = {
    nodes: nodeById,
    occupiedNodes: () => occupiedCards(),
    patchCard(card: LocalCardPatch) {
      const current = nodeById.get(card.id)!;
      const patch = refreshCardPatch(current, card);
      if (!patch) return [];
      if ('lastSeenAt' in patch) setCardLastSeen(current, patch.lastSeenAt);
      cards.add(card.id);
      const incident = [...patchCard(patch, true)];
      for (const id of incident) dirty.add(id);
      return incident;
    },
    addCard(card: FixtureNode) {
      cards.add(card.id);
      restoreLateCard?.(card, true);
      nodes.push(card); nodeById.set(card.id, card);
      addCardShape(card, true);
    },
    removeWire(id: string) {
      const before = edgeById.get(id);
      if (!before) return;
      cards.add(before.from.nodeId); cards.add(before.to.nodeId);
      removeSceneWire(before);
      added.delete(id);
      wires.add(id);
      removed = true;
    },
    addWire(edge: FixtureEdge) {
      rememberWire(edge);
      added.add(edge.id); dirty.add(edge.id); wires.add(edge.id);
    },
    patchWire(edge: FixtureEdge) {
      const before = edgeById.get(edge.id);
      if (before && bindingIdentity(before) === bindingIdentity(edge)) {
        if (patchStableWire(before, edge)) wires.add(edge.id);
        return;
      }
      scene.removeWire(edge.id);
      scene.addWire(edge);
    }
  };
  if (batch.localSnapshot) project.applyRefreshLocalInventory(batch.localSnapshot, scene);
  project.applyDiscoveries(batch.discoveries, scene, true);
  if (batch.retiredKeys?.size) project.retireRemoteOwners(batch.retiredKeys, scene);
  for (const result of batch.results) if (!batch.retiredKeys?.has(result.owner.key)) project.applyRefresh(result, scene);
  if (!cards.size && !wires.size && !dirty.size) return false;
  settleSceneWires(dirty);
  for (const id of added) {
    const shape = makeWire(edgeById.get(id)!);
    if (wireOutsideViewport(id)) wireLayer?.withoutAutoDraw(() => wireLayer?.add(shape));
    else wireLayer?.add(shape);
  }
  if (removed || dirty.size) wireLayer?.batchDraw();
  if (removed) publishRouteStatus();
  if (cards.size) cardLayer?.batchDraw();
  if (cards.size || wires.size || dirty.size) reconcileInspection(cards, new Set([...wires, ...dirty]));
  flushTraceGeometry();
  if (nodes.length && failure) failure.hidden = true;
  return true;
}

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

  function pause() {
    if (frame !== undefined) window.cancelAnimationFrame(frame);
    frame = undefined;
  }

  function detach() {
    cards?.off('.firstTopologyDraw');
    wires?.off('.firstTopologyDraw');
    pause();
    pausePreviewDraw = undefined;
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
  pausePreviewDraw = pause;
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
    pair.curves.push(directCurves(edge, byId, directStyle));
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

function arrangeSceneSignature(cards: readonly FixtureNode[], pinned: ReadonlySet<string>): string {
  const cardState = cards.map(card => ({ id: card.id, x: card.x, y: card.y, width: card.width, height: cardHeight(card),
    ...(readablePortsEnabled ? { preference: footprintPreferenceFor(card), rows: card.footprint?.rows,
      starts: PORT_SIDES.map(side => card.footprint?.start(side)), inspected: inspectedPorts(card) } : {}),
    ports: card.ports.map(port => [port.id, port.side, portPoint(card, port.id).y - card.y]) }))
    .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return JSON.stringify({ cards: cardState, pinned: [...pinned].sort(), viewportWidth, viewportHeight });
}

function arrangeGraphSignature(graph: LocalGraph): string {
  return JSON.stringify({ nodes: [...graph.nodes.keys()].sort(), ports: [...graph.ports.values()]
    .map(({ id, nodeId, kind, name }) => [id, nodeId, kind, name]).sort(([a], [b]) => String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0),
  connections: [...graph.connections.values()].map(({ id, fromPortId, toPortId }) => [id, fromPortId, toPortId])
    .sort(([a], [b]) => String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0) });
}

function captureArrangement(graph: LocalGraph, reservations: readonly LocalCardRectangle[], generation: number): ArrangementSnapshot {
  return {
    cards: nodes.map(card => ({ ...card, ports: [...card.ports], ...(card.footprint ? {
      footprint: card.footprint.reconcile(card.ports, [])
    } : {}) })), pinned: new Set(pinnedCardIds),
    modes: new Map(readablePortsEnabled ? nodes.map(card => [card.id, footprintModeFor(card)]) : []),
    ...(readablePortsEnabled ? { preferences: new Map(nodes.map(card => [card.id, footprintPreferenceFor(card)])) } : {}),
    inspectedPorts: new Map(readablePortsEnabled ? nodes.map(card => [card.id, inspectedPorts(card)]) : []),
    graph,
    reservations, viewportWidth, viewportHeight, generation,
    signature: arrangementSignature(graph, reservations),
  };
}

function arrangementSignature(graph: LocalGraph, reservations: readonly LocalCardRectangle[]): string {
  return JSON.stringify([arrangeSceneSignature(nodes, pinnedCardIds), arrangeGraphSignature(graph),
    reservations.map(({ id, x, y, width, height }) => JSON.stringify([id, x, y, width, height])).sort()]);
}

function durableArrangementPositions(plan: LayoutProposal): Map<string, SessionCardPosition> | undefined {
  const positions = new Map<string, SessionCardPosition>();
  for (const [id, { x, y }] of plan.positions) {
    const key = nodeById.get(id)?.logicalKey;
    if (!key || positions.has(key)) return;
    positions.set(key, { x, y, pinned: pinnedCardIds.has(id) });
  }
  return positions;
}

async function createLocalRenderer(shell: TopologyStartupShell) {
  const generation = shell.generation;
  const active = () => !pageDisposed && generation === shell.generation;
  if (!active()) throw new DOMException('The renderer mount is no longer current.', 'AbortError');
  if (stage || startupShell) throw new Error('This canvas renderer already owns a scene or preview.');
  startupShell = shell;
  attachStageHost();
  const [placement, projection, views] = await Promise.all([
    import('./local-placement'), import('./local-projection'), import('./local-enrichment-projection')
  ]);
  if (!active()) throw new DOMException('The renderer mount is no longer current.', 'AbortError');
  if (readablePortsEnabled) rememberedOccupancy = new RememberedOccupancy(footprintObstructionChanged);
   let reportProgress: (() => void) | undefined;
   let live: LocalEnrichmentProjection | undefined;
   let paintConfirmed = false;
  const backupLifetime = new AbortController();
  disposeView = () => backupLifetime.abort();
  const snapshotLayout = (): RememberedLayout => {
    const unmountedLayout = stage ? undefined : readSessionLayout(getSessionStorage, storagePathname);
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
        if (!active() || deferWhileFrozen(() => progress(graph, batch))) return;
        const { counts, finish, inventory, preview } = batch;
        if (active() && finish === 'complete' && !batch.paused) sessionLayoutWriter?.setDiscovering(false);
        const summaryBatch = { discoveries: [], results: [], paused: batch.paused, counts, inventory,
          ...(preview ? { preview } : {}), ...(finish ? { finish } : {}) };
         let describe: (() => string) | undefined;
         let describedProjection: LocalEnrichmentProjection | undefined;
         reportProgress = () => {
           if (!active() || previewFrozen) return;
            publishSceneCounts(paintConfirmed);
            if (summary) {
              if (!describe || live !== describedProjection) {
                describedProjection = live;
                if (live) describe = live.progressSummary(summaryBatch);
                else {
                  const text = projection.localTopologyProgressSummary(graph, summaryBatch);
                  describe = () => text;
                }
              }
              const text = describe();
             if (summary.textContent !== text) summary.textContent = text;
           }
          // The coordinator owns the durable terminal no-map status. Attaching
          // after empty discovery may refresh the summary, not the waiting copy.
          if (finish && graph.nodes.size === 0) return;
          const qualification = inventory.state === 'pending' ? 'HTTP inventory pending'
            : inventory.state === 'limited' ? 'HTTP inventory limited' : inventory.state === 'failed' ? 'HTTP inventory failed' : '';
          shell.update({
            discovered: graph.nodes.size, shown: nodes.length, inspected: counts.read + counts.partial,
            pending: counts.pending, unsuccessful: counts.unsuccessful, noRoute: counts.noRoute,
            queue: counts, inventory,
            coverage: [inventory.coverage, qualification].filter(Boolean).join(' · '),
            state: !shell.releaseReason ? 'discovering' : nodes.length ? 'running' : 'waiting'
          });
          shell.setControls({ showAll: paintConfirmed && live?.shouldOfferShowAll() === true, arrange: paintConfirmed });
        };
        reportProgress();
  };
    let mountedGraph: LocalGraph | undefined;
    let mountRefreshed: PreviewRefreshMount = install => install(painted);
    const refresh = createRefreshPublication(active);
    resumeRememberedDrain = refresh.drain;
     const painted = () => { if (active()) { paintConfirmed = true; reportProgress?.(); } };
    let revealRequested = false;
    let revealFrame: number | undefined;
    const scheduleReveal = () => {
      if (!live || !active() || previewFrozen || layoutLease || !revealRequested || revealFrame !== undefined) return;
      revealFrame = window.requestAnimationFrame(() => {
        revealFrame = undefined;
        if (!live || !active() || previewFrozen || layoutLease) return;
        const more = drainPendingPlacement(live);
        reportProgress?.();
        if (more) scheduleReveal();
      });
    };
    const revealAll = () => {
      if (replayAfterLayout(revealAll)) return;
      if (!live || !active() || previewFrozen || !paintConfirmed) return;
      revealRequested = true;
      live.revealAll();
      scheduleReveal();
    };
    const stopReveal = shell.on('show-all-discovered', revealAll);
    let readyArrangePlan: { graph: LocalGraph; plan: LayoutProposal } | undefined;
    const reservations = () => [...pendingSavedAnchors?.() ?? []];
    const arrangeCurrent = (ready: NonNullable<typeof readyArrangePlan>) => mountedGraph === ready.graph && active() &&
      paintConfirmed && !previewFrozen && !canvasGestureBusy() && !layoutLease && ready.plan.generation === generation &&
      arrangementSignature(ready.graph, reservations()) === ready.plan.signature;
    shell.setArrangePolicy(currentLayoutPolicy);
    shell.onArrangePolicy(policy => { if (active() && !previewFrozen) { currentLayoutPolicy = policy; readyArrangePlan = undefined; } });
    shell.onArrangeApplied(policy => { if (active() && !previewFrozen) { currentLayoutPolicy = policy; saveLayoutPolicy(policy); } });
    shell.setArrangePreflight(async signal => {
      readyArrangePlan = undefined;
      if (!mountedGraph || !active() || !paintConfirmed || previewFrozen || !stage || !localFraming || canvasGestureBusy()) return false;
      const graph = mountedGraph;
      const expectedGeneration = generation;
      const policy = currentLayoutPolicy;
      const snapshot = captureArrangement(graph, reservations(), generation);
      const plan = await proposeSceneArrangementProgressive(snapshot, policy, signal, () => mountedGraph === graph &&
        generation === expectedGeneration && active() && !previewFrozen && !canvasGestureBusy() &&
        viewportWidth === snapshot.viewportWidth && viewportHeight === snapshot.viewportHeight);
      if (signal.aborted || !plan) return false;
      const ready = { graph, plan };
      // The immutable snapshot is sufficient for candidate work; revalidate
      // exact scene/graph/reservation identity once before publishing the review.
      if (!arrangeCurrent(ready)) return false;
      readyArrangePlan = ready;
      return readablePortsEnabled ? plan : true;
    }, () => !!readyArrangePlan && arrangeCurrent(readyArrangePlan), () => !footprintBusy());
    if (readablePortsEnabled) shell.setArrangeCommit(async temporary => {
      const ready = readyArrangePlan;
      if (!ready || !arrangeCurrent(ready)) return { status: 'obsolete' };
      const positions = new Map([...ready.plan.positions].map(([id, point]) => [id, { ...point, pinned: pinnedCardIds.has(id) }]));
      return runLayoutCommand(active, check => commitSessionPositions(positions, check), unsaved => {
        if (unsaved) useTemporarySessionLayout();
        arrangeScene(ready.plan, true);
        rememberArrangement(ready.plan);
      }, temporary);
    });
    const stopArrange = shell.on('arrange-by-connections', () => {
      if (readablePortsEnabled) return;
      const ready = readyArrangePlan;
      readyArrangePlan = undefined;
      if (ready && arrangeCurrent(ready)) arrangeScene(ready.plan);
    });
    cancelPreviewControls = () => {
      refresh.clear();
      if (revealFrame !== undefined) window.cancelAnimationFrame(revealFrame);
      revealFrame = undefined;
      stopReveal();
      stopArrange();
    };
    resumePreviewControls = scheduleReveal;
    freezeView = frozen => {
      if (frozen && revealFrame !== undefined) window.cancelAnimationFrame(revealFrame);
      if (frozen) revealFrame = undefined;
      else reportProgress?.();
    };
    const renderer = {
      connected(graph) {
        if (!active() || previewFrozen) return false;
        const { width, height } = stageHost.getBoundingClientRect();
        return placement.hasReadableLocalConnection(graph, { width, height });
      },
      mount(graph, drawn) {
        if (!active() || stage) return false;
        mountedGraph = graph;
        const saved = localMode ? readSessionLayout(getSessionStorage, storagePathname) : undefined;
        pendingLayoutCards = saved?.cards;
        initialSessionCamera = saved?.camera;
        lastValidSessionCamera = saved?.camera;
        performance.mark('topology:first-layout-start');
        const { width, height } = stageHost.getBoundingClientRect();
        const membership = placement.selectLocalGraphMembership(graph);
        const visibleGraph = membership.deferred.size ? { ...graph, nodes: new Map([...graph.nodes].filter(([id]) => membership.shown.has(id))) } : graph;
        const positions = placement.placeLocalGraph(visibleGraph, { viewportWidth: width, viewportHeight: height,
          layoutPolicy: readablePortsEnabled ? currentLayoutPolicy : 'directional' });
        const first = projection.projectLocalGraph(visibleGraph, positions, undefined, height);
        let restoredCards = false;
        if (pendingLayoutCards?.size) {
          const pending = pendingLayoutCards;
          const heights = new Map<string, number>();
          if (readablePortsEnabled) for (const [id, point] of pending) if (point.pinned) heights.set(id, REMEMBERED_PIN_RESERVE_HEIGHT);
          if (membership.deferred.size) {
            const geometry = placement.indexLocalGraphGeometry(graph, height);
            for (const id of membership.deferred) {
              const cardId = projection.localCardId(id);
              const knownHeight = geometry.heightsByNode.get(id);
               if (pending.has(cardId) && knownHeight !== undefined && !heights.has(cardId)) heights.set(cardId, knownHeight);
            }
          }
          const reservations = () => placement.pendingLocalCardReservations(pending, heights);
          pendingSavedAnchors = reservations;
          if (readablePortsEnabled) {
            for (const anchor of reservations()) rememberedOccupancy?.reserve(anchor.id, anchor, anchor.height);
            for (const node of first.nodes) {
              const saved = pending.get(node.id);
              if (saved) fitSavedFootprint(node, saved, height);
            }
          }
          pendingAnchorOverlaps = (node, height) => {
            const expanded = { ...placement.localCardRectangle(node), height };
            for (const anchor of reservations()) if (placement.localCardRectanglesOverlap(expanded, anchor)) return true;
            return false;
          };
          restoredCards = placement.restoreInitialLocalCards(first.nodes, pending, pinnedCardIds, heights);
          restoreLateCard = (node, preserveMountedPositions = false) => {
            const saved = pending.get(node.id);
            if (saved) fitSavedFootprint(node, saved, viewportHeight || height);
            pending.delete(node.id);
            const displaced = placement.restoreLateLocalCard(node, saved, occupiedCards(), pinnedCardIds, reservations(),
               id => !preserveMountedPositions && !readablePortsEnabled && nodeById.has(id) && !activeDrags.has(id));
            if (!displaced) return;
             for (const [id, point] of displaced) {
               const group = cardGroups.get(id)!;
               const moved = nodeById.get(id)!;
               placeMovedCard(moved, group, point);
            }
            const affected = incidentMovementEdges(displaced.keys(), incidentEdges);
              settleSceneWires(affected);
            if (affected.size) wireLayer?.batchDraw();
          };
        }
        initialPreviewBounds = initialConnectedBounds(first, new Set([...visibleGraph.nodes.values()]
          .filter(({ origin }) => origin === 'local').map(({ id }) => projection.localCardId(id))), width, height);
        live = new views.LocalEnrichmentProjection(graph, first, {
          displayedNodeIds: membership.shown, deferredNodeIds: membership.deferred,
          viewportHeight: () => viewportHeight || height, viewportWidth: () => stageHost.getBoundingClientRect().width
        });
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
      setRefreshMount(mount: PreviewRefreshMount) { mountRefreshed = mount; },
      patch(batch: RemoteEnrichmentBatch<LocalGraph>, options?: RefreshPatchOptions) {
        if (batch.refresh) {
          refresh.submit(() => {
            let changed = false;
            if (!live) {
              mountedGraph = options?.graph ?? mountedGraph ?? buildLocalGraph({ locals: [] });
              views.applyUnmountedRefresh(mountedGraph, batch);
              const first = mountedGraph;
              if (first.nodes.size && !mountRefreshed(drawn => renderer.mount(first, drawn))) return false;
              changed = first.nodes.size > 0;
            } else if (stage) {
              const cardCount = nodes.length;
               changed = applyLiveRefresh(batch, live);
              if (nodes.length > cardCount) markPlacementDirty();
            }
            if (mountedGraph) progress(mountedGraph, batch);
            if (changed || batch.discoveries.length) scheduleReveal();
            return true;
          }, options);
          return;
        }
        const replay = () => renderer.patch(batch, options);
        if (!active() || deferWhileFrozen(replay) || replayAfterLayout(replay) || options?.isCurrent?.() === false) return;
        if (live) {
          const cardCount = nodes.length;
          applyEnrichment(batch, live);
          if (nodes.length > cardCount) markPlacementDirty();
        }
        scheduleReveal();
        options?.applied?.();
      }
    } satisfies PreviewRenderer;
    return {
      renderer, progress, refreshPatchAvailable: refresh.ready,
       backup: {
         currentViewAvailable: () => active() && !previewFrozen && !canvasGestureBusy() && !layoutLease && !canvasInput?.hasPress(),
        snapshot() { return { layout: snapshotLayout(), revision: 0, durable: false }; },
        async exportLayout() {
          const { signal } = backupLifetime;
          const { readExistingRememberedLayout } = await import('./remembered-map-store');
          return readExistingRememberedLayout(storagePathname, signal);
        },
        apply(): Promise<RememberedCommit> { return Promise.resolve({ status: 'obsolete' }); }
      },
        painted,
       setFrozen: setViewFrozen,
       dispose
    };
}

function createRememberedLocalRenderer(shell: TopologyStartupShell, state: RememberedViewState,
  scan: SavedScan, takeEvidence: () => Iterable<RememberedOwnerEvidence>) {
  const generation = shell.generation;
  const active = () => !pageDisposed && ownsStoragePath() && generation === shell.generation;
  if (!active()) throw new DOMException('The renderer mount is no longer current.', 'AbortError');
  if (stage || startupShell) throw new Error('This canvas renderer already owns a scene or preview.');
  startupShell = shell;
  attachStageHost();
  sessionLayoutWriter?.dispose();
  sessionLayoutWriter = undefined;
  rememberedState = state;
  state.setFrozen(previewFrozen);
  rememberedScan = scan;
  const occupancy = rememberedOccupancy = new RememberedOccupancy(readablePortsEnabled ? footprintObstructionChanged : undefined);
  pendingAnchorOverlaps = (card, height) => occupancy.pendingOverlaps(card, height);
  let paintConfirmed = false;
  let deferInitialLiveDrain = false;
  let frame: number | undefined;
  let last: RemoteEnrichmentBatch<LocalGraph> | undefined;
  let liveSummary = '';
  let graph: LocalGraph | undefined;
  let installed = false;
  let cleared = false;
  let mutation = false;
  let visibilityEpoch = 0;
  let savedMapPublication: (() => void) | undefined;
  let mountRefreshed: PreviewRefreshMount = install => install(painted);
  const refresh = createRefreshPublication(active, () => mutation);
  // The host needs a journal revision before enabling device-map edits.
  const waitingForLayout = () => hosted && state.loading;
  guardedMapEdit = (intent = 'layout') => mutation || (intent === 'layout' && waitingForLayout());
  let ordinal = 0;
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
  const backupLifetime = new AbortController();
  disposeView = () => { backupLifetime.abort(); state.dispose(); };
  let graphRevision = 0;
  const project = new RememberedProjection(state, near);
  let gridOrigin: Point | undefined;
  const gridRowHeights: number[] = [];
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
      const view = priorityViewport ??= worldViewport();
      const viewWidth = Math.max(card.width, view.width / view.scale);
      const viewHeight = Math.max(cardHeight(card), view.height / view.scale);
      const candidates: { point: Point; score: number; order: number }[] = [];
      let order = 0;
      for (const direction of [side, -side]) for (const lane of [0, -1, 1, -2, 2]) for (const row of [0, -1, 1, -2, 2, -3, 3]) {
        const baseX = direction > 0 ? anchor.x + anchor.width + 150 : anchor.x - card.width - 150;
        const point = { x: baseX + lane * direction * (card.width + 150), y: anchor.y + row * (cardHeight(card) + 28) };
        const visibleX = Math.max(0, Math.min(point.x + card.width, view.x + viewWidth) - Math.max(point.x, view.x));
        const visibleY = Math.max(0, Math.min(point.y + cardHeight(card), view.y + viewHeight) - Math.max(point.y, view.y));
        const offscreen = (1 - visibleX / card.width) + (1 - visibleY / Math.max(1, cardHeight(card)));
        const anchorTravel = (Math.abs(point.x - anchor.x) / viewWidth + Math.abs(point.y - anchor.y) / viewHeight) * .12;
        if (clearForPlacement(card, point)) candidates.push({ point, score: offscreen + anchorTravel, order });
        order += 1;
      }
      candidates.sort((a, b) => a.score - b.score || a.order - b.order);
      const best = candidates[0]?.point;
      if (best) { occupancy.update({ ...card, ...best }); return best; }
    }
    gridOrigin ??= { x: 0, y: installed ? occupancy.bottom + 180 : 0 };
    const view = priorityViewport ??= worldViewport();
    const gridColumns = Math.max(1, Math.min(8, Math.floor((view.width / view.scale + 150) / (card.width + 150))));
    for (let attempt = 0; attempt < 96; attempt++) {
      const slot = ordinal++;
      const row = Math.floor(slot / gridColumns), column = slot % gridColumns;
      const rowY = gridRowHeights.slice(0, row).reduce((sum, height) => sum + height + 28, 0);
      const point = { x: gridOrigin.x + column * (card.width + 150), y: gridOrigin.y + rowY };
      if (clearForPlacement(card, point)) {
        gridRowHeights[row] = Math.max(gridRowHeights[row] ?? 0, cardHeight(card));
        occupancy.update({ ...card, ...point }); return point;
      }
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
    if (preferred && state.pending.has(key)) fitSavedFootprint(card, preferred, viewportHeight || stageHost.getBoundingClientRect().height);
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
      if (position.pinned) heights.set(id, readablePortsEnabled ? project.pendingPinHeight(key) : REMEMBERED_PIN_RESERVE_HEIGHT);
    }
    return { pending, heights };
  };
  const controls = document.createElement('div');
  controls.className = 'canvas-saved-map-controls';
  controls.hidden = true;
  const message = document.createElement('p');
  message.setAttribute('role', 'status');
  const clear = document.createElement('button');
  clear.type = 'button';
  clear.dataset.topologyClear = '';
  clear.textContent = 'Clear device map';
  const retrySave = document.createElement('button');
  retrySave.type = 'button';
  retrySave.textContent = 'Retry saving device map';
  retrySave.hidden = true;
  clear.className = 'nodel-menu-item';
  controls.append(message, retrySave);
  (root.querySelector('[data-clear-slot]') ?? controls).append(clear);
  const deviceMap = root.querySelector('[data-device-map]');
  const deviceMapHidden = deviceMap?.getAttribute('hidden');
  deviceMap?.removeAttribute('hidden');
  (root.querySelector('.canvas-bottom-left-warnings') ?? root.querySelector('.experiment-header') ?? root).append(controls);
  const dialog = document.createElement('dialog');
  dialog.dataset.rememberedConfirmation = '';
  const prompt = document.createElement('div');
  const footer = document.createElement('div');
  footer.className = 'mt-4 flex flex-wrap justify-end gap-2';
  const cancel = document.createElement('button');
  cancel.className = 'nodel-button';
  cancel.type = 'button'; cancel.textContent = 'Cancel'; cancel.autofocus = true;
  const confirm = document.createElement('button');
  confirm.type = 'button';
  confirm.className = 'nodel-button nodel-button-danger';
  footer.append(cancel, confirm);
  dialog.append(prompt, footer);
  root.append(dialog);
  const signal = rendererEvents.signal;
  cancel.addEventListener('click', () => dialog.close(), { signal });
  let confirmAction: (() => Promise<void>) | undefined;
  dialog.addEventListener('close', () => { if (!dialog.open) confirmAction = undefined; }, { signal });
  let actionMessage = '';
  function publishSavedMapResult(apply: () => void) {
    if (!active()) return;
    // The storage operation is already committed (or rejected). Keep its
    // result private while frozen; reconcile the retained scene on return.
    if (previewFrozen) savedMapPublication = apply;
    else apply();
  }
  const savedMapBusy = () => !active() || previewFrozen || state.loading || !!mutation || !!layoutLease ||
    canvasGestureBusy() || !!canvasInput?.hasPress();
  retrySave.addEventListener('click', () => {
    if (savedMapBusy() || cleared || root.querySelector('dialog[open]')) return;
    if (state.retry()) report();
  }, { signal });
  confirm.addEventListener('click', () => {
    if (!confirmAction || !dialog.open || savedMapBusy()) return;
    const run = confirmAction;
    confirmAction = undefined;
    dialog.close();
    mutation = true;
    void run().finally(() => {
      mutation = false;
      if (!active() || previewFrozen) return;
      report();
      resumeFootprintWork();
      publishRouteStatus();
    });
  }, { signal });
  const ask = (copy: string | (() => string), label: string, act: () => Promise<void>) => {
    if (savedMapBusy() || root.querySelector('dialog[open]')) return;
    confirmAction = act;
    if (typeof copy === 'string') prompt.textContent = copy;
    dialog.setAttribute('aria-label', typeof copy === 'string' ? copy : copy());
    confirm.textContent = label;
    dialog.showModal();
    cancel.focus();
  };
  clear.addEventListener('click', () => {
    if (!state.canWrite || cleared) return;
    ask('Clear this topology page’s saved cards, wires, areas, layout, pins and camera from this browser profile? Export the layout first if you might need it. No Nodel nodes or configuration will be changed.',
      'Clear device map', async () => {
        const result = await state.clear();
        // Complete device-local deletion even if the scene cannot accept an
        // update (including if this renderer retired after the IDB commit).
        if (result.status === 'committed') {
          void checkPresenceCleanup(diagnostics?.clearPresence?.() ?? removePresenceRows(Date.now()));
        }
        publishSavedMapResult(() => {
          if (result.status !== 'committed') { actionMessage = 'The device map was not cleared.'; return; }
          invalidateCardMovement();
          cleared = true;
          refreshAreas();
          const removed = project.clearHistory();
          syncPendingPins();
          if (readablePortsEnabled) {
            restoredWindows.clear();
            for (const card of nodes) if (card.footprint) pendingFootprints.add(card.id);
          }
          drain(false);
          removeSceneCards(new Set(removed));
          schedule();
          // Keep the live view usable, but do not repopulate disk in this generation.
          actionMessage = 'Device map cleared. New work in this open view is not saved; reload to start a new saved map.';
        });
      });
  }, { signal });
  const removeSelection = root.querySelector<HTMLButtonElement>('[data-remove-saved-selection]');
  let presenceCleanupFailed = false;
  function removePresenceRows(cutoff: number, keys?: ReadonlySet<string>) {
    // Startup-only and retired views have no observer but still own the
    // deletion in the original pathname's durable history.
    return import('./remembered-presence-store').then(async ({ openRememberedPresenceStore }) => {
      await openRememberedPresenceStore(window, storagePathname).remove(cutoff, keys);
      return true;
    });
  }
  async function checkPresenceCleanup(cleanup: Promise<boolean>) {
    if (await cleanup.catch(() => false)) return;
    presenceCleanupFailed = true;
    report();
  }
  function forgetPresence(keys: ReadonlySet<string>, cutoff: number) {
    if (!keys.size) return;
    const cleanup = diagnostics?.forgetPresenceMany?.(keys, cutoff);
    if (cleanup) void checkPresenceCleanup(cleanup);
    else {
      for (const key of keys) diagnostics?.forgetPresence?.(key);
      void checkPresenceCleanup(removePresenceRows(cutoff, keys));
    }
  }

  let reconciliationQueued = false;
  function reconcileAfterPublication() {
    if (previewFrozen || !project.hasProvisionalRemovals || reconciliationQueued || !refresh.ready()) return;
    reconciliationQueued = true;
    // Both applied() and a failed isCurrent() resolve the coordinator's
    // publication promise. Let its finally release pending references first.
    queueMicrotask(() => {
      reconciliationQueued = false;
      if (previewFrozen || !refresh.ready()) return;
      const rejected = project.reconcileForgotten(key => !!scan.protected?.(key));
      if (!rejected.size) return;
      ++graphRevision;
      const byCutoff = new Map<number, Set<string>>();
      for (const [key, cutoff] of rejected) {
        const batch = byCutoff.get(cutoff) ?? new Set<string>();
        batch.add(key);
        byCutoff.set(cutoff, batch);
      }
      removeSceneCards(new Set(Array.from(rejected.keys(), rememberedCardId)));
      for (const [cutoff, keys] of byCutoff) void forgetPresence(keys, cutoff);
      report();
    });
  }

  function removalCandidates(ids: ReadonlySet<string>) {
    const cards = new Map<string, { node: FixtureNode; name: string; decision: ReturnType<typeof savedCardDecision> }>();
    let blocked = 'Current or referenced nodes are protected.';
    for (const id of ids) {
      const node = nodeById.get(id);
      if (!node?.logicalKey || node.lastSeenAt === undefined) continue;
      const info = savedCardInfo(node);
      if (!info.canRemove) { blocked = info.detail; continue; }
      cards.set(node.logicalKey, { node, name: node.name, decision: savedCardDecision(node) });
    }
    return { cards, blocked };
  }
  updateSavedSelection = () => {
    if (!removeSelection) return;
    const { tool, selected } = moveSelection.snapshot;
    const visible = tool === 'select' && selected.size > 0 && !cleared;
    const choice = visible && removalCandidates(selected);
    renderSavedSelection(removeSelection, choice ? choice.cards.size : 0, choice && !choice.cards.size ? choice.blocked : '', visible);
  };
  function reviewRemoval(ids: ReadonlySet<string>, fromSelection: boolean) {
    if (savedMapBusy() || cleared || root.querySelector('dialog[open]')) return;
    const { cards, blocked } = removalCandidates(ids);
    const keys = new Set(cards.keys());
    if (!keys.size) { actionMessage = blocked; report(); return; }
    const guard = scan.guard?.() ?? scan.permit(keys.values().next().value!);
    if (!guard?.signal || !guard.check()) return;
    const reviewed = [...cards.values()];
    const names = reviewed.map(card => card.name);
    const unconfirmed = reviewed.filter(card => card.decision === 'unconfirmed').length;
    // The exact same review must still be valid in the storage transaction.
    // A change in either direction (including a newly removable card) requires
    // another confirmation. Never derive a replacement deletion set on submit.
    const check = () => {
      if (!active() || previewFrozen || cleared || !guard.check() || !state.canWrite || state.loading) return false;
      if (fromSelection) {
        const current = moveSelection.snapshot;
        if (current.tool !== 'select' || current.selected.size !== ids.size) return false;
        for (const id of ids) if (!current.selected.has(id)) return false;
      }
      const now = removalCandidates(ids).cards;
      if (now.size !== keys.size) return false;
      for (const [key, prior] of cards) {
        const card = now.get(key);
        if (card?.node !== prior.node || card.name !== prior.name || card.decision !== prior.decision) return false;
      }
      return true;
    };
    const stale = 'Nothing removed. The map changed; review the selection again.';
    const permit = { keys, signal: guard.signal, check };
    ask(() => renderRemovalReview(prompt, names, unconfirmed, ids.size - keys.size), 'Remove from saved map', async () => {
      if (!check()) { actionMessage = stale; return; }
      const previousFocus = document.activeElement;
      const epoch = visibilityEpoch;
      const cutoff = Date.now();
      const result = await state.forgetMany(permit);
      if (result.status === 'committed') {
        // Only the durable rows from the reviewed cut are removed. Positive
        // evidence received after the cut can still be shown and checkpointed.
        // The diagnostic observer protects rediscovered owners in memory;
        // still fence their old durable rows without waiting on reconciliation.
        const protectedKeys = new Set([...keys].filter(key => !!diagnostics?.forgetPresenceMany && scan.protected?.(key)));
        forgetPresence(new Set([...keys].filter(key => !protectedKeys.has(key))), cutoff);
        if (protectedKeys.size) void checkPresenceCleanup(removePresenceRows(cutoff, protectedKeys));
      }
      publishSavedMapResult(() => {
        if (result.status !== 'committed') {
          actionMessage = result.status === 'obsolete' ? stale : result.status === 'conflict'
            ? 'Nothing removed. Reload the map to see the latest saved changes.' : 'Nothing removed. Check browser storage and retry.';
          return;
        }
        ++graphRevision;
        // IDB completion can race a fresh advertisement or binding. Use the
        // latest protection at publication, not the old review's evidence.
        const rediscovered = new Set([...keys].filter(key => scan.protected?.(key)));
        const forgotten = project.forgetMany(keys, rediscovered, cutoff);
        syncPendingPins();
        drain(false);
        removeSceneCards(new Set(Array.from(forgotten, rememberedCardId)), new Set(Array.from(keys, rememberedCardId)));
        actionMessage = keys.size === 1 ? `${names[0]} removed from the saved map.` : `${keys.size} cards removed from the saved map.`;
        if (forgotten.size < keys.size && !project.hasProvisionalRemovals) actionMessage += ' Rediscovered nodes remain visible.';
        const focused = document.activeElement;
        if (epoch === visibilityEpoch && (focused === previousFocus || focused === document.body)) stageHost.focus({ preventScroll: true });
      });
    });
  }
  requestForget = node => reviewRemoval(new Set([node.id]), false);
  requestSelectedRemoval = () => reviewRemoval(new Set(moveSelection.snapshot.selected), true);
  removeSelection?.addEventListener('click', requestSelectedRemoval, { signal });
  function report() {
    if (!active() || previewFrozen) return;
    const saved = state.message;
    controls.hidden = !installed && !saved && !state.canWrite;
    // Let the toolbar hand off focus before the successfully cleared action disappears.
    if (cleared && !clear.hidden) clear.dispatchEvent(new Event('topology-device-map-cleared', { bubbles: true }));
    clear.hidden = !state.canWrite || state.loading || cleared;
    retrySave.hidden = !state.canRetry || cleared;
    const loadingMessage = hosted ? 'Layout edits are paused while the saved layout is checked.'
      : 'Layout edits will be saved after the saved layout is checked.';
    const text = [actionMessage, presenceCleanupFailed && 'Some saved presence history could not be cleared.',
      saved, installed && state.loading ? loadingMessage : ''].filter(Boolean).join(' ');
    if (message.textContent !== text) message.textContent = text;
    message.hidden = !text;
    const counts = last?.counts, inventory = last?.inventory;
    const discovered = graph?.nodes.size ?? 0;
     publishSceneCounts(installed);
     if (summary && (installed || last)) {
       const parts = [`${discovered} discovered`, `${nodes.length} shown`, `${nodes.length - historyIds.size} live cards`, `${historyIds.size} last-known cards`,
        `${edgeById.size - historicalWires} live wires`, `${historicalWires} last-known wires`];
      if (project.deferredCount) parts.push(`${project.deferredCount} deferred`);
      if (graph?.incompleteAssignments) parts.push(`${graph.incompleteAssignments} incomplete assignments`);
      if (graph?.conflicts.length) parts.push(`${graph.conflicts.length} conflicts`);
      parts.push(liveSummary ? `Live discovery: ${liveSummary}` : 'Live discovery: checking');
      const next = parts.join(' · ');
      if (summary.textContent !== next) summary.textContent = next;
    }
    if (installed || !last?.finish || discovered) shell.update({ discovered, shown: nodes.length, inspected: (counts?.read ?? 0) + (counts?.partial ?? 0),
      ...(counts ? { pending: counts.pending, queue: counts } : {}), ...(inventory ? { inventory } : {}),
      unsuccessful: counts?.unsuccessful ?? 0, noRoute: counts?.noRoute ?? 0,
      coverage: inventory ? `${inventory.coverage}${inventory.state === 'complete' ? '' : ` · HTTP inventory ${inventory.state}`}` : REMEMBERED_EVIDENCE_SCOPE,
      state: !shell.releaseReason ? 'discovering' : installed ? 'running' : 'waiting' });
    shell.setControls({ showAll: paintConfirmed && project.deferredCount > 0, arrange: paintConfirmed && nodes.length > 0 && !waitingForLayout() });
  }

  function prepareCard(card: FixtureNode) {
    if (!card.logicalKey) return;
    const saved = state.pending.get(card.logicalKey);
    if (saved?.pinned) pinnedCardIds.add(card.id);
    saveCardPosition(card);
  }

  function drain(progressive = true, refreshCut?: RememberedRefreshCut) {
    if (!installed || !active() || previewFrozen || layoutLease) return;
    // Discovery can mount new cards during a drag. Placement already protects
    // drag origins and current footprints; only growth of mounted cards waits.
    priorityViewport = undefined;
    if (!project.finishHistory(192)) return;
    const { cards, wires } = project.take(viewportHeight, placeAfterMount, 8, 32, true, refreshCut);
    if (!cards.length && !wires.length) return;
    const dirty = new Set<string>();
    const added: FixtureEdge[] = [];
    const inspectedCards = new Set(refreshCut ? [] : cards.map(({ id }) => id));
    const inspectedWires = new Set<string>();
    let removed = false;
    for (const { id, edge } of wires) {
      inspectedWires.add(id);
      const before = edgeById.get(id);
      if (before && edge && bindingIdentity(before) === bindingIdentity(edge)) {
        patchStableWire(before, edge);
        continue;
      }
      if (before) {
        inspectedCards.add(before.from.nodeId);
        inspectedCards.add(before.to.nodeId);
        removeSceneWire(before);
        removed = true;
      }
      if (edge) { added.push(edge); rememberWire(edge); dirty.add(id); }
    }
    for (const card of cards) {
      const before = nodeById.get(card.id);
      if (!before) {
        inspectedCards.add(card.id);
        prepareCard(card);
        nodes.push(card); nodeById.set(card.id, card); addCardShape(card, progressive);
        continue;
      }
      const historyChanged = before.lastSeenAt !== card.lastSeenAt;
       if (historyChanged) setCardLastSeen(before, card.lastSeenAt);
      const patch = { id: card.id, name: card.name, statusKind: card.statusKind!, displayStatus: card.displayStatus!,
        inspectionKey: card.inspectionKey!, displayQualifier: card.displayQualifier ?? '', origin: card.origin!, hostKind: card.hostKind!, hostDescription: card.hostDescription!,
        ...(card.iconHost === undefined ? {} : { iconHost: card.iconHost }),
        ...(card.tooltip === undefined ? {} : { tooltip: card.tooltip }), localPathName: card.localPathName, ports: card.ports };
      const semanticPatch = refreshCut ? refreshCardPatch(before, patch) : patch;
      if (!semanticPatch && !historyChanged) continue;
      inspectedCards.add(card.id);
      if (semanticPatch) for (const id of patchCard(semanticPatch, true)) dirty.add(id);
      syncSavedCard(before);
    }
    settleSceneWires(dirty);
    for (const edge of added) {
      const shape = makeWire(edge);
      if (wireOutsideViewport(edge.id)) wireLayer?.withoutAutoDraw(() => wireLayer?.add(shape));
      else wireLayer?.add(shape);
    }
    // Resolve the chooser's captured identities before synchronously repainting
    // trace geometry. A replacement may already have reused a captured ID.
    if (inspectedCards.size || inspectedWires.size) reconcileInspection(inspectedCards, inspectedWires);
    // Existing shapes may have changed evidence without changing geometry.
    if (removed || dirty.size) wireLayer?.batchDraw();
    if (removed) publishRouteStatus();
    flushTraceGeometry();
    // New groups schedule their own draw only if they affect this viewport.
    if (cards.some(card => inspectedCards.has(card.id) && nodeById.get(card.id) !== card)) cardLayer?.batchDraw();
  }

  const schedule = () => {
    if (!installed || (deferInitialLiveDrain && !paintConfirmed) || !active() || previewFrozen || layoutLease || resizeHandoff || frame !== undefined || !project.pending) return;
    frame = window.requestAnimationFrame(() => {
      frame = undefined;
      if (!active() || previewFrozen || resizeHandoff) return;
      drain(); report();
      schedule();
    });
  };
  resumeRememberedDrain = () => {
    refresh.drain();
    reconcileAfterPublication();
    if (readablePortsEnabled) schedule();
  };
  const refreshHistory = (onlyChanged = false, ids: Iterable<string> = historyIds) => {
    if (!active() || previewFrozen) return;
    const changed = new Set<string>();
    for (const id of ids) {
      if (!historyIds.has(id)) continue;
      const card = nodeById.get(id)!;
      if (onlyChanged && card.tooltip === savedCardExplanation(card) && !!cardShapes.get(id)?.bin === savedCardInfo(card).canRemove) continue;
      syncSavedCard(card);
      changed.add(id);
    }
    if (changed.size) { refreshBindingDetails(changed, new Set()); refreshActiveCardDescription(); cardLayer?.batchDraw(); }
    if (changed.size || ids === historyIds) updateSavedSelection?.();
  };
  refreshSavedEvidence = keys => {
    reconcileAfterPublication();
    refreshHistory(true, Array.from(keys, rememberedCardId));
  };
  const stopSavedRemoval = scan.subscribe?.(() => { reconcileAfterPublication(); refreshHistory(true); });
  const syncPendingPins = () => occupancy.syncPendingPins(state.pending, readablePortsEnabled,
    key => readablePortsEnabled ? project.pendingPinHeight(key) : REMEMBERED_PIN_RESERVE_HEIGHT);
  const applyLoadedLayout: Parameters<RememberedViewState['onLayoutLoaded']>[0] = (mountedPins, previousPin) => {
    if (!active() || deferWhileFrozen(() => applyLoadedLayout(mountedPins, previousPin))) return;
    refreshAreas();
    // This is baseline reconciliation, not an operator layout edit; do not
    // move mounted cards, touch camera state, or enqueue a layout write.
    if (mountedPins.size) for (const { id, logicalKey } of nodes) {
      const pinned = logicalKey && mountedPins.get(logicalKey);
      if (pinned === true) pinnedCardIds.add(id); else if (pinned === false) pinnedCardIds.delete(id);
    }
    syncPendingPins();
    reconcileUndoPins(previousPin);
    for (const key of state.sizes.keys()) {
      const id = rememberedCardId(key);
      if (nodeById.has(id)) pendingFootprints.add(id);
    }
    resumeFootprintWork();
  };
  state.onLayoutLoaded(applyLoadedLayout);
  syncPendingPins();
  state.onChange(() => {
    if (!active() || previewFrozen) return;
    if (state.conflicted) { if (!readablePortsEnabled) invalidateCardMovement(); else refreshMoveUndo?.(); }
    report(); refreshHistory(); resumeFootprintWork();
  });

  function mount(drawn: () => void, cached: boolean, initialBounds?: ReturnType<typeof graphBounds>) {
    const { height } = stageHost.getBoundingClientRect();
    // take() queues an incident wire only once both endpoint cards are in the
    // scene. Paint the ready viewport wires with those first cached cards;
    // disconnected/offscreen fallback still releases without waiting for ink.
    // A large unwired inventory need not create hundreds of Konva groups and
    // hit canvases before displaying anything. The projection retains the full
    // membership and its deterministic positions for subsequent frame drains.
    // An unresolved storage read is not a restore: late layout reconciles
    // mounted pins without moving cards and reserves saved poses for cards
    // still in the queue. Already-known layout and connected framing retain
    // their existing initial cut.
    const batchInventory = !cached && !state.pending.size && !initialSessionCamera &&
      !graph?.connections.size && (graph?.nodes.size ?? 0) > 40;
    const place = cached ? placeAfterMount : placeFirst;
    const start = project.take(height, place, cached ? 8 : batchInventory ? 16 : Number.MAX_SAFE_INTEGER, cached ? 32 : Number.MAX_SAFE_INTEGER, !cached);
    const first = start.cards.length ? start : project.take(height, place, 8, 0);
    const initialEdges = first.wires.flatMap(({ edge }) => edge ? [edge] : []);
    initialPreviewBounds = initialBounds;
    const restored = initialSessionCamera !== undefined || first.cards.some(card => !!card.logicalKey && state.pending.has(card.logicalKey));
    if (!cached && state.pending.size) {
      const { pending, heights } = pendingGeometry();
      for (const card of first.cards) {
        const saved = pending.get(card.id);
        if (saved) fitSavedFootprint(card, saved, height);
      }
      rememberedPlacement.restoreInitialLocalCards([...first.cards], pending, pinnedCardIds, heights);
    }
    for (const card of first.cards) prepareCard(card);
    if (!installGraph([...first.cards], initialEdges, active)) return false;
    installed = true;
    // History publication or visibility replay can also call schedule().
    // Keep this cut bounded until the initial batch is actually presented.
    deferInitialLiveDrain = batchInventory;
    if ((import.meta as ImportMeta & { env: { MODE: string } }).env.MODE === 'konva-preview-test') {
      const incident = new Set(initialEdges.flatMap(edge => [edge.from.nodeId, edge.to.nodeId]));
      performance.mark('topology:initial-membership', { detail: { cards: first.cards.length, wires: initialEdges.length,
        unconnected: first.cards.filter(card => !incident.has(card.id)).map(card => card.name) } });
    }
    performance.mark('topology:first-layout-end');
    afterInitialTopologyDraw(drawn, restored);
    if (cached && stage && !previewFrozen && !pageDisposed) {
      // The cached cut is bounded. Draw both provisional buffers at the
      // restored transform now, not after ResizeObserver and another RAF.
      // Keep the presentation-frame and backing-pixel checks above intact.
      if (!viewportDrawable) updateViewport(stageHost.getBoundingClientRect());
      if (viewportDrawable) {
        wireLayer?.flushPendingDraw();
        cardLayer?.flushPendingDraw();
      }
    }
    // painted() starts the next drain after the first batch is actually visible.
    return true;
  }

  const renderer = {
    connected(liveGraph) {
      if (!active() || previewFrozen) return false;
      const { width, height } = stageHost.getBoundingClientRect();
      return rememberedPlacement.hasReadableLocalConnection(liveGraph, { width, height });
    },
    mountLive(liveGraph, drawn, cache?: Parameters<RememberedPreviewRenderer['mountLive']>[2]) {
      if (!active() || stage) return false;
      ++graphRevision;
      graph = liveGraph;
      performance.mark('topology:first-layout-start');
      initialSessionCamera = state.camera ?? cache?.layout?.camera;
      priorityViewport = undefined;
      const { width, height } = stageHost.getBoundingClientRect();
      const initial = rememberedPlacement.placeInitialLocalGraph(liveGraph, { width, height }, 0.35,
        readablePortsEnabled ? currentLayoutPolicy : 'directional');
      project.attach(liveGraph, takeEvidence(), Date.now(), initial.positions);
      syncPendingPins();
      const bounds = initial.initialGroup?.bounds;
      const success = mount(drawn, false, bounds ? { left: bounds.x, top: bounds.y, right: bounds.x + bounds.width, bottom: bounds.y + bounds.height } : undefined);
      if (success && cache?.observations) renderer.addHistory({ observations: cache.observations });
      return success;
    },
    mountCached(cache, drawn) {
      if (!active() || stage) return false;
      performance.mark('topology:first-layout-start');
      initialSessionCamera = cache.layout?.camera;
      priorityViewport = undefined;
      project.observeFirstHistory(cache.observations, 8);
      return mount(drawn, true);
    },
    catchUp(liveGraph, status, options) {
      const replay = () => renderer.catchUp(liveGraph, status, options);
      if (!active() || !options.isCurrent() || deferWhileFrozen(replay)) return;
      ++graphRevision;
      if (replayAfterLayout(replay)) return;
      graph = liveGraph;
      priorityViewport = undefined;
      project.attach(liveGraph, takeEvidence(), Date.now());
      syncPendingPins();
      if (paintConfirmed) schedule();
      options.applied();
    },
    addHistory(history) {
      if (!active() || deferWhileFrozen(() => renderer.addHistory(history))) return;
      if (replayAfterLayout(() => renderer.addHistory(history))) return;
      const { observations } = history;
      priorityViewport = undefined;
      if (observations && !cleared) project.observeHistory(observations);
      schedule();
    },
    setRefreshMount(install: PreviewRefreshMount) { mountRefreshed = install; },
    patch(batch: RemoteEnrichmentBatch<LocalGraph>, options?: RefreshPatchOptions) {
      if (batch.refresh) {
        refresh.submit(() => {
          priorityViewport = undefined;
          if (!project.hasLiveGraph) {
            graph = options?.graph ?? graph ?? buildLocalGraph({ locals: [] });
            project.attach(graph, [], Date.now());
          }
          const cut = project.patch(batch, Date.now());
          const changed = !!cut && (cut.cards.size > 0 || cut.wires.size > 0);
          if (changed) {
            ++graphRevision;
            syncPendingPins();
            if (installed) drain(true, cut);
            else if (!mountRefreshed((drawn, cache) => {
              performance.mark('topology:first-layout-start');
              initialSessionCamera = state.camera ?? cache?.layout?.camera;
              return mount(drawn, false);
            })) return false;
          }
          if (graph) acceptProgress(graph, batch);
          if (paintConfirmed && (changed || batch.localSnapshot || batch.discoveries.length)) schedule();
          return true;
        }, { ...options, applied() {
          options?.applied?.();
          // The coordinator installs the qualifying completed scan in its
          // publication callback. Recheck just the historical card affordances.
          if (active() && (batch.finish || batch.retiredKeys?.size)) refreshHistory(true);
        } });
        reconcileAfterPublication();
        return;
      }
      const replay = () => renderer.patch(batch, options);
      if (!active() || deferWhileFrozen(replay) || options?.isCurrent?.() === false) return;
      if (batch.localSnapshot || batch.discoveries.length || batch.results.length) ++graphRevision;
      if (replayAfterLayout(replay)) return;
      priorityViewport = undefined;
      project.patch(batch, Date.now());
      syncPendingPins();
      if (paintConfirmed) schedule();
      options?.applied?.();
    }
  } satisfies RememberedPreviewRenderer;
  const revealAll = () => {
    if (replayAfterLayout(revealAll)) return;
    if (paintConfirmed && active() && !previewFrozen) { project.revealAll(); schedule(); }
  };
  const stopReveal = shell.on('show-all-discovered', revealAll);
  let plan: { sourceGraph: LocalGraph; proposal: LayoutProposal; reviewedBeforeRead: boolean } | undefined;
  const arrangeReservations = () => {
    const { pending, heights } = pendingGeometry();
    return [...rememberedPlacement.pendingLocalCardReservations(pending, heights)];
  };
  pendingSavedAnchors = arrangeReservations;
  const arrangeStillCurrent = (ready: NonNullable<typeof plan>) => graph === ready.sourceGraph && !project.pending && active() && !previewFrozen &&
    !layoutLease && !mutation && !canvasGestureBusy() && ready.proposal.generation === generation &&
    arrangementSignature(project.arrangementGraph(), arrangeReservations()) === ready.proposal.signature;
  shell.setArrangePolicy(currentLayoutPolicy);
  shell.onArrangePolicy(policy => { if (active() && !previewFrozen) { currentLayoutPolicy = policy; plan = undefined; } });
  shell.onArrangeApplied(policy => { if (active() && !previewFrozen) { currentLayoutPolicy = policy; saveLayoutPolicy(policy); } });
  shell.setArrangePreflight(async signal => {
    plan = undefined;
    if (!installed || !graph || !active() || !paintConfirmed || previewFrozen || canvasGestureBusy() || guardedMapEdit?.() || project.pending) return false;
    const reservations = arrangeReservations();
    const sourceGraph = graph;
    const arrangementGraph = project.arrangementGraph();
    const expectedGeneration = generation;
    const policy = currentLayoutPolicy;
    const reviewedBeforeRead = state.loading;
    const snapshot = captureArrangement(arrangementGraph, reservations, generation);
    const next = await proposeSceneArrangementProgressive(snapshot, policy, signal, () => graph === sourceGraph &&
      generation === expectedGeneration && active() && !previewFrozen && !project.pending && !canvasGestureBusy() &&
      viewportWidth === snapshot.viewportWidth && viewportHeight === snapshot.viewportHeight);
    if (signal.aborted || !next) return false;
    const ready = { sourceGraph, proposal: next, reviewedBeforeRead };
    if (!arrangeStillCurrent(ready)) return false;
    plan = ready;
    return readablePortsEnabled ? next : true;
  }, () => {
    const ready = plan;
    return !!ready && arrangeStillCurrent(ready);
  }, () => !footprintBusy());
  if (readablePortsEnabled) shell.setArrangeCommit(async temporary => {
    const ready = plan;
    // A live-first review cannot authorize a write against a baseline it has
    // not seen. Do not acquire the lease while waiting: let readback publish
    // pins/reservations before the operator reviews a fresh proposal.
    if (!ready || ready.reviewedBeforeRead || !arrangeStillCurrent(ready) || state.loading) return { status: 'obsolete' };
    if (state.conflicted) return { status: 'conflict' };
    const positions = durableArrangementPositions(ready.proposal);
    if (!positions) return { status: 'obsolete' };
    const ephemeral = temporary || state.temporaryLayout;
    return runLayoutCommand(active, check => state.commitPositions(positions, check), unsaved => {
      state.publishPositions(positions, unsaved);
      arrangeScene(ready.proposal, true);
      rememberArrangement(ready.proposal);
    }, ephemeral);
  });
  const stopArrange = shell.on('arrange-by-connections', () => {
    if (readablePortsEnabled) return;
    const ready = plan; plan = undefined;
    if (ready && arrangeStillCurrent(ready)) arrangeScene(ready.proposal);
  });

  function acceptProgress(accepted: LocalGraph, batch: RemoteEnrichmentBatch<LocalGraph>) {
    const settledBefore = !!last?.finish && !last.paused;
    last = batch;
    graph = accepted;
    liveSummary = localTopologyProgressSummary(accepted, batch);
    if (!batch.refresh && settledBefore !== (!!batch.finish && !batch.paused)) refreshHistory();
    report();
  }

  function painted() {
    if (active() && !previewFrozen) { paintConfirmed = true; if (!cleared && state.camera === undefined) saveCamera(false); report(); schedule(); }
  }

  cancelPreviewControls = () => {
    refresh.clear();
    if (frame !== undefined) window.cancelAnimationFrame(frame);
    frame = undefined;
    stopReveal();
    stopArrange();
    requestForget = requestSelectedRemoval = updateSavedSelection = refreshSavedEvidence = undefined;
    stopSavedRemoval?.();
    controls.remove();
    clear.remove();
    if (deviceMapHidden != null) deviceMap?.setAttribute('hidden', deviceMapHidden);
    dialog.remove();
  };
  freezeView = frozen => {
    // Detach settled standalone edits before pausing. Never await storage or
    // resume the renderer to finish a save during visibilitychange/pagehide.
    if (frozen && !hosted) state.flush(active);
    state.setFrozen(frozen);
    if (frozen) {
      visibilityEpoch += 1;
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      frame = undefined;
      if (dialog.open) dialog.close();
      confirmAction = undefined;
    } else {
      const publish = savedMapPublication;
      savedMapPublication = undefined;
      if (active()) publish?.();
      if (state.conflicted && !readablePortsEnabled) invalidateCardMovement();
      refreshHistory();
      reconcileAfterPublication();
      schedule();
      report();
    }
  };
  return {
    renderer, refreshPatchAvailable: refresh.ready,
    progress(accepted: LocalGraph, batch: RemoteEnrichmentBatch<LocalGraph>) {
      if (!active() || deferWhileFrozen(() => acceptProgress(accepted, batch))) return;
      if (replayAfterLayout(() => acceptProgress(accepted, batch))) return;
      acceptProgress(accepted, batch);
    },
    painted,
    setFrozen: setViewFrozen,
    dispose,
    backup: {
      currentViewPrimary: true,
      currentViewAvailable: () => active() && !previewFrozen && !canvasGestureBusy() && !layoutLease && !canvasInput?.hasPress(),
      async exportLayout() {
        const { readExistingRememberedLayout } = await import('./remembered-map-store');
        return readExistingRememberedLayout(storagePathname, backupLifetime.signal);
      },
      snapshot() { return { layout: state.snapshot(), revision: state.version, graphRevision, durable: !state.loading && state.canImport && !cleared }; },
      async apply(expected: number, layout: RememberedLayout, evidence = graphRevision): Promise<RememberedCommit> {
        if (!active() || state.loading || mutation || layoutLease || cleared || previewFrozen || canvasGestureBusy() || canvasInput?.hasPress()) return { status: 'obsolete' };
        const result = await runLayoutCommand(active, async check => {
          const current = () => check() && state.version === expected && evidence === graphRevision;
          if (!current()) return { status: 'obsolete' };
          return state.apply(expected, layout, current);
        }, () => {
          if (state.version === expected) return;
          invalidateCardMovement();
          areas?.cancel();
          refreshAreas();
          if (!layout.cards.size && !layout.sizes?.size && !layout.camera) return;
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
          // All positions/occupancy are installed before applying manual size
          // policies, and all sockets before enqueueing any restored hint.
          const imported = new Set([...layout.sizes?.keys() ?? [], ...layout.cards.keys()].map(rememberedCardId));
          for (const card of [...nodes].sort((a, b) => b.y - a.y)) {
            const { id } = card;
            if (!card.footprint || !imported.size) continue;
            // A moved or newly reserved blocker may overlap an untouched
            // neighbour's previously fitted body. Keep its requested size.
            if (!imported.has(id)) {
              const room = occupancy.growthLimit(card, minimumFootprintHeight, card.footprint.height);
              if (room.height >= card.footprint.height || ![...room.blockers].some(blocker => imported.has(blocker))) continue;
            }
            restoredWindows.delete(id);
            pendingFootprints.delete(id);
            const { next, blockers } = footprintDecision(card, footprintPreferenceFor(card), viewportHeight, true, occupancy,
              card.logicalKey !== undefined && layout.sizes?.has(card.logicalKey) === true, card.footprint, true);
            rememberFootprintBlockers(id, blockers);
            if (next !== card.footprint) applyFootprint(card, next, dirty);
          }
          const camera = layout.camera;
          if (camera && stage && viewportDrawable) {
            const position = sessionCameraPosition(camera, { width: viewportWidth, height: viewportHeight });
            if (position) { stage.scale({ x: camera.scale, y: camera.scale }); stage.position(position); syncEdgeCamera(); }
          } else if (camera) initialSessionCamera = camera;
          finishFootprints(dirty); stage?.batchDraw();
        }, false);
        switch (result.status) {
          case 'committed': case 'conflict': case 'obsolete': case 'failed': return result;
          default: return { status: 'obsolete' };
        }
      }
    }
  };
}

function mountGraph(nextNodes: FixtureNode[], nextEdges: FixtureEdge[], active = () => true) {
  if (pageDisposed || stage || startupShell || !active()) return false;
  if (readablePortsEnabled && nextNodes.some(node => node.footprint)) rememberedOccupancy = new RememberedOccupancy(footprintObstructionChanged);
  return installGraph(nextNodes, nextEdges, active);
}

const api = { createLocalRenderer, createRememberedLocalRenderer, mountGraph, ownerInView, locateDiscoveryNode, replayAfterLayout, setNodeDestinations, bindDiagnostics, inspectFault,
  wireRoutingStatus, observeCardMovement, canReplayCardMovement, replayCardMovement, resizeCardPorts,
  suspend, resume, dispose };
return api;
}

type CanvasRenderer = ReturnType<typeof createCanvasRenderer>;
let standalone: CanvasRenderer | undefined;
const getStandalone = () => standalone ??= createCanvasRenderer(document.documentElement, { hosted: false });

export const createLocalRenderer: CanvasRenderer['createLocalRenderer'] = (...args) => getStandalone().createLocalRenderer(...args);
export const createRememberedLocalRenderer: CanvasRenderer['createRememberedLocalRenderer'] = (...args) => getStandalone().createRememberedLocalRenderer(...args);
export const mountGraph: CanvasRenderer['mountGraph'] = (...args) => getStandalone().mountGraph(...args);
export const wireRoutingStatus: CanvasRenderer['wireRoutingStatus'] = () => getStandalone().wireRoutingStatus();
export const observeCardMovement: CanvasRenderer['observeCardMovement'] = (...args) => getStandalone().observeCardMovement(...args);
export const canReplayCardMovement: CanvasRenderer['canReplayCardMovement'] = (...args) => getStandalone().canReplayCardMovement(...args);
export const replayCardMovement: CanvasRenderer['replayCardMovement'] = (...args) => getStandalone().replayCardMovement(...args);
export const resizeCardPorts: CanvasRenderer['resizeCardPorts'] = (...args) => getStandalone().resizeCardPorts(...args);
