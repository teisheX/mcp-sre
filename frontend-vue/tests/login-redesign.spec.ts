import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { compareSceneImages } from './helpers/scene-image';
import { writeFile } from 'node:fs/promises';

type Metrics = {
  privacyComplete: boolean;
  privacyElapsedMs: number;
  privacyProgress: number;
  privacyDurationMs: number;
  captureAck: number;
  gazeX: number;
  gazeY: number;
  frames: number;
  time: number;
  closure: number;
  frozen: boolean;
  reduced: boolean;
  scheduled: number;
  width: number;
  height: number;
  software: boolean;
  renderer: string;
  fps: number;
  particles: number;
  drawSubmitMs: number;
  gpuMs: number[];
};
async function metrics(page: Page): Promise<Metrics> {
  return JSON.parse((await page.locator('.observation-eye').getAttribute('data-eye-metrics'))!);
}
async function command(page: Page, action: 'freeze' | 'resume', time?: number) {
  return page.locator('.observation-eye').evaluate(
    (host, detail) => {
      if (detail.action === 'resume') {
        host.dispatchEvent(new CustomEvent('mcp-eye-capture', { detail }));
        return 0;
      }
      // A frozen capture is immutable. Release it explicitly before requesting a new one.
      if (JSON.parse(host.getAttribute('data-eye-metrics') ?? '{}').frozen)
        host.dispatchEvent(new CustomEvent('mcp-eye-capture', { detail: { action: 'resume' } }));
      const id = Number(host.getAttribute('data-capture-sequence') ?? '0') + 1;
      host.setAttribute('data-capture-sequence', String(id));
      let acknowledged = false;
      const ack = (event: Event) => {
        if ((event as CustomEvent<{ id: number }>).detail.id === id) acknowledged = true;
      };
      host.addEventListener('mcp-eye-captured', ack);
      try {
        host.dispatchEvent(new CustomEvent('mcp-eye-capture', { detail: { ...detail, id } }));
      } finally {
        host.removeEventListener('mcp-eye-captured', ack);
      }
      if (!acknowledged) throw new Error('WebGL did not acknowledge the completed capture frame');
      return id;
    },
    { action, time },
  );
}
function fingerprint(state: Metrics) {
  return {
    captureAck: state.captureAck,
    frames: state.frames,
    time: state.time,
    closure: state.closure,
    gazeX: state.gazeX,
    gazeY: state.gazeY,
    width: state.width,
    height: state.height,
    frozen: state.frozen,
    scheduled: state.scheduled,
  };
}
async function sceneShot(page: Page, path?: string) {
  const clip = await page.locator('.observation-eye').evaluate((host) => {
    const r = host.getBoundingClientRect();
    const x = Math.max(0, r.left),
      y = Math.max(0, r.top);
    return {
      x: Math.ceil(x),
      y: Math.ceil(y),
      width: Math.floor(Math.min(innerWidth, r.right) - Math.ceil(x)),
      height: Math.floor(Math.min(innerHeight, r.bottom) - Math.ceil(y)),
    };
  });
  expect(clip.width).toBeGreaterThan(0);
  expect(clip.height).toBeGreaterThan(0);
  return page.screenshot({ path, clip, animations: 'disabled', caret: 'hide', scale: 'css' });
}
async function visualDifference(info: TestInfo, name: string, a: Buffer, b: Buffer) {
  // Up to 3/255 per channel for raster rounding; zero pixels may exceed that tolerance.
  // Exact renderer metrics independently forbid any time/frame/state progression.
  const result = compareSceneImages(a, b, 3);
  await writeFile(info.outputPath(name + '-diff.png'), result.diff);
  const { diff: _diff, ...summary } = result;
  void _diff;
  await info.attach(name + '-pixels.json', {
    body: JSON.stringify(summary, null, 2),
    contentType: 'application/json',
  });
  return result;
}
async function ready(page: Page) {
  await page.goto('/login');
  await expect(page.locator('.observation-eye')).toHaveAttribute('data-scene', 'webgl');
  await expect.poll(async () => (await metrics(page)).frames).toBeGreaterThan(0);
  await expect(page.getByRole('heading', { name: 'Bem-vindo de volta.' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}
async function frozenShot(page: Page, info: TestInfo, name: string, knownTime?: number) {
  return test.step('capture ' + name, async () => {
    // Disabling CSS animations does NOT pause WebGL. Explicitly cancel its RAF first.
    const id = await command(page, 'freeze', knownTime);
    const state = await metrics(page);
    expect(state.captureAck).toBe(id);
    expect(state.frozen).toBe(true);
    expect(state.scheduled).toBe(0);
    await page.screenshot({
      path: info.outputPath(name),
      fullPage: true,
      animations: 'disabled',
      caret: 'hide',
    });
    expect(fingerprint(await metrics(page))).toEqual(fingerprint(state));
    const image = await sceneShot(page, info.outputPath(name.replace('.png', '.scene.png')));
    expect(fingerprint(await metrics(page))).toEqual(fingerprint(state));
    await expect(page.locator('.observation-eye')).toHaveAttribute('data-scene', 'webgl');
    return image;
  });
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    (window as Window & { __MCP_EYE_CAPTURE__?: boolean }).__MCP_EYE_CAPTURE__ = true;
  });
});

