import { mount, flushPromises } from '@vue/test-utils';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ApiError } from '../api';
const { login, replace } = vi.hoisted(() => ({ login: vi.fn(), replace: vi.fn() }));
vi.mock('../stores/session', async () => {
  const { ref } = await import('vue');
  return { session: { login, notice: ref('') } };
});
vi.mock('../stores/ui', async () => {
  const { ref } = await import('vue');
  return { ui: { theme: ref('dark'), toggle: vi.fn() } };
});
vi.mock('vue-router', () => ({ useRouter: () => ({ replace }) }));
import Login from './Login.vue';
const mountLogin = () => mount(Login, { global: { stubs: { ObservationEye: true } } });
describe('login authentication behavior', () => {
  beforeEach(() => {
    login.mockReset();
    replace.mockReset();
  });
  it('waits for real authentication and does not submit twice', async () => {
    let finish!: () => void;
    login.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const view = mountLogin();
    await view.get('#identifier').setValue('fixture');
    await view.get('#password').setValue('synthetic');
    await view.get('form').trigger('submit');
    await view.get('form').trigger('submit');
    expect(login).toHaveBeenCalledTimes(1);
    expect(replace).not.toHaveBeenCalled();
    expect(view.get('button[type=submit]').attributes('disabled')).toBeDefined();
    finish();
    await flushPromises();
    expect(replace).toHaveBeenCalledWith('/');
    expect(view.text()).toContain('Acesso validado');
    expect((view.get('#password').element as HTMLInputElement).value).toBe('');
    view.unmount();
  });
  it('keeps permission failure visible and masks account-specific unauthorized details', async () => {
    const view = mountLogin();
    login.mockRejectedValueOnce(new ApiError(403, 'Permissão insuficiente'));
    await view.get('form').trigger('submit');
    await flushPromises();
    expect(view.get('[role=alert]').text()).toBe('Permissão insuficiente');
    login.mockRejectedValueOnce(new ApiError(401, 'Private account detail'));
    await view.get('form').trigger('submit');
    await flushPromises();
    expect(view.get('[role=alert]').text()).toBe('Não foi possível entrar. Confira seu login e sua senha.');
    expect(replace).not.toHaveBeenCalled();
    view.unmount();
  });
});
