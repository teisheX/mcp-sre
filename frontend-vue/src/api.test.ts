import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { apiUrl, request, post, configureSession, ApiError } from './api';
beforeEach(() => {
  configureSession('synthetic-token-only');
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => vi.unstubAllGlobals());
describe('centralized HTTP contract', () => {
  it('supports proxy and absolute API without separate component clients', () => {
    expect(apiUrl('/api/metrics', '')).toBe('/api/metrics');
    expect(apiUrl('/api/metrics', 'http://127.0.0.1:4300/')).toBe('http://127.0.0.1:4300/api/metrics');
    expect(() => apiUrl('/api/metrics', 'javascript:invalid')).toThrow();
  });
  it('attaches Bearer and idempotency headers to JSON mutations', async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200 }));
    await post(
      '/api/actions/execute',
      { action: 'check_disk', approved: true },
      { 'Idempotency-Key': 'synthetic-key' },
    );
    const call = vi.mocked(fetch).mock.calls[0];
    const init = call[1]!;
    const headers = new Headers(init.headers);
    expect(headers.get('Authorization')).toBe('Bearer synthetic-token-only');
    expect(headers.get('Idempotency-Key')).toBe('synthetic-key');
    expect(JSON.parse(String(init.body)).approved).toBe(true);
  });
  it('expires session consistently and preserves server error', async () => {
    const expired = vi.fn();
    configureSession('synthetic-token-only', expired);
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ error: 'Token expirado.' }), { status: 401 }),
    );
    await expect(request('/api/incidents')).rejects.toMatchObject({
      status: 401,
      message: 'Token expirado.',
    });
    expect(expired).toHaveBeenCalledOnce();
  });
  it('wrong login never triggers session expiry callback', async () => {
    const expired = vi.fn();
    configureSession('', expired);
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ error: 'Credenciais inválidas' }), { status: 401 }),
    );
    await expect(post('/api/auth/login', {})).rejects.toBeInstanceOf(ApiError);
    expect(expired).not.toHaveBeenCalled();
  });
  it('rejects invalid upstream body instead of inventing success', async () => {
    vi.mocked(fetch).mockResolvedValue(new Response('invalid', { status: 200 }));
    await expect(request('/api/metrics')).rejects.toMatchObject({ status: 502 });
  });
  it('separates unavailability from a valid zero', async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ cpu: 0, ram: null }), { status: 200 }));
    expect(await request('/api/metrics')).toEqual({ cpu: 0, ram: null });
  });
});
