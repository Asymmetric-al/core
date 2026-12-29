import { expect } from "@playwright/test";
import type { Locator } from "@playwright/test";

export async function waitForMotionToEnd(target: Locator) {
  await target.evaluate(async (element) => {
    for (;;) {
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          resolve();
        });
      });

      const moving = element
        .getAnimations({ subtree: true })
        .filter(
          (animation) =>
            (animation.pending || animation.playState === "running") &&
            animation.effect?.getComputedTiming().endTime !== Infinity,
        );

      if (moving.length === 0) {
        return;
      }

      await Promise.allSettled(moving.map((animation) => animation.finished));
    }
  });
}

export async function waitForOverlayOpen(overlay: Locator) {
  await expect(overlay).toBeVisible();
  await waitForMotionToEnd(overlay);
}
