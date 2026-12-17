/** Finite interpolation in active milliseconds, independent of the number of rendered frames. */
export const PRIVACY_DURATION_MS = 700;
export const EYE_OPEN = 1;
export const EYE_CLOSED = 0.065;
export function createPrivacyTransition(initial = EYE_OPEN) {
  let from = initial,
    target = initial,
    startedAt = 0;
  let pausedAt: number | null = null,
    pausedTotal = 0;
  const activeTime = (now: number) => (pausedAt ?? now) - pausedTotal;
  function sample(now: number) {
    const elapsedMs = Math.max(0, activeTime(now) - startedAt);
    const progress = from === target ? 1 : Math.min(1, elapsedMs / PRIVACY_DURATION_MS);
    const eased = progress * progress * (3 - 2 * progress);
    return {
      value: progress === 1 ? target : from + (target - from) * eased,
      target,
      progress,
      elapsedMs,
      complete: progress === 1,
    };
  }
  return {
    sample,
    setTarget(next: number, now: number) {
      if (next === target) return;
      from = sample(now).value;
      target = next;
      startedAt = activeTime(now);
    },
    pause(now: number) {
      if (pausedAt === null) pausedAt = now;
    },
    resume(now: number) {
      if (pausedAt !== null) {
        pausedTotal += Math.max(0, now - pausedAt);
        pausedAt = null;
      }
    },
    finish(now: number) {
      from = target;
      startedAt = activeTime(now);
    },
  };
}
