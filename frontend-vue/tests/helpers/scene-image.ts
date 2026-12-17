import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { Buffer } from 'node:buffer';
type Pixels = { width: number; height: number; data: Buffer };
// Use the PNG codec already shipped with the pinned Playwright version. No new dependency.
const require = createRequire(import.meta.url);
const { PNG } = require(
  join(dirname(require.resolve('playwright-core/package.json')), 'lib/utilsBundle.js'),
) as {
  PNG: { sync: { read: (data: Buffer) => Pixels; write: (image: Pixels) => Buffer } };
};
export function compareSceneImages(first: Buffer, second: Buffer, channelTolerance = 3) {
  const a = PNG.sync.read(first),
    b = PNG.sync.read(second);
  if (a.width !== b.width || a.height !== b.height)
    throw new Error(`Scene dimensions changed: ${a.width}x${a.height} → ${b.width}x${b.height}`);
  const diff = { width: a.width, height: a.height, data: Buffer.alloc(a.data.length) };
  let changedPixels = 0,
    maximumChannelDelta = 0;
  const bounds = { left: a.width, top: a.height, right: -1, bottom: -1 };
  for (let i = 0; i < a.data.length; i += 4) {
    let delta = 0;
    for (let c = 0; c < 4; c++) delta = Math.max(delta, Math.abs(a.data[i + c] - b.data[i + c]));
    maximumChannelDelta = Math.max(maximumChannelDelta, delta);
    const changed = delta > channelTolerance;
    if (changed) {
      changedPixels++;
      const x = (i / 4) % a.width,
        y = Math.floor(i / 4 / a.width);
      bounds.left = Math.min(bounds.left, x);
      bounds.top = Math.min(bounds.top, y);
      bounds.right = Math.max(bounds.right, x);
      bounds.bottom = Math.max(bounds.bottom, y);
    }
    diff.data[i] = changed ? 255 : 0;
    diff.data[i + 1] = 0;
    diff.data[i + 2] = changed ? 100 : 0;
    diff.data[i + 3] = 255;
  }
  return {
    changedPixels,
    maximumChannelDelta,
    bounds: changedPixels ? bounds : null,
    width: a.width,
    height: a.height,
    channelTolerance,
    diff: PNG.sync.write(diff),
  };
}
