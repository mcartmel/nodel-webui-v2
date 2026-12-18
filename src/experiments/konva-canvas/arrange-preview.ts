import type { LayoutProposal, LayoutReplayCard } from './layout-proposal';

function bounds(cards: ReadonlyMap<string, LayoutReplayCard>) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const card of cards.values()) {
    left = Math.min(left, card.x); top = Math.min(top, card.y);
    right = Math.max(right, card.x + card.width); bottom = Math.max(bottom, card.y + card.height);
  }
  return { left, top, width: right - left, height: bottom - top };
}

export function renderArrangePreview(review: HTMLElement, proposal: LayoutProposal): void {
  const { before, after } = proposal.replay;
  const sizes = [bounds(before), bounds(after)];
  const canvases = review.querySelectorAll('canvas');
  const scale = Math.min((canvases[0]!.width - 16) / Math.max(...sizes.map(size => size.width)),
    (canvases[0]!.height - 16) / Math.max(...sizes.map(size => size.height)));
  for (const [index, cards] of [before, after].entries()) {
    const canvas = canvases[index]!;
    const context = canvas.getContext('2d');
    const { left, top, width, height } = sizes[index]!;
    const measure = review.querySelector(index ? '[data-arrange-after-size]' : '[data-arrange-before-size]');
    if (measure) measure.textContent = `${Math.round(width)} × ${Math.round(height)} layout units`;
    if (!context) continue;
    const x = (canvas.width - width * scale) / 2, y = (canvas.height - height * scale) / 2;
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = getComputedStyle(canvas).color;
    context.globalAlpha = 0.65;
    for (const card of cards.values()) context.fillRect(x + (card.x - left) * scale, y + (card.y - top) * scale,
      Math.max(1, card.width * scale), Math.max(1, card.height * scale));
    context.globalAlpha = 1;
    context.strokeStyle = context.fillStyle;
    for (const card of cards.values()) if (card.pinned) {
      const px = x + (card.x - left) * scale, py = y + (card.y - top) * scale;
      context.strokeRect(px - 2, py - 2, 5, 5);
    }
  }
  const summary = review.querySelector('[data-arrange-summary]');
  const label = (policy: string) => policy[0]!.toUpperCase() + policy.slice(1);
  const effective = proposal.effectivePolicy === proposal.policy ? '' : ` (${label(proposal.effectivePolicy)} result)`;
  const quality = (value: LayoutProposal['currentQuality']) => value && `crossings ${value.crossings}, span ${Math.round(value.span)}`;
  const comparison = proposal.currentQuality && proposal.proposedQuality
    ? ` Quality — Current: ${quality(proposal.currentQuality)}. Proposed: ${quality(proposal.proposedQuality)}.` : '';
  if (summary) summary.textContent = `${label(proposal.policy)} layout${effective}: ${proposal.moved} moved, ${proposal.resized} resized, ${proposal.pinned} pinned.` +
    `${comparison} Outlined markers indicate pins.`;
  const miniatures = review.querySelector<HTMLElement>('[data-arrange-miniatures]');
  if (miniatures) miniatures.hidden = false;
}
