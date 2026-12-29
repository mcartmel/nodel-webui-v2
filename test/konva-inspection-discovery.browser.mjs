// Run with `node test/konva-inspection-discovery.browser.mjs`. All REST is loopback fixture data.
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- browser-only Konva globals and Vite fixture modules */
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';

const server = await createServer({ configFile: 'vite.konva.config.ts', mode: 'konva-preview-test',
  server: { host: '127.0.0.1', port: 0, hmr: false, open: false } });
const path = '/topology-canvas.html';
let browser;
try {
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch();
  const failures = [];
  const scenarios = ['promotion-tap', 'promotion-detail', 'promotion-socket-tap', 'promotion-space', 'retarget', 'retarget-tap', 'retarget-socket',
    'retarget-socket-tap', 'retarget-space', 'unset', 'close', 'newer', 'live-only'];
  for (const requested of process.argv.slice(2)) assert.ok(scenarios.includes(requested), `Unknown scenario: ${requested}`);
  for (const scenario of scenarios.filter(name => process.argv.length === 2 || process.argv.slice(2).includes(name))) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1024 }, deviceScaleFactor: 1 });
    page.setDefaultTimeout(4500);
    const inventory = Promise.withResolvers(), owner = Promise.withResolvers(), late = Promise.withResolvers();
    const errors = [];
    const remembered = scenario !== 'live-only';
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) { errors.push(`Unexpected origin ${url.origin}`); return route.abort(); }
      if (url.pathname === '/inspection-fixture') return route.fulfill({ contentType: 'text/html', body: '<title>Inspection fixture</title>' });
      if (url.pathname === '/REST') {
        await inventory.promise;
        return route.fulfill({ json: { nodes: { Owner: {}, Peer: {}, Next: {}, Late: {} } } });
      }
      if (url.pathname === '/REST/nodeURLs') return route.fulfill({ json: [] });
      if (url.pathname === '/nodes/Owner/REST/remote/schema' || url.pathname === '/nodes/Late/REST/remote/schema') return route.fulfill({ status: 404 });
      if (url.pathname === '/nodes/Owner/REST/remoteActions') return route.fulfill({ json: {} });
      if (url.pathname === '/nodes/Owner/REST/remote') {
        await owner.promise;
        const power = scenario.startsWith('retarget') ? { node: 'Next', action: 'Start' } : { node: 'Peer', action: 'On' };
        return route.fulfill({ json: { actions: scenario === 'unset' ? {} : { Power: power }, events: {} } });
      }
      if (url.pathname === '/nodes/Late/REST/remote') {
        await late.promise;
        return route.fulfill({ json: { actions: { Added: { node: 'Next', action: 'Receive' } }, events: {} } });
      }
      if (/^\/nodes\/(Peer|Next)\/REST\/remote$/.test(url.pathname)) return route.fulfill({ json: { actions: {}, events: {} } });
      if (/\/REST(?:\/|$)/i.test(url.pathname)) { errors.push(`Unexpected REST ${url.pathname}`); return route.abort(); }
      return route.continue();
    });
    try {
      if (remembered) {
        await page.goto(`${origin}/inspection-fixture`);
        const seeded = await page.evaluate(async pathname => {
          const base = '/src/experiments/konva-canvas/remembered-map-';
          const { rememberedMapScope, assignmentKey } = await import(`${base}model.ts`);
          const { RememberedMapStore } = await import(`${base}store.ts`);
          const { createIndexedDbRememberedAdapter } = await import(`${base}adapter.ts`);
          const store = new RememberedMapStore(rememberedMapScope(pathname), createIndexedDbRememberedAdapter());
          const cards = ['Owner', 'Peer', 'Next'].map(name => ({ key: `simple:${name.toLowerCase()}`, name, lastSeenAt: 1700000000000 }));
          const wire = { ownerKey: cards[0].key, kind: 'action', alias: 'Power', targetKey: cards[1].key, endpoint: 'On' };
          const { revision } = await store.read();
          return store.commit(revision, { cards: new Map(cards.map(card => [card.key, card])),
            positions: new Map(cards.map((card, i) => [card.key, { x: 40 + (i % 2) * 390, y: 85 + Math.floor(i / 2) * 220, pinned: true }])),
            camera: { cx: 490, cy: 390, scale: .9 }, assignments: new Map([[assignmentKey(wire), wire]]) });
        }, path);
        assert.equal(seeded.status, 'committed');
      } else inventory.resolve();
      await page.goto(`${origin}${path}?source=local&previewMs=0&rememberedMap=${remembered ? 'on' : 'off'}`);
      const summary = page.locator('[data-fixture-summary]');
      const panel = page.locator('#topology-binding-chooser');
      const nodeName = panel.locator('.canvas-binding-node-name');
      const details = panel.getByRole('heading', { name: 'Binding details', exact: true }).or(panel.getByText('Exact binding', { exact: true }));
      const cardPoint = name => page.waitForFunction(name => {
        const stage = window.Konva?.stages[0];
        const card = stage?.find('.topology-card').find(group => group.find('Text').some(text => text.text() === name));
        if (!card) return;
        const rect = stage.getContent().getBoundingClientRect();
        const p = card.getAbsoluteTransform().point({ x: 85, y: 48 });
        if (stage.getIntersection(p)?.findAncestor('.topology-card') === card) return { x: rect.left + p.x, y: rect.top + p.y };
      }, name, { timeout: 3200 }).then(handle => handle.jsonValue());
      const clickCard = async name => { const p = await cardPoint(name); await page.mouse.click(p.x, p.y); };
      const ownerSocketPoint = () => page.waitForFunction(() => {
        const stage = window.Konva?.stages[0];
        const card = stage?.find('.topology-card').find(group => group.find('Text').some(text => text.text() === 'Owner'));
        const socket = card?.find('Circle').find(shape => shape.getAttr('portId'));
        if (!socket) return;
        const rect = stage.getContent().getBoundingClientRect();
        const { x, y } = socket.getAbsolutePosition();
        const client = { x: rect.left + x - 2, y: rect.top + y };
        if (stage.getIntersection({ x: x - 2, y })?.findAncestor('.topology-card') === card &&
            stage.getContent().contains(document.elementFromPoint(client.x, client.y))) return client;
      }, undefined, { timeout: 3200 }).then(handle => handle.jsonValue());
      const wirePoint = alias => page.waitForFunction(alias => {
        const stage = window.Konva?.stages[0];
        const wire = stage?.find('.topology-wire').find(shape => shape.getAttr('bindingAlias') === alias);
        if (!wire) return;
        const rect = stage.getContent().getBoundingClientRect();
        const points = [];
        let x, y;
        const context = new Proxy({ moveTo(nx, ny) { x = nx; y = ny; }, lineTo(nx, ny) {
          points.push({ x: (x + nx) / 2, y: (y + ny) / 2 }); x = nx; y = ny;
        }, bezierCurveTo(bx, by, cx, cy, dx, dy) {
          points.unshift({ x: (x + 3 * bx + 3 * cx + dx) / 8, y: (y + 3 * by + 3 * cy + dy) / 8 }); x = dx; y = dy;
        } }, { get: (target, key) => target[key] ?? (() => {}) });
        wire.getHitFunc().call(wire, context, wire);
        for (const p of points) {
          const hit = stage.getAbsoluteTransform().point(p);
          const client = { x: rect.left + hit.x, y: rect.top + hit.y };
          if (stage.getIntersection(hit) === wire && stage.getContent().contains(document.elementFromPoint(client.x, client.y))) return client;
        }
      }, alias, { timeout: 3200 }).then(handle => handle.jsonValue());
      const trace = () => page.evaluate(() => {
        const canvas = window.Konva.stages[0].findOne('.trace-ink').getNativeCanvasElement();
        return new Uint32Array(canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data.buffer).some(Boolean);
      });
      const camera = () => page.evaluate(() => {
        const stage = window.Konva.stages[0];
        return [stage.x(), stage.y(), stage.scaleX()];
      });
      const marker = name => page.evaluate(name => {
        const stage = window.Konva.stages[0], layer = stage.findOne('.cards');
        const card = stage.find('.topology-card').find(group => group.find('Text').some(text => text.text() === name));
        const canvas = layer.getNativeCanvasElement(), ink = canvas.getContext('2d');
        const start = card.getAbsolutePosition(), ratio = canvas.width / stage.width();
        const sample = (x, y) => [...ink.getImageData(Math.round((start.x + x) * ratio), Math.round((start.y + y) * ratio), 1, 1).data];
        return { header: sample(3, 16), inset: sample(8, 16), edge: sample(0, 40) };
      }, name);
      const painted = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      if (!remembered) {
        await page.locator('[data-canvas-tool="select"]').click();
        await clickCard('Owner');
        await expect(nodeName).toBeVisible();
        await expect(nodeName).toHaveText('Owner', { timeout: 1500 });
        await expect(page.locator('.canvas-ports-control')).toHaveCount(0);
        await page.keyboard.down('Shift');
        await clickCard('Peer');
        await page.keyboard.up('Shift');
        await expect(nodeName).toHaveText('Owner');
        owner.resolve();
        await expect(panel.getByRole('button', { name: /Action call.*Power/ })).toBeVisible();
        const p = await wirePoint('Power');
        await page.mouse.move(p.x, p.y); await page.mouse.down();
        late.resolve();
        await wirePoint('Added');
        await page.mouse.up();
        await expect(details).toBeVisible();
        await expect.poll(trace).toBe(true);
      } else {
        await expect(summary).toContainText('1 last-known wires');
        // This case samples paint and keyboard focus before releasing binding
        // reads. Let inventory proceed once its cached starting scene is visible.
        if (scenario === 'promotion-detail') {
          inventory.resolve();
          await expect(summary).toContainText('4 live cards');
          await painted();
        }
        const heldSpace = scenario.endsWith('-space');
        if (heldSpace) {
          await page.locator('[data-canvas-tool="select"]').click();
          await clickCard('Owner');
          await page.keyboard.press(']');
          await expect(page.locator('.canvas-stage')).toHaveAttribute('aria-label', /Port: Power\./);
          await page.keyboard.down('Space');
        } else if (scenario.endsWith('socket-tap')) {
          await clickCard('Owner');
          const p = await ownerSocketPoint();
          await page.mouse.move(p.x, p.y); await page.mouse.down();
        } else if (scenario === 'promotion-tap' || scenario === 'retarget-tap') {
          if (scenario === 'retarget-tap') await clickCard('Owner');
          const p = await wirePoint('Power');
          await page.mouse.move(p.x, p.y); await page.mouse.down();
        } else if (scenario === 'retarget-socket') {
          await clickCard('Owner');
          await page.keyboard.press(']');
          await page.keyboard.press('Space');
          await expect.poll(trace).toBe(true);
        } else {
          const p = await wirePoint('Power');
          const beforeMarker = await marker('Owner');
          const beforePeer = await marker('Peer');
          const beforeNext = await marker('Next');
          await page.mouse.click(p.x, p.y);
          await expect(panel).toContainText('Last-known, unconfirmed');
          await expect.poll(trace).toBe(true);
          if (scenario === 'promotion-detail') {
            await painted();
            const primary = await marker('Owner');
            assert.notDeepEqual(primary.inset, beforeMarker.inset, 'wire-first owner paints a primary header tint');
            assert.deepEqual(primary.header, primary.inset, 'the tint is uniform, with no extra handle at the top left');
            assert.deepEqual((await marker('Peer')).header, beforePeer.header, 'peer does not paint the primary marker');
            assert.notDeepEqual((await marker('Peer')).edge, beforePeer.edge, 'peer paints a secondary outline');
            const quiet = await marker('Next');
            const chroma = rgba => Math.max(...rgba.slice(0, 3)) - Math.min(...rgba.slice(0, 3));
            assert.deepEqual(quiet.header, beforeNext.header, 'unrelated header and label contrast are unchanged');
            assert.equal(quiet.edge[3], beforeNext.edge[3], 'unrelated edge is not faded');
            assert.ok(chroma(quiet.edge) < chroma(beforeNext.edge), 'unrelated edge is subtly desaturated');

            const stage = page.locator('.canvas-stage');
            await expect(stage).toHaveAttribute('aria-label', /^Owner\./);
            await page.keyboard.press('ArrowRight');
            await expect(stage).toHaveAttribute('aria-label', /^(Peer|Next)\./);
            await expect(nodeName).toHaveText('Owner');
            await expect(details).toBeVisible();
            await expect.poll(trace).toBe(true);
          }
          if (scenario === 'close') {
            await panel.getByRole('button', { name: 'Close', exact: true }).click();
            await expect(page.locator('.canvas-stage')).toBeFocused();
            await page.keyboard.press('p');
            await expect(nodeName).toBeVisible();
            await expect(nodeName).toHaveText('Owner');
            await page.keyboard.press('Escape');
            await expect(page.locator('.canvas-stage')).toBeFocused();
            await painted();
            assert.deepEqual(await marker('Next'), beforeNext, 'closing restores the unrelated outline colour');
          }
          if (scenario === 'newer') await clickCard('Next');
        }
        const before = await camera();
        inventory.resolve(); owner.resolve(); late.resolve();
        await expect(summary).toContainText(`${scenario === 'unset' ? 1 : 2} live wires · 0 last-known wires`);
        if (scenario.endsWith('-tap')) await page.mouse.up();
        if (heldSpace) {
          const retargeted = scenario === 'retarget-space';
          await expect(panel.getByRole('button', { name: retargeted ? /Power.*Next.*Start/ : /Power.*Peer.*On/ })).toBeVisible();
          // The focused socket id and the accessible label survive reassignment.
          await expect(page.locator('.canvas-stage')).toHaveAttribute('aria-label', /Port: Power\./);
          assert.equal(await trace(), false, 'Space only traces on release in Select');
          await page.keyboard.up('Space');
          await painted();
          await expect.poll(trace).toBe(!retargeted);
          if (retargeted) {
            await page.keyboard.press('Space');
            await expect.poll(trace).toBe(true);
          }
        } else if (scenario === 'close') await expect(panel).toBeHidden();
        else if (scenario === 'newer') {
          await expect(nodeName).toHaveText('Next');
          await expect(details).toBeHidden();
          await expect.poll(trace).toBe(false);
        } else if (scenario.startsWith('retarget') || scenario === 'unset') {
          await expect(nodeName).toBeVisible({ timeout: 1500 });
          await expect(nodeName).toHaveText('Owner');
          if (!scenario.endsWith('-tap')) await expect(panel).toContainText(/binding (was )?(reassigned|removed)/i);
          await expect(details).toBeHidden();
          await painted();
          await expect.poll(trace).toBe(false);
          if (scenario === 'retarget-socket-tap') {
            const fresh = await ownerSocketPoint();
            await page.mouse.click(fresh.x, fresh.y);
            await expect.poll(trace).toBe(true);
          }
        } else if (scenario === 'promotion-socket-tap') {
          await expect(nodeName).toHaveText('Owner');
          await expect(details).toBeHidden();
          await expect.poll(trace).toBe(true);
        } else {
          await expect(details).toBeVisible({ timeout: 1500 });
          await expect(nodeName).toHaveText('Owner');
          await expect(panel.locator('.canvas-binding-evidence')).toBeHidden();
          await expect(panel.getByRole('button', { name: 'Follow Peer', exact: true })).toBeVisible();
          await expect.poll(trace).toBe(true);
        }
        assert.deepEqual(await camera(), before);
      }
      assert.deepEqual(errors, []);
      process.stdout.write(`${scenario}: passed\n`);
    } catch (error) {
      failures.push(new Error(scenario, { cause: error }));
      process.stderr.write(`${scenario}: failed${errors.length ? ` (${errors.join('; ')})` : ''}\n`);
    }
    finally { inventory.resolve(); owner.resolve(); late.resolve(); await page.close(); }
  }
  if (failures.length) throw new AggregateError(failures, 'Inspection discovery regressions');
} finally {
  await browser?.close();
  await server.close();
}
