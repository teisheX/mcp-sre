import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEye } from './eye-scene';

function fixture(reduced = false, capture = false, software = false) {
  if (capture) vi.stubGlobal('__MCP_EYE_CAPTURE__', true);
  const pending = new Map<number, FrameRequestCallback>();
  let id = 0;
  const media = { matches: reduced, addEventListener: vi.fn(), removeEventListener: vi.fn() };
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => media),
  );
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn((fn: FrameRequestCallback) => {
      pending.set(++id, fn);
      return id;
    }),
  );
  vi.stubGlobal(
    'cancelAnimationFrame',
    vi.fn((key: number) => pending.delete(key)),
  );
  const gl = {
    createShader: vi.fn(() => ({})),
    shaderSource: vi.fn(),
    compileShader: vi.fn(),
    getShaderParameter: vi.fn(() => true),
    createProgram: vi.fn(() => ({})),
    attachShader: vi.fn(),
    bindAttribLocation: vi.fn(),
    enable: vi.fn(),
    disable: vi.fn(),
    blendFunc: vi.fn(),
    linkProgram: vi.fn(),
    getProgramParameter: vi.fn(() => true),
    useProgram: vi.fn(),
    createBuffer: vi.fn(() => ({})),
    bindBuffer: vi.fn(),
    bufferData: vi.fn(),
    getAttribLocation: vi.fn(() => 0),
    enableVertexAttribArray: vi.fn(),
    vertexAttribPointer: vi.fn(),
    getUniformLocation: vi.fn(() => ({})),
    uniform2f: vi.fn(),
    uniform1f: vi.fn(),
    drawArrays: vi.fn(),
    finish: vi.fn(),
    viewport: vi.fn(),
    deleteShader: vi.fn(),
    deleteProgram: vi.fn(),
    deleteBuffer: vi.fn(),
    getExtension: vi.fn((name: string) =>
      name === 'WEBGL_debug_renderer_info' && software
        ? { UNMASKED_RENDERER_WEBGL: 123 }
        : { loseContext: vi.fn() },
    ),
    getParameter: vi.fn(() => 'ANGLE SwiftShader'),
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    gl as unknown as WebGL2RenderingContext,
  );
  const disconnect = vi.fn();
  const host = document.createElement('div');
  const bounds = vi
    .spyOn(host, 'getBoundingClientRect')
    .mockReturnValue({ width: 700, height: 450 } as DOMRect);
  let callback = () => {};
  // Resize callbacks are asynchronous in the browser; queue here until creation finishes.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(fn: () => void) {
        callback = fn;
      }
      observe() {}
      disconnect = disconnect;
    },
  );
  const windowAdd = vi.spyOn(window, 'addEventListener'),
    windowRemove = vi.spyOn(window, 'removeEventListener');
  let privateFocus = false;
  const scene = createEye(host, () => privateFocus);
  callback();
  return {
    scene,
    pending,
    gl,
    media,
    host,
    disconnect,
    windowAdd,
    windowRemove,
    bounds,
    resize: () => callback(),
    setPrivate: (value: boolean) => {
      privateFocus = value;
      scene.refresh();
    },
  };
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
describe('decorative WebGL lifecycle', () => {
  it('keeps a single loop, pauses while hidden and releases resources/listeners on disposal', () => {
    const f = fixture();
    expect(f.pending.size).toBe(1);
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(f.pending.size).toBe(0);
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(f.pending.size).toBe(1);
    f.scene.dispose();
    expect(f.pending.size).toBe(0);
    expect(f.host.querySelector('canvas')).toBeNull();
    expect(f.gl.deleteShader).toHaveBeenCalledTimes(4);
    expect(f.gl.deleteProgram).toHaveBeenCalledTimes(2);
    expect(f.gl.deleteBuffer).toHaveBeenCalledTimes(3);
    expect(f.disconnect).toHaveBeenCalledOnce();
    for (const name of ['pointermove', 'blur']) {
      const call = f.windowAdd.mock.calls.find((call) => call[0] === name)!;
      expect(f.windowRemove).toHaveBeenCalledWith(name, call[1]);
    }
    document.dispatchEvent(new Event('visibilitychange'));
    expect(f.pending.size).toBe(0);
  });
  it('renders a static composition without a loop for reduced motion', () => {
    const f = fixture(true);
    expect(f.gl.drawArrays).toHaveBeenCalled();
    expect(f.pending.size).toBe(0);
    f.scene.refresh();
    expect(f.pending.size).toBe(0);
    f.scene.dispose();
  });
  it('explicit capture freeze cancels WebGL RAF and resumes one loop', () => {
    const f = fixture(false, true);
    f.host.dispatchEvent(new CustomEvent('mcp-eye-capture', { detail: { action: 'freeze', time: 12 } }));
    const state = JSON.parse(f.host.dataset.eyeMetrics!);
    expect(state.time).toBe(12);
    expect(state.frozen).toBe(true);
    expect(state.scheduled).toBe(0);
    expect(f.pending.size).toBe(0);
    f.scene.refresh();
    expect(f.pending.size).toBe(0);
    f.host.dispatchEvent(new CustomEvent('mcp-eye-capture', { detail: { action: 'resume' } }));
    expect(f.pending.size).toBe(1);
    expect(JSON.parse(f.host.dataset.eyeMetrics!).frozen).toBe(false);
    f.scene.dispose();
    expect(f.pending.size).toBe(0);
    expect(f.host.dataset.eyeMetrics).toBeUndefined();
  });
  it('acknowledges the completed GPU frame and defers resize, refresh and queued RAF until release', () => {
    const f = fixture(false, true);
    const stale = [...f.pending.values()][0];
    const acknowledge = vi.fn(() => expect(f.gl.finish).toHaveBeenCalledOnce());
    f.host.addEventListener('mcp-eye-captured', acknowledge);
    f.host.dispatchEvent(
      new CustomEvent('mcp-eye-capture', { detail: { action: 'freeze', id: 9, time: 12 } }),
    );
    const state = JSON.parse(f.host.dataset.eyeMetrics!);
    expect(state.captureAck).toBe(9);
    expect(acknowledge).toHaveBeenCalledOnce();
    f.bounds.mockReturnValue({ width: 600, height: 600 } as DOMRect);
    f.resize();
    f.scene.refresh();
    document.dispatchEvent(new Event('visibilitychange'));
    stale(9999);
    const after = JSON.parse(f.host.dataset.eyeMetrics!);
    for (const key of ['frames', 'time', 'closure', 'width', 'height', 'captureAck', 'scheduled'])
      expect(after[key]).toBe(state[key]);
    expect(after.deferredResize).toBe(true);
    expect(after.deferredRefresh).toBe(true);
    expect(f.pending.size).toBe(0);
    f.host.dispatchEvent(
      new CustomEvent('mcp-eye-capture', { detail: { action: 'freeze', id: 10, time: 20 } }),
    );
    expect(JSON.parse(f.host.dataset.eyeMetrics!).captureAck).toBe(9);
    expect(f.gl.finish).toHaveBeenCalledOnce();
    f.host.dispatchEvent(new CustomEvent('mcp-eye-capture', { detail: { action: 'resume' } }));
    const resumed = JSON.parse(f.host.dataset.eyeMetrics!);
    expect(resumed.width).toBe(600);
    expect(resumed.height).toBe(600);
    expect(resumed.captureAck).toBe(0);
    expect(f.pending.size).toBe(1);
    stale(12000);
    expect(f.pending.size).toBe(1);
    expect(JSON.parse(f.host.dataset.eyeMetrics!).frames).toBe(resumed.frames);
    f.scene.dispose();
  });
  it('finishes privacy by elapsed time even when software frames are widely spaced', () => {
    let now = 0;
    vi.spyOn(window.performance, 'now').mockImplementation(() => now);
    const f = fixture(false, true, true);
    const tick = (at: number) => {
      now = at;
      const [id, fn] = [...f.pending.entries()][0];
      f.pending.delete(id);
      fn(at);
    };
    now = 100;
    f.setPrivate(true);
    tick(200);
    expect(JSON.parse(f.host.dataset.eyeMetrics!).closure).toBeGreaterThan(0.065);
    tick(5100);
    expect(JSON.parse(f.host.dataset.eyeMetrics!)).toMatchObject({
      closure: 0.065,
      privacyComplete: true,
      privacyDurationMs: 700,
    });
    f.scene.dispose();
  });
  it('pauses the privacy clock with visibility and resumes without counting hidden seconds', () => {
    let now = 0;
    vi.spyOn(window.performance, 'now').mockImplementation(() => now);
    const f = fixture(false, true, true);
    const tick = (at: number) => {
      now = at;
      const [id, fn] = [...f.pending.entries()][0];
      f.pending.delete(id);
      fn(at);
    };
    now = 100;
    f.setPrivate(true);
    tick(450);
    const mid = JSON.parse(f.host.dataset.eyeMetrics!).closure;
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
    now = 10450;
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(JSON.parse(f.host.dataset.eyeMetrics!).closure).toBe(mid);
    tick(10800);
    expect(JSON.parse(f.host.dataset.eyeMetrics!)).toMatchObject({ closure: 0.065, privacyComplete: true });
    f.scene.dispose();
  });
  it('caps software renderer pixel work while preserving particle count', () => {
    const f = fixture(false, true, true);
    const state = JSON.parse(f.host.dataset.eyeMetrics!);
    expect(state.software).toBe(true);
    expect(state.fps).toBe(15);
    expect(state.width * state.height).toBeLessThan(221000);
    expect(state.particles).toBe(60);
    f.scene.dispose();
  });
  it('preserves fallback without installing listeners if WebGL is unavailable', () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: false })),
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const host = document.createElement('div');
    expect(() => createEye(host, () => false)).toThrow('WebGL unavailable');
    expect(host.children).toHaveLength(0);
  });
});
