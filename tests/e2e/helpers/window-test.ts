import { test as base } from "@playwright/test";

export const test = base.extend<{ windowsClosed: undefined }>({
  windowsClosed: [
    async ({ browser }, use) => {
      const openedBefore = new Set(browser.contexts());

      await use(undefined);

      await Promise.all(
        browser
          .contexts()
          .filter((context) => !openedBefore.has(context))
          .map((context) => context.close()),
      );
    },
    { auto: true },
  ],
});