test('real WebGL animation, cursor, privacy closure and renderer profile', async ({
  page,
  browser,
}, info) => {
  const failures: string[] = [];
  page.on('pageerror', (e) => failures.push(e.message));
  await ready(page);
  const pageCDP = await page.context().newCDPSession(page);
  await pageCDP.send('Performance.enable');
  const browserCDP = await browser.newBrowserCDPSession();
  const before = await browserCDP.send('SystemInfo.getProcessInfo');
  const taskBefore = await pageCDP.send('Performance.getMetrics');
  const started = Date.now();
  const initial = await metrics(page);
  await test.step('measure live frames and process CPU for two seconds', async () => {
    await page.mouse.move(100, 300);
    await page.waitForTimeout(2000);
    expect((await metrics(page)).frames).toBeGreaterThan(initial.frames + 1);
    expect((await metrics(page)).time).toBeGreaterThan(initial.time);
  });
  const after = await browserCDP.send('SystemInfo.getProcessInfo');
  const taskAfter = await pageCDP.send('Performance.getMetrics');
  const elapsed = (Date.now() - started) / 1000;
  const processes = after.processInfo.map((p) => {
    const old = before.processInfo.find((q) => q.id === p.id);
    return {
      type: p.type,
      pid: p.id,
      cpuSeconds: old ? p.cpuTime - old.cpuTime : null,
      cpuPercentOfOneCore: old ? ((p.cpuTime - old.cpuTime) / elapsed) * 100 : null,
    };
  });
  const measured = await metrics(page);
  await info.attach('renderer-and-cpu.json', {
    body: JSON.stringify(
      {
        elapsed,
        processes,
        before: taskBefore.metrics,
        after: taskAfter.metrics,
        sceneBefore: initial,
        scene: measured,
        observedFramesPerSecond: (measured.frames - initial.frames) / elapsed,
      },
      null,
      2,
    ),
    contentType: 'application/json',
  });
  const first = await frozenShot(page, info, 'animation-frame-a.png');
  await command(page, 'resume');
  const resumed = await metrics(page);
  await expect.poll(async () => (await metrics(page)).frames).toBeGreaterThan(resumed.frames + 2);
  await page.waitForTimeout(700);
  const second = await frozenShot(page, info, 'animation-frame-b.png');
  expect((await visualDifference(info, 'live-animation', first, second)).changedPixels).toBeGreaterThan(0);
  await command(page, 'resume');
  await test.step('close eye under real animation when password receives focus', async () => {
    await page.getByLabel('E-mail ou usuário').fill('fixture-only');
    await page.keyboard.press('Tab');
    await expect(page.getByLabel('Senha', { exact: true })).toBeFocused();
    await expect(page.getByText('Olhar em pausa')).toBeVisible();
    // Prove the live interpolation settled BEFORE freezing for capture.
    await expect
      .poll(async () => {
        const state = await metrics(page);
        return state.closure < 0.09 && state.privacyComplete;
      })
      .toBe(true);
    const finalPrivacy = await metrics(page);
    expect(finalPrivacy.closure).toBe(0.065);
    expect(finalPrivacy.privacyProgress).toBe(1);
    expect(finalPrivacy.privacyDurationMs).toBe(700);
    expect(finalPrivacy.privacyElapsedMs).toBeGreaterThanOrEqual(700);
    await info.attach('privacy-final-state.json', {
      body: JSON.stringify(finalPrivacy, null, 2),
      contentType: 'application/json',
    });
    expect((await metrics(page)).frozen).toBe(false);
    const closed = await frozenShot(page, info, 'privacy-live.png');
    expect((await visualDifference(info, 'live-privacy', second, closed)).changedPixels).toBeGreaterThan(0);
  });
  await command(page, 'resume');
  await page.getByLabel('E-mail ou usuário').focus();
  await expect
    .poll(async () => {
      const state = await metrics(page);
      return state.closure > 0.95 && state.privacyComplete;
    })
    .toBe(true);
  expect((await metrics(page)).closure).toBe(1);
  expect((await metrics(page)).scheduled).toBe(1);
  await command(page, 'freeze', 12);
  expect(failures).toEqual([]);
  await pageCDP.detach();
  await browserCDP.detach();
});

