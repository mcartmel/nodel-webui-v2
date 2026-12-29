import { expect, type Page } from '@playwright/test';
import type { Stage } from 'konva/lib/Stage.js';

// Opt in per spec so legacy browser fixtures retain their own scene types.
export type KonvaWindow = typeof globalThis.window & { Konva?: { stages: Stage[] } };

export const readablePortsEnabled = process.env.VITE_KONVA_READABLE !== '0';
export const sceneCanvasCount = 4; // wires, trace ink, cards and host/area overlays

/** Only opt in for assertions about legacy artwork, not ordinary interaction. */
export async function showFullArtwork(page: Page): Promise<void> {
  if (!readablePortsEnabled) return;
  const view = page.getByRole('button', { name: 'View', exact: true });
  await view.click();
  await page.locator('[data-wire-visibility-choice][value="all"]').check();
  await page.locator('[data-wire-fade]').uncheck();
  await page.locator('[data-node-detail-choice]').uncheck();
  await page.keyboard.press('Escape');
  await expect(view).toHaveAttribute('aria-expanded', 'false');
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}
