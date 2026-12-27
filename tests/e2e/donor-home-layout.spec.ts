import { writeFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { installDemoSessionInBrowser } from "./helpers/install-demo-session";

declare global {
  interface PerformanceEntry {
    hadRecentInput?: boolean;
    value?: number;
    sources?: {
      node: Node | null;
      previousRect: DOMRectReadOnly;
      currentRect: DOMRectReadOnly;
    }[];
  }
}

function createDeferred() {
  let resolveDeferred: () => void = () => undefined;

  const promise = new Promise<void>((resolve) => {
    resolveDeferred = resolve;
  });

  return { promise, resolve: resolveDeferred };
}

async function ensureDonorSession(
  page: Page,
  storageState: string | { cookies: unknown[]; origins: unknown[] } | undefined,
) {
  if (storageState !== undefined && storageState !== "") {
    return;
  }

  const { ok, status } = await installDemoSessionInBrowser(page, "donor");
  expect(ok, `donor demo session failed with status ${status}`).toBeTruthy();
}

function expectDesktopChevronVisible(
  box: { x: number; y: number; width: number; height: number } | null,
  mobile: boolean,
) {
  if (!mobile) {
    expect(box).not.toBeNull();
  }
}

function requireBox(
  box: { x: number; y: number; width: number; height: number } | null,
  label: string,
) {
  expect(box, label).not.toBeNull();

  if (!box) {
    throw new Error(`Missing bounding box for ${label}.`);
  }

  return box;
}

function requirePosition(
  position: { x: number; y: number; width: number } | undefined,
  label: string,
) {
  if (!position) {
    throw new Error(`Missing position for ${label}.`);
  }

  return position;
}

const year = new Date().getFullYear();

const donations = ["Jordan", "Casey", "Riley", "Morgan"].map((name) => ({
  id: `home-layout-gift-${name}`,
  date: `${year}-01-10T12:00:00`,
  amountCents: 5000,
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
  statementYear: year,
}));

for (const viewport of [
  { width: 320, height: 690, mobile: true },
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

      await ensureDonorSession(page, storageState);

      await page.clock.setFixedTime(new Date(`${year}-02-01T12:00:00`));
      const hydrationErrors: string[] = [];
      page.on("pageerror", (error) => {
        if (
          error.message.startsWith("Hydration failed") &&
          [error.message, error.stack].some((value) =>
            value?.includes("DonorDashboardMainBody"),
          )
        ) {
          const firstLine = error.message.split("\n")[0];

          if (firstLine) {
            hydrationErrors.push(firstLine);
          }
        }
      });

      const portal = createDeferred();
      const wallet = createDeferred();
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
          name: `Download ${year - 1} giving activity`,
        });

        const account = page.getByTestId("account-menu");
        const accountChevron = account.locator("svg.lucide-chevron-down");
        const loadedAccountName = "Account menu for AL Avery Lopez";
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
        await expect.poll(() => walletStarted, { timeout: 90_000 }).toBe(true);
        const before = await positions();
        await expect(account).not.toHaveAccessibleName(loadedAccountName);
        const accountChevronBeforePortal = await accountChevron.boundingBox();
        expectDesktopChevronVisible(
          accountChevronBeforePortal,
          viewport.mobile,
        );

        portal.resolve();
        await expect(statement).toBeVisible();
        await expect(account).toHaveAccessibleName(loadedAccountName);
        const accountChevronAfterPortal = await accountChevron.boundingBox();
        expect(await positions()).toEqual(before);

        const beforeWallet = await positions();
        const give = page.getByRole("link", { name: "Give to Jordan again" });

        const giveBeforeWallet = requireBox(
          await give.boundingBox(),
          "give link",
        );

        const statementBeforeWallet = requireBox(
          await statement.boundingBox(),
          "statement button",
        );

        expect(statementBeforeWallet.y).toBe(giveBeforeWallet.y);
        expect(giveBeforeWallet.x + giveBeforeWallet.width).toBeLessThanOrEqual(
          statementBeforeWallet.x,
        );
        expect(
          statementBeforeWallet.x + statementBeforeWallet.width,
        ).toBeLessThanOrEqual(viewport.width);
        await expect(statement).toHaveAccessibleName(
          `Download ${year - 1} giving activity`,
        );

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
          const walletReleasedAfter = performance.now();

          const shifts: {
            time: number;
            value: number;
            sources: {
              tag: string | null;
              inMain: boolean;
              before: number[];
              after: number[];
            }[];
          }[] = [];

          const observer = new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              if (
                entry.hadRecentInput ||
                entry.value === undefined ||
                !entry.sources
              ) {
                continue;
              }

              shifts.push({
                time: entry.startTime,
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

          observer.observe({ type: "layout-shift", buffered: true });

          return { observer, shifts, walletReleasedAfter };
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
        const showMore = support.getByRole("button", { name: "Show 1 more" });
        await expect(showMore).toBeVisible();
        await expect(supportedGive).toBeVisible();
        await expect(allUpdates).toBeVisible();
        await expect(latest.getByText("No ministry updates yet")).toBeVisible();
        await expect(give).toBeFocused();
        expect(await give.boundingBox()).toEqual(giveBeforeWallet);

        const after = await positions();

        const noticeBottom = await notice.evaluate(
          (element) => element.getBoundingClientRect().bottom + window.scrollY,
        );

        const retainedPlaceholders = await Promise.all(
          oldBody.map((region) => region.evaluate((node) => node.isConnected)),
        );

        const { initialShifts, shifts } = await observation.evaluate(
          async ({ observer, shifts: recordedShifts, walletReleasedAfter }) => {
            await new Promise<void>((resolve) => {
              requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                  resolve();
                });
              });
            });
            observer.disconnect();

            return {
              initialShifts: recordedShifts.filter(
                ({ time }) => time < walletReleasedAfter,
              ),
              shifts: recordedShifts.filter(
                ({ time }) => time >= walletReleasedAfter,
              ),
            };
          },
        );

        await writeFile(
          testInfo.outputPath("wallet-reveal-layout.json"),
          JSON.stringify(
            {
              viewport: viewport.width,
              beforeWallet,
              after,
              retainedPlaceholders,
              initialShifts,
              shifts,
              hydrationErrors,
              accountChevronBeforePortal,
              accountChevronAfterPortal,
              giveBeforeWallet,
              statementBeforeWallet,
            },
            null,
            2,
          ),
        );
        const firstAfter = requirePosition(after[0], "first after region");

        const firstBeforeWallet = requirePosition(
          beforeWallet[0],
          "first beforeWallet region",
        );

        expect(noticeBottom).toBeLessThan(firstAfter.y);
        expect(
          after.map(({ x, y, width }) => ({ x, y: y - firstAfter.y, width })),
        ).toEqual(
          beforeWallet.map(({ x, y, width }) => ({
            x,
            y: y - firstBeforeWallet.y,
            width,
          })),
        );
        expect(retainedPlaceholders).toEqual([false, false, false]);
        expect(hydrationErrors).toEqual([]);
        expect(accountChevronAfterPortal).toEqual(accountChevronBeforePortal);
        expect(
          initialShifts
            .flatMap((shift) => shift.sources)
            .filter((source) => source.inMain),
        ).toEqual([]);
        expect(
          shifts
            .flatMap((shift) => shift.sources)
            .filter((source) => source.inMain),
        ).toEqual([]);

        const fourth = support.getByRole("link", { name: "Give to Morgan" });
        await expect(fourth).toHaveCount(0);
        await expect(showMore).toHaveAttribute("aria-expanded", "false");
        await showMore.press("Enter");
        await page.keyboard.press("Tab");
        await expect(fourth).toBeFocused();
        await expect(fourth).toBeVisible();
        await expect(fourth).toHaveAttribute(
          "href",
          "/checkout?missionary_id=Morgan",
        );
        const showFewer = support.getByRole("button", { name: "Show fewer" });
        await expect(showFewer).toHaveAttribute("aria-expanded", "true");
        await showFewer.press("Space");
        await expect(fourth).toHaveCount(0);
        await expect(showMore).toBeFocused();

        await updateCard.click();
        await expect(page).toHaveURL(/\/donor-dashboard\/wallet$/, {
          timeout: 30_000,
        });
      } finally {
        portal.resolve();
        wallet.resolve();
      }
    });
  });
}
