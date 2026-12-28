import { describe, expect, it, vi } from 'vitest';
import { renderRemovalReview, renderSavedSelection } from '../src/experiments/konva-canvas/selection-renderer';
import '../src/components/nodel-collapse';

vi.mock('konva', () => ({ default: { Rect: class {} } }));

describe('saved selection rendering', () => {
  it('renders a compact-safe accessible name, visibility, and disabled explanation', () => {
    const button = document.createElement('button');
    const shell = document.createElement('div');
    shell.className = 'experiment-shell';
    const message = document.createElement('p');
    message.dataset.selectionBlocker = '';
    shell.append(button, message);
    button.innerHTML = '<span class="canvas-tool-label"></span>';
    renderSavedSelection(button, 3, 'Wait for discovery to finish.', true);
    expect(button.hidden).toBe(false);
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('aria-label')).toBe('Remove from saved map (3)');
    expect(button.title).toBe('Wait for discovery to finish.');
    expect(message.hidden).toBe(false);
    expect(message.textContent).toBe(button.title);
    expect(button.getAttribute('aria-description')).toBe(button.title);
    expect(button.getAttribute('data-hint')).toBe(button.title);
    expect(button.querySelector('.canvas-tool-label')?.textContent).toBe('Remove (3)');
    expect(button.querySelector('.canvas-tool-count')?.textContent).toBe('3');

    renderSavedSelection(button, 0, '', false);
    expect(message.hidden).toBe(true);
    expect(button.hidden).toBe(true);
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('aria-label')).toBe('Remove from saved map (0)');
    expect(button.hasAttribute('title')).toBe(false);
    expect(button.hasAttribute('aria-description')).toBe(false);
    expect(button.hasAttribute('data-hint')).toBe(false);
  });

  it('uses safe text for a single-card review and includes local-only consequences', () => {
    const body = document.createElement('div');
    const title = renderRemovalReview(body, ['<img src=x onerror=alert(1)>'], 1, 2);
    expect(title).toBe('Remove 1 saved card?');
    expect(body.querySelector('h2')?.textContent).toBe(title);
    expect(body.querySelector('.remembered-removal-review-name')?.textContent).toBe('<img src=x onerror=alert(1)>');
    expect(body.querySelector('nodel-collapse')).toBeNull();
    expect(body.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(body.querySelector('img')).toBeNull();
    expect(body.textContent).toContain('does not delete the Nodel node');
    expect(body.textContent).toContain('1 card could not be verified');
    expect(body.textContent).toContain('2 live or referenced cards will be kept');
  });

  it('shows up to three names immediately as safe text and discloses four or more', () => {
    const body = document.createElement('div');
    const names = ['<img src=x onerror=alert(1)>', 'Node 2'];
    renderRemovalReview(body, names, 0, 0);
    expect(body.querySelector('.remembered-removal-review-name')?.textContent).toBe(names.join(', '));
    expect(body.querySelector('img')).toBeNull();
    expect(body.querySelector('nodel-collapse')).toBeNull();

    renderRemovalReview(body, ['One', 'Two', 'Three'], 0, 0);
    expect(body.querySelector('.remembered-removal-review-name')?.textContent).toBe('One, Two, Three');
    expect(body.querySelector('nodel-collapse')).toBeNull();

    renderRemovalReview(body, ['One', 'Two', 'Three', 'Four'], 0, 0);
    expect(body.querySelector('.remembered-removal-review-name')).toBeNull();
    expect(body.querySelector('nodel-collapse')?.textContent).toContain('Four');
  });

  it('bounds expanded name rendering for large reviews', () => {
    const body = document.createElement('div');
    const names = Array.from({ length: 75 }, (_, index) => `Node ${index + 1}`);
    expect(renderRemovalReview(body, names, 0, 0)).toBe('Remove 75 saved cards?');
    expect(body.querySelectorAll('nodel-collapse li')).toHaveLength(40);
    expect(body.querySelector('.remembered-removal-review-name')).toBeNull();
    expect(body.querySelector('nodel-collapse')?.getAttribute('label')).toBe('Review saved card names (75)');
    expect(body.querySelector('nodel-collapse')?.textContent).toContain('35 more names not shown.');
  });
});
