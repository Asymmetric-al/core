import { expect } from "@playwright/test";
import type { Locator } from "@playwright/test";

export async function waitForOverlayOpen(overlay: Locator) {
  await expect(overlay).toBeVisible();
  await overlay.evaluate(async (element) => {
    for (;;) {
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          resolve();
        });
      });

      const opening = element
        .getAnimations({ subtree: true })
        .filter(
          (animation) =>
            (animation.pending || animation.playState === "running") &&
            animation.effect?.getComputedTiming().endTime !== Infinity,
        );

      if (opening.length === 0) {
        return;
      }

      await Promise.allSettled(opening.map((animation) => animation.finished));
    }
  });
}
