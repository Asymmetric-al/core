import { writeFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";

import { installDemoSessionInBrowser } from "./helpers/install-demo-session";

type ObservedShift = PerformanceEntry & {
  hadRecentInput: boolean;
  value: number;
  sources: {
    node: Node | null;
    previousRect: DOMRectReadOnly;
    currentRect: DOMRectReadOnly;
  }[];
};

const year = new Date().getFullYear();
const donations = ["Jordan", "Casey", "Riley", "Morgan"].map((name) => ({
  id: `home-layout-gift-${name}`,
  date: `${year}-01-10T12:00:00`,
  amountCents: 5_000,
  amount: 50,
  currency: "USD",
  status: "Paid",
  type: "One-Time",
  method: "Card",
  designation: {
    id: name,
    name,
    type: "missionary",
    avatarUrl: null,
  },
  missionary: { id: name, name, avatarUrl: null },
  fund: null,
  receiptUrl: null,
  statementYear: year,
}));

for (const viewport of [
  { width: 390, height: 844, mobile: true },
  { width: 1440, height: 900, mobile: false },
]) {
  test.describe(`donor Home at ${viewport.width}px`, () => {
    test.use({ isMobile: viewport.mobile, hasTouch: viewport.mobile });

    test("reveals inline payment notices before activating the content below", async ({
      page,
      storageState,
    }, testInfo) => {
      test.setTimeout(120_000);
      await page.setViewportSize({
        width: viewport.width,
        height: viewport.height,
      });
      if (!storageState) {
        const { ok, status } = await installDemoSessionInBrowser(page, "donor");
        expect(
          ok,
          `donor demo session failed with status ${status}`,
        ).toBeTruthy();
      }
      await page.clock.setFixedTime(new Date(`${year}-02-01T12:00:00`));

      const portal = Promise.withResolvers<void>();
      const wallet = Promise.withResolvers<void>();
      let walletStarted = false;
      await page.route("**/api/posts?**", (route) =>
        route.fulfill({ json: { posts: [] } }),
      );
      await page.route("**/api/donor/portal", async (route) => {
        await portal.promise;
        await route.fulfill({
          json: {
            portal: {
              profile: { displayName: "Avery Lopez", avatarUrl: null },
              summary: { statementYears: [year - 1] },
              donations,
              paymentMethods: [],
              recurringGifts: [],
            },
          },
        });
      });
      await page.route("**/api/donor/payment-methods", async (route) => {
        walletStarted = true;
        await wallet.promise;
        await route.fulfill({
          json: {
            status: "linked",
            methods: [
              {
                id: "wallet-layout-method",
                kind: "card",
                brand: "visa",
                last4: "1234",
                expMonth: 1,
                expYear: year,
                isDefault: true,
                recurringGiftIds: [],
              },
            ],
          },
        });
      });

      try {
        await page.goto("/donor-dashboard", { waitUntil: "domcontentloaded" });
        const support = page.getByRole("region", { name: "Who you support" });
        const given = page.getByRole("region", { name: `Given in ${year}` });
        const latest = page.getByRole("region", { name: "Latest update" });
        const statement = page.getByRole("button", {
          name: `${year - 1} giving statement`,
        });
        await expect(support).toBeVisible({
          timeout: 90_000,
        });
        expect(
          await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
        ).toBe(viewport.mobile);
        await page.evaluate(() => document.fonts.ready);
        const positions = async () => {
          let boxes: { x: number; y: number; width: number }[] = [];
          await expect
            .poll(async () => {
              boxes = await Promise.all(
                [given, support, latest].map((region) =>
                  region.evaluate((element) => {
                    const { x, y, width } = element.getBoundingClientRect();
                    return {
                      x: x + window.scrollX,
                      y: y + window.scrollY,
                      width,
                    };
                  }),
                ),
              );
              return boxes.every(({ width }) => width > 0);
            })
            .toBe(true);
          return boxes;
        };

        await expect(statement).toHaveCount(0);
        await expect.poll(() => walletStarted).toBe(true);
        const before = await positions();
        portal.resolve();
        await expect(statement).toBeVisible();
        expect(await positions()).toEqual(before);

        const beforeWallet = await positions();
        const give = page.getByRole("link", { name: "Give to Jordan again" });
        const giveBeforeWallet = await give.boundingBox();
        expect(giveBeforeWallet).not.toBeNull();
        const supportedGive = support.getByRole("link", {
          name: "Give to Jordan",
        });
        const allUpdates = page.getByRole("link", { name: "All updates" });
        await expect(supportedGive).toHaveCount(0);
        await expect(allUpdates).toHaveCount(0);
        await expect(latest.getByText("No ministry updates yet")).toHaveCount(
          0,
        );
        await give.focus();

        const oldBody = await Promise.all(
          [given, support, latest].map((region) => region.elementHandle()),
        );
        const observation = await page.evaluateHandle(() => {
          const shifts: {
            value: number;
            sources: {
              tag: string | null;
              inMain: boolean;
              before: number[];
              after: number[];
            }[];
          }[] = [];
          const observer = new PerformanceObserver((list) => {
            for (const entry of list.getEntries() as ObservedShift[]) {
              if (entry.hadRecentInput) continue;
              shifts.push({
                value: entry.value,
                sources: entry.sources.map(
                  ({ node, previousRect, currentRect }) => ({
                    tag: node instanceof Element ? node.tagName : null,
                    inMain:
                      node instanceof Element && Boolean(node.closest("main")),
                    before: [
                      previousRect.x,
                      previousRect.y,
                      previousRect.width,
                      previousRect.height,
                    ],
                    after: [
                      currentRect.x,
                      currentRect.y,
                      currentRect.width,
                      currentRect.height,
                    ],
                  }),
                ),
              });
            }
          });
          observer.observe({ type: "layout-shift" });
          return { observer, shifts };
        });

        wallet.resolve();
        const notice = page.getByRole("region", { name: "Needs attention" });
        await expect(notice.getByText("Your card has expired")).toBeVisible();
        await expect(
          notice.getByText(/Visa ending in 1234 has expired/),
        ).toBeVisible();
        const updateCard = notice.getByRole("link", { name: "Update card" });
        await expect(updateCard).toHaveAttribute(
          "href",
          "/donor-dashboard/wallet",
        );
        await expect(support.getByText("and 1 more")).toBeVisible();
        await expect(supportedGive).toBeVisible();
        await expect(allUpdates).toBeVisible();
        await expect(latest.getByText("No ministry updates yet")).toBeVisible();
        await expect(give).toBeFocused();
        expect(await give.boundingBox()).toEqual(giveBeforeWallet);

        const after = await positions();
        const noticeBottom = await notice.evaluate(
          (element) => element.getBoundingClientRect().bottom + window.scrollY,
        );
        expect(noticeBottom).toBeLessThan(after[0]!.y);
        expect(
          after.map(({ x, y, width }) => ({ x, y: y - after[0]!.y, width })),
        ).toEqual(
          beforeWallet.map(({ x, y, width }) => ({
            x,
            y: y - beforeWallet[0]!.y,
            width,
          })),
        );
        const retainedPlaceholders = await Promise.all(
          oldBody.map((region) => region.evaluate((node) => node.isConnected)),
        );
        const shifts = await observation.evaluate(
          async ({ observer, shifts }) => {
            await new Promise<void>((resolve) =>
              requestAnimationFrame(() =>
                requestAnimationFrame(() => resolve()),
              ),
            );
            observer.disconnect();
            return shifts;
          },
        );
        await writeFile(
          testInfo.outputPath("wallet-reveal-layout.json"),
          JSON.stringify(
            { beforeWallet, after, retainedPlaceholders, shifts },
            null,
            2,
          ),
        );
        expect(retainedPlaceholders).toEqual([false, false, false]);
        expect(
          shifts
            .flatMap((shift) => shift.sources)
            .filter((source) => source.inMain),
        ).toEqual([]);

        await updateCard.click();
        await expect(page).toHaveURL(/\/donor-dashboard\/wallet$/);
      } finally {
        portal.resolve();
        wallet.resolve();
      }
    });
  });
}
