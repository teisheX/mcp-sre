import { computed, ref } from 'vue';
import { configureSession, post, request, ApiError } from '../api';
import type { User } from '../types';
const user = ref<User | null>(null);
const ready = ref(false);
const notice = ref('');
let expiry: ReturnType<typeof setTimeout> | undefined;
const canOperate = computed(() => !!user.value && user.value.role !== 'viewer');
const isAdmin = computed(() => user.value?.role === 'admin');
function logout(message = '') {
  if (expiry) clearTimeout(expiry);
  user.value = null;
  sessionStorage.removeItem('authToken');
  sessionStorage.removeItem('user');
  configureSession('', () => logout('Sua sessão expirou. Entre novamente.'));
  notice.value = message;
}
function schedule(seconds: number) {
  if (expiry) clearTimeout(expiry);
  if (seconds > 0)
    expiry = setTimeout(
      () => logout('Sua sessão expirou. Entre novamente.'),
      Math.min(seconds * 1000, 2147483647),
    );
}
function jwtLifetime(token: string): number {
  try {
    const payload: unknown = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    const exp = (
      payload as {
        exp?: number;
      }
    ).exp;
    return typeof exp === 'number' ? Math.max(1, exp - Date.now() / 1000) : 0;
  } catch {
    return 0;
  }
}
async function bootstrap() {
  const token = sessionStorage.getItem('authToken');
  configureSession(token ?? '', () => logout('Sua sessão expirou. Entre novamente.'));
  if (token) {
    try {
      const data = await request<{
        user: User;
      }>('/api/auth/me');
      user.value = data.user;
      schedule(jwtLifetime(token));
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) logout('Sua sessão expirou. Entre novamente.');
      else if (error instanceof ApiError && error.status === 403) logout('Conta sem acesso ativo.');
      else notice.value = 'API indisponível para validar a sessão. Recarregue para tentar novamente.';
    }
  }
  ready.value = true;
}
async function login(identifier: string, password: string) {
  const data = await post<{
    success: boolean;
    token: string;
    user: User;
    expiresIn?: number;
  }>('/api/auth/login', { identifier, username: identifier, email: identifier, password });
  if (!data.success || !data.token || !data.user) throw new Error('Resposta de login inválida.');
  sessionStorage.setItem('authToken', data.token);
  configureSession(data.token, () => logout('Sua sessão expirou. Entre novamente.'));
  user.value = data.user;
  notice.value = '';
  schedule(data.expiresIn ?? jwtLifetime(data.token));
}
export const session = { user, ready, notice, canOperate, isAdmin, bootstrap, login, logout };
