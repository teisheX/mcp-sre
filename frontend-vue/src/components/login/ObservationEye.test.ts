import { mount, flushPromises } from '@vue/test-utils';
import { describe, it, expect, vi } from 'vitest';
const { createEye, dispose, refresh } = vi.hoisted(() => ({
  createEye: vi.fn(),
  dispose: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock('./eye-scene', () => ({ createEye }));
import ObservationEye from './ObservationEye.vue';
describe('asynchronous decorative scene', () => {
  it('loads once per mount, updates privacy and disposes exactly once', async () => {
    createEye.mockReturnValue({ dispose, refresh });
    for (let i = 0; i < 2; i++) {
      const view = mount(ObservationEye, { props: { privacy: false } });
      await flushPromises();
      await view.setProps({ privacy: true });
      view.unmount();
    }
    expect(createEye).toHaveBeenCalledTimes(2);
    expect(dispose).toHaveBeenCalledTimes(2);
    expect(refresh).toHaveBeenCalledTimes(2);
  });
  it('does not create a renderer after unmount while the import is pending', async () => {
    createEye.mockClear();
    const view = mount(ObservationEye, { props: { privacy: false } });
    view.unmount();
    await flushPromises();
    expect(createEye).not.toHaveBeenCalled();
  });
});
