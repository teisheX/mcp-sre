export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
let token = sessionStorage.getItem('authToken') ?? '';
let expired: () => void = () => {};
export function configureSession(value: string, onExpired?: () => void) {
  token = value;
  if (onExpired) expired = onExpired;
}
export function apiUrl(path: string, configured = import.meta.env.VITE_API_URL ?? ''): string {
  const base = configured.trim().replace(/\/$/, '');
  if (base && !/^https?:\/\//.test(base))
    throw new Error('VITE_API_URL deve ser URL absoluta HTTP(S) ou vazia.');
  return `${base}${path}`;
}
export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), /chat|diagnose/.test(path) ? 130000 : 45000);
  const abort = () => controller.abort();
  init.signal?.addEventListener('abort', abort, { once: true });
  if (init.signal?.aborted) controller.abort();
  const headers = new Headers(init.headers);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (init.body) headers.set('Content-Type', 'application/json');
  try {
    const response = await fetch(apiUrl(path), { ...init, headers, signal: controller.signal });
    const data: unknown = await response.json().catch(() => null);
    const payload = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
    if (!response.ok) {
      if (response.status === 401 && path !== '/api/auth/login') expired();
      throw new ApiError(
        response.status,
        typeof payload.error === 'string' ? payload.error : 'Resposta inválida do servidor.',
      );
    }
    if (data === null) throw new ApiError(502, 'Resposta inválida do servidor.');
    return data as T;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (controller.signal.aborted)
      throw new ApiError(408, 'Tempo de resposta esgotado ou solicitação cancelada.');
    throw new ApiError(0, 'Não foi possível conectar à API.');
  } finally {
    clearTimeout(timeout);
    init.signal?.removeEventListener('abort', abort);
  }
}
export function post<T>(path: string, body: unknown = {}, headers?: HeadersInit): Promise<T> {
  return request<T>(path, { method: 'POST', body: JSON.stringify(body), headers });
}
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Operação não concluída.';
}
