export interface InspectionViewport {
  width: number;
  height: number;
}

export interface InspectionRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface InspectionPoint {
  x: number;
  y: number;
}

const finite = (...values: number[]): boolean => values.every(Number.isFinite);
const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));

function overlaps(a: InspectionRect, b: InspectionRect): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x
    && a.y < b.y + b.height && a.y + a.height > b.y;
}

/** Pan the socket to the nearest point in a margin-safe region not covered by the panel. */
function revealSocket(view: InspectionViewport, panel: InspectionRect | undefined, socket: InspectionPoint, margin: number): InspectionPoint {
  const left = margin;
  const right = Math.max(left, view.width - margin);
  const top = margin;
  const bottom = Math.max(top, view.height - margin);
  if (socket.x >= left && socket.x <= right && socket.y >= top && socket.y <= bottom
    && (!panel || socket.x < panel.x || socket.x > panel.x + panel.width
      || socket.y < panel.y || socket.y > panel.y + panel.height)) return { x: 0, y: 0 };

  if (!panel) {
    return { x: clamp(socket.x, left, right) - socket.x, y: clamp(socket.y, top, bottom) - socket.y };
  }

  const regions = [
    { left, right: Math.min(right, panel.x - margin), top, bottom },
    { left: Math.max(left, panel.x + panel.width + margin), right, top, bottom },
    { left, right, top, bottom: Math.min(bottom, panel.y - margin) },
    { left, right, top: Math.max(top, panel.y + panel.height + margin), bottom }
  ].filter(region => region.left <= region.right && region.top <= region.bottom);

  let destination: InspectionPoint | undefined;
  let nearestDistance = Infinity;
  let largestArea = -1;
  for (const region of regions) {
    const candidate = {
      x: clamp(socket.x, region.left, region.right),
      y: clamp(socket.y, region.top, region.bottom)
    };
    const distance = (candidate.x - socket.x) ** 2 + (candidate.y - socket.y) ** 2;
    const area = (region.right - region.left) * (region.bottom - region.top);
    if (distance < nearestDistance || (distance === nearestDistance && area > largestArea)) {
      destination = candidate;
      nearestDistance = distance;
      largestArea = area;
    }
  }

  // A panel covering the entire drawable viewport leaves no possible visible
  // point. Keep the result finite and bounded in that degenerate case.
  destination ??= { x: clamp(view.width / 2, left, right), y: clamp(view.height / 2, top, bottom) };
  return { x: destination.x - socket.x, y: destination.y - socket.y };
}

/**
 * Return a screen-space camera translation that reveals an inspected card.
 * The viewport and all supplied geometry are CSS-pixel coordinates; scale is
 * deliberately not involved so callers can apply the result as a pan only.
 */
export function inspectionPan(
  view: InspectionViewport,
  panel: InspectionRect | undefined,
  card: InspectionRect,
  socket: InspectionPoint
): InspectionPoint {
  if (!finite(view.width, view.height, card.x, card.y, card.width, card.height, socket.x, socket.y)
    || (panel && !finite(panel.x, panel.y, panel.width, panel.height))
    || view.width <= 0 || view.height <= 0 || card.width < 0 || card.height < 0
    || (panel && (panel.width < 0 || panel.height < 0))) return { x: 0, y: 0 };

  const margin = Math.min(24, Math.max(8, Math.min(view.width, view.height) * 0.04));
  const usableWidth = view.width - margin * 2;
  const usableHeight = view.height - margin * 2;

  // When the whole card cannot fit, keep the socket—the useful focal point—
  // reachable instead of trying to make an impossible rectangle fit.
  if (card.width > usableWidth || card.height > usableHeight) {
    return revealSocket(view, panel, socket, margin);
  }

  let dx = card.x < margin ? margin - card.x : card.x + card.width > view.width - margin ? view.width - margin - card.x - card.width : 0;
  let dy = card.y < margin ? margin - card.y : card.y + card.height > view.height - margin ? view.height - margin - card.y - card.height : 0;
  const movedCard = { ...card, x: card.x + dx, y: card.y + dy };

  if (!panel || !overlaps(movedCard, panel)) return { x: dx, y: dy };

  const isBottomSheet = panel.width >= view.width * 0.6 && panel.y >= view.height * 0.5;
  const preferredAxis = isBottomSheet ? 'y' : 'x';
  const candidates: InspectionPoint[] = isBottomSheet
    ? [
      { x: 0, y: panel.y - margin - (movedCard.y + movedCard.height) },
      { x: 0, y: panel.y + panel.height + margin - movedCard.y },
      { x: panel.x - margin - (movedCard.x + movedCard.width), y: 0 },
      { x: panel.x + panel.width + margin - movedCard.x, y: 0 }
    ]
    : [
      { x: panel.x - margin - (movedCard.x + movedCard.width), y: 0 },
      { x: panel.x + panel.width + margin - movedCard.x, y: 0 },
      { x: 0, y: panel.y - margin - (movedCard.y + movedCard.height) },
      { x: 0, y: panel.y + panel.height + margin - movedCard.y }
    ];

  const valid: Array<{ delta: InspectionPoint; preferred: boolean }> = [];
  for (const delta of candidates) {
    const candidate = { ...movedCard, x: movedCard.x + delta.x, y: movedCard.y + delta.y };
    if (overlaps(candidate, panel)) continue;
    if (candidate.x < margin || candidate.y < margin
      || candidate.x + candidate.width > view.width - margin
      || candidate.y + candidate.height > view.height - margin) continue;
    valid.push({ delta, preferred: preferredAxis === 'x' ? delta.x !== 0 : delta.y !== 0 });
  }

  if (!valid.length) {
    // A panel can leave less room than the card needs. Preserve access to the
    // socket rather than returning a pan that hides the card completely.
    return revealSocket(view, panel, socket, margin);
  }

  valid.sort((a, b) => {
    const distance = Math.hypot(a.delta.x, a.delta.y) - Math.hypot(b.delta.x, b.delta.y);
    return Math.abs(distance) > 0.001 ? distance : Number(b.preferred) - Number(a.preferred);
  });
  const chosen = valid[0]!.delta;
  dx += chosen.x;
  dy += chosen.y;
  return finite(dx, dy) ? { x: dx, y: dy } : { x: 0, y: 0 };
}
