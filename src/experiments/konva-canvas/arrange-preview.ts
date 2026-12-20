import type { LayoutProposal, LayoutReplayCard } from './layout-proposal';
import './arrange-preview.css';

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
  const summary = review.querySelector<HTMLElement>('[data-arrange-summary]');
  if (summary) {
    summary.replaceChildren();
    const doc = review.ownerDocument;
    const stat = (name: string, value: string, comparison = false) => {
      const term = doc.createElement('dt');
      const detail = doc.createElement('dd');
      term.textContent = name;
      detail.textContent = value;
      if (comparison) {
        term.className = 'arrange-comparison-label';
        detail.className = 'arrange-comparison-value';
      } else {
        term.className = 'arrange-count-label';
        detail.className = 'arrange-count-value';
      }
      summary.append(term, detail);
    };
    stat('Moved', String(proposal.moved));
    stat('Resized', String(proposal.resized));
    stat('Pinned', String(proposal.pinned));
    const proposedLabel = review.querySelector<HTMLElement>('[data-arrange-proposed-label]');
    if (proposedLabel) proposedLabel.textContent = proposal.effectivePolicy === proposal.policy
      ? 'Proposed' : `Proposed · ${proposal.effectivePolicy}`;
    stat('Footprint', `${Math.round(sizes[0]!.width)} × ${Math.round(sizes[0]!.height)} → ${Math.round(sizes[1]!.width)} × ${Math.round(sizes[1]!.height)}`, true);
    if (proposal.currentQuality && proposal.proposedQuality) {
      stat('Crossings', `${proposal.currentQuality.crossings} → ${proposal.proposedQuality.crossings}`, true);
      stat('Connection span', `${Math.round(proposal.currentQuality.span)} → ${Math.round(proposal.proposedQuality.span)}`, true);
    }
  }
  const miniatures = review.querySelector<HTMLElement>('[data-arrange-miniatures]');
  if (miniatures) miniatures.hidden = false;
}
