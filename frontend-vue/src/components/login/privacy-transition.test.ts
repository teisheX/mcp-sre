import { describe, it, expect } from 'vitest';
import { createPrivacyTransition, EYE_CLOSED, EYE_OPEN, PRIVACY_DURATION_MS } from './privacy-transition';
describe('privacy transition in active wall time', () => {
  it('has the same trajectory and exact endpoint at high and low frame rates', () => {
    for (const step of [16, 100, 350, 1000]) {
      const transition = createPrivacyTransition();
      transition.setTarget(EYE_CLOSED, 100);
      for (let now = 100; now < 800; now += step) transition.sample(now);
      expect(transition.sample(450).value).toBeCloseTo((EYE_OPEN + EYE_CLOSED) / 2);
      expect(transition.sample(799).complete).toBe(false);
      expect(transition.sample(800)).toMatchObject({
        value: EYE_CLOSED,
        complete: true,
        progress: 1,
        elapsedMs: PRIVACY_DURATION_MS,
      });
    }
  });
  it('reaches the endpoint on the first available frame even after a long software-rendering stall', () => {
    const transition = createPrivacyTransition();
    transition.setTarget(EYE_CLOSED, 100);
    expect(transition.sample(200).value).toBeGreaterThan(EYE_CLOSED);
    expect(transition.sample(5100)).toMatchObject({ value: EYE_CLOSED, complete: true });
  });
  it('excludes hidden/frozen time and continues from the same position after resume', () => {
    const transition = createPrivacyTransition();
    transition.setTarget(EYE_CLOSED, 100);
    transition.pause(450);
    const mid = transition.sample(450).value;
    expect(transition.sample(10450).value).toBe(mid);
    transition.resume(10450);
    expect(transition.sample(10450).value).toBe(mid);
    expect(transition.sample(10800)).toMatchObject({ value: EYE_CLOSED, complete: true });
  });
  it('reverses smoothly and completes reopening in the same defined duration', () => {
    const transition = createPrivacyTransition();
    transition.setTarget(EYE_CLOSED, 100);
    const mid = transition.sample(450).value;
    transition.setTarget(EYE_OPEN, 450);
    expect(transition.sample(450).value).toBe(mid);
    expect(transition.sample(1150)).toMatchObject({ value: EYE_OPEN, complete: true });
  });
  it('supports immediate reduced motion and deterministic capture without a loop', () => {
    const transition = createPrivacyTransition();
    transition.setTarget(EYE_CLOSED, 100);
    transition.finish(100);
    transition.pause(100);
    expect(transition.sample(99999)).toMatchObject({ value: EYE_CLOSED, complete: true });
  });
});