test('deterministic form states, keyboard, reduced motion and WebGL fallback', async ({ page }, info) => {
  const failures: string[] = [];
  page.on('pageerror', (e) => failures.push(e.message));
  let release: (() => void) | undefined;
  await page.route('**/api/**', async (route) => {
    if (route.request().url().endsWith('/auth/login')) {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      await route.fulfill({ status: 403, json: { error: 'Permissão insuficiente' } });
    } else await route.fulfill({ status: 503, json: { error: 'Fixture isolada' } });
  });
  await ready(page);
  await frozenShot(page, info, 'login.png', 12);
  await test.step('keyboard, privacy, reveal and pending authentication', async () => {
    await page.getByLabel('E-mail ou usuário').fill('fixture-only');
    await page.keyboard.press('Tab');
    await expect(page.getByLabel('Senha', { exact: true })).toBeFocused();
    await expect(page.getByText('Olhar em pausa')).toBeVisible();
    await page.getByLabel('Senha', { exact: true }).fill('synthetic-only');
    await frozenShot(page, info, 'privacy.png', 12);
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Mostrar senha' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByLabel('Senha', { exact: true })).toHaveAttribute('type', 'text');
    await page.getByRole('button', { name: 'Entrar no workspace' }).click();
    await expect(page.getByRole('button', { name: 'Validando acesso…' })).toBeDisabled();
    await expect(page.getByLabel('E-mail ou usuário')).toBeDisabled();
    await frozenShot(page, info, 'waiting.png', 12);
  });
  await test.step('keep permission failure visible and allow retry', async () => {
    await expect.poll(() => !!release).toBe(true);
    release!();
    await expect(page.getByRole('alert')).toHaveText('Permissão insuficiente');
    await expect(page.getByLabel('Senha', { exact: true })).toHaveValue('');
    await expect(page.getByRole('button', { name: 'Entrar no workspace' })).toBeEnabled();
    await frozenShot(page, info, 'permission-error.png', 12);
    await page.getByRole('button', { name: /Ativar tema/ }).click();
    await frozenShot(page, info, 'alternate-theme.png', 12);
  });
  await test.step('reduced motion has no RAF and ignores the cursor', async () => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.reload();
    await expect(page.locator('.observation-eye')).toHaveAttribute('data-scene', 'webgl');
    await expect.poll(async () => (await metrics(page)).frames).toBeGreaterThan(0);
    // Keep the viewport fixed while comparing the scene; fullPage can resize mobile emulation.
    const environment = () =>
      page.evaluate(() => ({
        viewport: { width: innerWidth, height: innerHeight },
        scroll: { x: scrollX, y: scrollY },
        focus: document.activeElement?.tagName,
        focusId: document.activeElement?.id,
        scene: document.querySelector('.observation-eye')?.getBoundingClientRect().toJSON(),
      }));
    const beforeEnvironment = await environment();
    const a = await sceneShot(page, info.outputPath('reduced-motion-a.scene.png'));
    const state = await metrics(page);
    expect(state.reduced).toBe(true);
    expect(state.frozen).toBe(false);
    expect(state.scheduled).toBe(0);
    await page.mouse.move(10, 10);
    await page.waitForTimeout(500);
    const b = await sceneShot(page, info.outputPath('reduced-motion-b.scene.png'));
    expect(fingerprint(await metrics(page))).toEqual(fingerprint(state));
    expect((await visualDifference(info, 'reduced-motion', a, b)).changedPixels).toBe(0);
    const afterEnvironment = await environment();
    expect(afterEnvironment.scene).toEqual(beforeEnvironment.scene);
    expect(afterEnvironment.viewport).toEqual(beforeEnvironment.viewport);
    await info.attach('reduced-motion-environment.json', {
      body: JSON.stringify(
        {
          before: beforeEnvironment,
          after: afterEnvironment,
          sceneBefore: state,
          sceneAfter: await metrics(page),
        },
        null,
        2,
      ),
      contentType: 'application/json',
    });
    await page.screenshot({
      path: info.outputPath('reduced-motion-page-a.png'),
      fullPage: true,
      animations: 'disabled',
      caret: 'hide',
    });
    await page.screenshot({
      path: info.outputPath('reduced-motion-page-b.png'),
      fullPage: true,
      animations: 'disabled',
      caret: 'hide',
    });
  });
  await test.step('fallback keeps the form usable without WebGL', async () => {
    await page.addInitScript(() => {
      const original = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (
        this: HTMLCanvasElement,
        ...args: Parameters<typeof original>
      ) {
        if (String(args[0]).startsWith('webgl')) return null;
        return original.apply(this, args);
      } as typeof original;
    });
    await page.reload();
    await expect(page.locator('.observation-eye')).toHaveAttribute('data-scene', 'fallback');
    await expect(page.getByLabel('Senha', { exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath('fallback.png'), fullPage: true, animations: 'disabled' });
  });
  expect(failures).toEqual([]);
});
