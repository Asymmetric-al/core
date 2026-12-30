import { expect } from "@playwright/test";
import type { Locator } from "@playwright/test";

const MOTION_LIMIT_MS = 10_000;

export async function waitForMotionToEnd(
  target: Locator,
  limit = MOTION_LIMIT_MS,
) {
  const left = await target.evaluate(async (element, limitMs) => {
    const late = new Promise<boolean>((resolve) => {
      setTimeout(() => {
        resolve(false);
      }, limitMs);
    });

    const nextFrame = async () =>
      await new Promise<boolean>((resolve) => {
        requestAnimationFrame(() => {
          resolve(true);
        });
      });

    for (let framesSeen = 0; ; framesSeen += 1) {
      const drawn = await Promise.race([nextFrame(), late]);

      const moving = element
        .getAnimations({ subtree: true })
        .filter(
          (animation) =>
            (animation.pending || animation.playState === "running") &&
            animation.effect?.getComputedTiming().endTime !== Infinity,
        );

      if (drawn && moving.length === 0) {
        return null;
      }

      if (!drawn) {
        return {
          framesSeen,
          moving: moving.map(({ currentTime, effect, pending, playState }) => {
            const keyframes = effect instanceof KeyframeEffect ? effect : null;
            const on = keyframes?.target?.cloneNode(false);

            return {
              element: on instanceof Element ? on.outerHTML : null,
              keyframes: keyframes?.getKeyframes(),
              state: pending ? "pending" : playState,
              time: currentTime,
              end: effect?.getComputedTiming().endTime,
            };
          }),
        };
      }
    }
  }, limit);

  expect(left, `motion that has not ended after ${limit} ms`).toBeNull();
}

export async function waitForOverlayOpen(overlay: Locator) {
  await expect(overlay).toBeVisible();
  await waitForMotionToEnd(overlay);
}
