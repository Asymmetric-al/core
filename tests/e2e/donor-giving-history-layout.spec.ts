import { expect, test } from "@playwright/test";
import type { Page, Locator } from "@playwright/test";

import { installDemoSessionInBrowser } from "./helpers/install-demo-session";
import { waitForOverlayOpen } from "./helpers/overlay";

import type { DonorPortalDonation } from "../../packages/database/hooks/donor-portal";

type HistoryLayoutDonation = DonorPortalDonation & {
  receiptFile?: {
    state: "ready";
    url: string;
  };
};

async function ensureDonorSession(page: Page, storageState: unknown) {
  if (
    storageState === undefined ||
    storageState === null ||
    storageState === ""
  ) {
    const { ok, status } = await installDemoSessionInBrowser(page, "donor");
    expect(ok, `donor demo session failed with status ${status}`).toBeTruthy();
  }
}

const year = new Date().getFullYear();

const statuses: DonorPortalDonation["status"][] = [
  "Paid",
  "Received",
  "Processing",
  "Failed",
  "Refunded",
];

const donations = statuses.map((status, index) => {
  const donation: HistoryLayoutDonation = {
    id: `history-layout-gift-${index}`,
    date: `${year}-01-15T10:00:00`,
    amountCents: index === 0 ? 123_456 : 2500,
    amount: index === 0 ? 1234.56 : 25,
    currency: "USD",
    statementYear: year,
    status,
    type: "Recurring",
    method: "Card",
    designation: {
      id: null,
      name: "Community outreach partnership fund",
      type: "fund",
      avatarUrl: null,
    },
    fund: null,
    missionary: null,
  };

  if (status === "Paid") {
    donation.receiptFile = {
      state: "ready",
      url: `/api/donor/receipt-files/history-layout-gift-${index}`,
    };
  }

  return donation;
});

type Positions = { x: number; y: number; width: number; height: number }[];

async function verifyChartAxis(
  page: Page,
  axis: "x" | "y",
  expected: string[],
) {
  const chart = page
    .locator('[data-slot="card"]')
    .filter({ has: page.getByRole("button", { name: "Monthly amounts" }) })
    .locator("svg.recharts-surface");

  const selector = `.recharts-${axis}Axis-tick-labels .recharts-cartesian-axis-tick-value`;
  await expect(chart.locator(selector)).toHaveText(expected);

  const { bounds, boxes } = await chart.evaluate((surface, ticks) => {
    const edges = (element: Element) => {
      const { top, bottom, left, right } = element.getBoundingClientRect();

      return { top, bottom, left, right };
    };

    return {
      bounds: edges(surface),
      boxes: [...surface.querySelectorAll(ticks)].map(edges),
    };
  }, selector);

  expect(boxes).toHaveLength(expected.length);

  for (const [index, box] of boxes.entries()) {
    const label = expected[index];
    expect(box.right, label).toBeGreaterThan(box.left);
    expect(box.bottom, label).toBeGreaterThan(box.top);
    expect(box.top, label).toBeGreaterThanOrEqual(bounds.top);
    expect(box.bottom, label).toBeLessThanOrEqual(bounds.bottom);
    expect.soft(box.left, label).toBeGreaterThanOrEqual(bounds.left);
    expect.soft(box.right, label).toBeLessThanOrEqual(bounds.right);

    const next = boxes[index + 1];

    if (next && axis === "y") {
      expect(box.top, label).toBeGreaterThan(next.bottom);
    }

    if (next && axis === "x") {
      expect(box.right, label).toBeLessThan(next.left);
    }
  }
}

async function verifyGiftDetails(
  page: Page,
  viewport: { mobile: boolean; width: number },
  status: Locator,
  positions: () => Promise<Positions>,
  before: Positions,
) {
  if (!viewport.mobile) {
    return;
  }

  const paidGift = page
    .getByRole("article", {
      name: "Gift to Community outreach partnership fund",
    })
    .filter({ has: page.getByRole("button", { name: /Download receipt/ }) });

  await expect(paidGift).toBeVisible();

  const recipient = paidGift.getByText("Community outreach partnership fund", {
    exact: true,
  });

  expect
    .soft(
      await recipient.evaluate((node) => node.scrollWidth - node.clientWidth),
    )
    .toBeLessThanOrEqual(1);
  await expect(paidGift.getByText("Card", { exact: true })).toBeVisible();
  const monthly = paidGift.getByRole("link", { name: "Monthly gift" });
  expect.soft((await monthly.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  const order = page.getByRole("combobox", { name: "Sort gifts" });

  if (viewport.width >= 768) {
    const detailRows = await paidGift
      .getByRole("term")
      .evaluateAll(
        (terms) =>
          new Set(
            terms.map((term) => Math.round(term.getBoundingClientRect().y)),
          ).size,
      );

    expect.soft(detailRows, "Tablet gift details fit in one row").toBe(1);
  } else {
    await status.focus();
    await order.evaluate((node) =>
      window.scrollBy(
        0,
        node.getBoundingClientRect().bottom - window.innerHeight,
      ),
    );
    await page.keyboard.press("Tab");
    await expect(order).toBeFocused();
    const nav = page.getByRole("navigation", { name: "Donor workspace" });

    const navTop = await nav.evaluate(
      (node) => node.getBoundingClientRect().top,
    );

    await expect
      .poll(() => order.evaluate((node) => node.getBoundingClientRect().bottom))
      .toBeLessThanOrEqual(navTop);
  }

  for (const [name, firstAmount] of [
    ["Lowest amount", "$25.00"],
    ["Highest amount", "$1,234.56"],
  ] as const) {
    await order.tap();
    const menu = page.locator('[data-slot="select-content"]');
    await waitForOverlayOpen(menu);
    await menu.getByRole("option", { name }).tap();
    await expect(menu).toBeHidden();
    await expect(order).toContainText(name);
    await expect(page.getByRole("article").first()).toContainText(firstAmount);
    expect(await positions()).toEqual(before);
  }
}

for (const viewport of [
  { width: 320, height: 640, mobile: true },
  { width: 390, height: 844, mobile: true },
  { width: 768, height: 1024, mobile: true },
  { width: 1024, height: 768, mobile: true },
  { width: 1440, height: 900, mobile: false },
]) {
  const months =
    viewport.width < 640
      ? "Feb Apr Jun Aug Oct Dec".split(" ")
      : "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");

  test.describe(`giving history at ${viewport.width}px`, () => {
    test.use({ isMobile: viewport.mobile, hasTouch: viewport.mobile });

    test("monthly chart fits large USD and ordinary CAD gifts", async ({
      page,
      storageState,
    }) => {
      await page.setViewportSize({
        width: viewport.width,
        height: viewport.height,
      });
      await page.clock.setFixedTime(new Date(year, 11, 15, 12));
      await ensureDonorSession(page, storageState);

      const gifts = [
        { ...donations[0], amount: 950_000, amountCents: 95_000_000 },
        {
          ...donations[0],
          id: "cad",
          receiptFile: undefined,
          currency: "CAD",
          amount: 285,
          amountCents: 28_500,
        },
      ];

      await page.route("**/api/donor/portal", (route) =>
        route.fulfill({ json: { portal: { donations: gifts } } }),
      );
      await page.goto("/donor-dashboard/history", {
        waitUntil: "domcontentloaded",
      });
      const currency = page.getByRole("combobox", { name: "Chart currency" });
      await expect(currency).toBeVisible({ timeout: 90_000 });
      await page.evaluate(() => document.fonts.ready);
      await verifyChartAxis(page, "y", ["$0", "$400K", "$800K", "$1.2M"]);
      await verifyChartAxis(page, "x", months);
      await currency.click();
      await page.getByRole("option", { name: "CAD" }).click();
      await verifyChartAxis(page, "y", ["CA$0", "CA$100", "CA$200", "CA$300"]);
      await verifyChartAxis(page, "x", months);
    });

    test("a fee counts in the paid total and stays out of the ranking of funds", async ({
      page,
      storageState,
    }) => {
      await page.setViewportSize({
        width: viewport.width,
        height: viewport.height,
      });
      await ensureDonorSession(page, storageState);

      const water = { id: "water", name: "Water Wells", type: "fund" } as const;

      const relief = {
        id: "relief",
        name: "Winter Relief",
        type: "fund",
      } as const;

      const gifts = [
        {
          ...donations[0],
          id: "water-with-fee",
          designation: { ...water, avatarUrl: null },
          fund: water,
          amount: 103.3,
          amountCents: 10_330,
          purposes: [{ ...water, amountCents: 10_000, keptCents: 10_000 }],
          feeCoverCents: 330,
        },
        {
          ...donations[0],
          id: "relief-no-fee",
          designation: { ...relief, avatarUrl: null },
          fund: relief,
          amount: 101,
          amountCents: 10_100,
        },
      ];

      await page.route("**/api/donor/portal", (route) =>
        route.fulfill({ json: { portal: { donations: gifts } } }),
      );
      await page.goto("/donor-dashboard/history", {
        waitUntil: "domcontentloaded",
      });

      const breakdown = page.getByRole("list", { name: "Gift to Water Wells" });
      await expect(breakdown.getByRole("listitem")).toHaveText([
        "Water Wells$100.00",
        "Processing fee$3.30",
      ]);
      await expect(page.getByText("$103.30", { exact: true })).toBeVisible();
      await expect(page.getByText("$204.30", { exact: true })).toBeVisible();
      await expect(
        page.getByText(
          "2 gifts to Winter Relief and Water Wells so far this year.",
        ),
      ).toBeVisible();
    });

    test("a split gift lists each purpose with its own amount", async ({
      page,
      storageState,
    }) => {
      await page.setViewportSize({
        width: viewport.width,
        height: viewport.height,
      });
      await ensureDonorSession(page, storageState);

      const split: HistoryLayoutDonation = {
        id: "history-layout-split",
        date: `${year}-01-20T10:00:00`,
        amountCents: 246_912,
        amount: 2469.12,
        currency: "USD",
        statementYear: year,
        status: "Paid",
        type: "One-Time",
        method: "Card",
        designation: {
          id: null,
          name: "2 purposes",
          type: "general",
          avatarUrl: null,
        },
        fund: null,
        missionary: null,
        purposes: [
          {
            id: "fund-outreach",
            name: "Community outreach partnership fund",
            type: "fund",
            amountCents: 123_456,
          },
          {
            id: "worker-jordan",
            name: "Jordan Hale",
            type: "missionary",
            amountCents: 113_456,
          },
        ],
        feeCoverCents: 10_000,
      };

      await page.route("**/api/donor/portal", (route) =>
        route.fulfill({ json: { portal: { donations: [split] } } }),
      );
      await page.goto("/donor-dashboard/history", {
        waitUntil: "domcontentloaded",
      });

      const purposes = page.getByRole("list", {
        name: "What this gift was for",
      });

      await expect(purposes).toBeVisible({ timeout: 90_000 });
      await expect(purposes.getByRole("listitem")).toHaveText([
        "Community outreach partnership fund$1,234.56",
        "Jordan Hale$1,134.56",
        "Processing fee$100.00",
      ]);
      await expect(
        page.getByRole("paragraph").filter({ hasText: /^2 purposes$/u }),
      ).toBeVisible();
      await page.evaluate(() => document.fonts.ready);

      const { cut, outside } = await purposes.evaluate((list) => {
        const frame = list.getBoundingClientRect();
        const parts = [...list.querySelectorAll("span")];

        return {
          cut: parts.filter((part) => part.scrollWidth > part.clientWidth + 1)
            .length,
          outside: parts.filter((part) => {
            const box = part.getBoundingClientRect();

            return (
              box.left < Math.max(0, frame.left - 1) ||
              box.right > Math.min(window.innerWidth, frame.right + 1)
            );
          }).length,
        };
      });

      expect(cut, "No purpose or amount is cut off").toBe(0);
      expect(outside, "Every purpose and amount stays in its list").toBe(0);
      expect(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <=
            document.documentElement.clientWidth,
        ),
        "The page does not scroll sideways",
      ).toBe(true);
    });

    test(`giving history keeps controls in place and excludes in-review and refunded gifts from the paid total at ${viewport.width}px`, async ({
      page,
      storageState,
    }) => {
      test.setTimeout(120_000);
      await page.setViewportSize({
        width: viewport.width,
        height: viewport.height,
      });

      await ensureDonorSession(page, storageState);

      const gifts: PromiseWithResolvers<void> = Promise.withResolvers();
      await page.route("**/api/donor/portal", async (route) => {
        await gifts.promise;
        await route.fulfill({
          json: {
            portal: { profile: { displayName: "Avery Donor" }, donations },
          },
        });
      });

      await page.goto("/donor-dashboard/history", {
        waitUntil: "domcontentloaded",
      });

      const search = page.getByRole("textbox", {
        name: "Search giving history",
      });

      const yearSelect = page.getByRole("combobox", { name: "Year" });
      const type = page.getByRole("button", { name: /^Type: / });
      const status = page.getByRole("button", { name: /^Status: / });
      const controls = [yearSelect, search, type, status];

      const positions = () =>
        Promise.all(
          controls.map((control) =>
            control.evaluate((element) => {
              const { x, y, width, height } = element.getBoundingClientRect();

              return {
                x: x + window.scrollX,
                y: y + window.scrollY,
                width,
                height,
              };
            }),
          ),
        );

      try {
        await expect(search).toBeVisible({ timeout: 90_000 });
        expect(
          await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
        ).toBe(viewport.mobile);
        await page.evaluate(() => document.fonts.ready);
        const before = await positions();
        gifts.resolve();
        await expect(
          page.getByRole("button", {
            name: `Download ${year} giving activity`,
          }),
        ).toBeVisible();
        await expect(
          page.getByText(`Paid in ${year}`).locator(".."),
        ).toContainText("$1,234.56");
        await verifyChartAxis(page, "y", ["$0", "$500", "$1K", "$1.5K"]);
        await expect(
          page.getByText(
            "Not counted: 1 received, awaiting review · 1 processing · 1 failed · 1 refunded.",
            { exact: true },
          ),
        ).toBeVisible();
        expect(await positions()).toEqual(before);

        await expect(
          page.getByText(/giving activity for Avery Donor/i),
        ).toBeVisible();
        await expect(
          page.getByText(
            /^Checks and bank transfers .*import aren’t shown yet/u,
          ),
        ).toBeVisible();
        const yearText = yearSelect.getByText(String(year), { exact: true });
        await expect(yearText).toBeVisible();
        expect
          .soft(
            await yearText.evaluate(
              (node) => node.scrollWidth <= node.clientWidth,
            ),
            "The entire selected year is readable",
          )
          .toBe(true);

        await verifyGiftDetails(page, viewport, status, positions, before);

        await page.route(`**/api/donor/statements/${year}`, (route) =>
          route.fulfill({
            contentType: "text/plain",
            headers: {
              "content-disposition": "attachment; filename=annual.txt",
            },
            body: "Not an official statement.",
          }),
        );
        const downloaded = page.waitForEvent("download");
        await page
          .getByRole("button", { name: `Download ${year} giving activity` })
          .press("Enter");
        expect((await downloaded).suggestedFilename()).toBe("annual.txt");

        const showsWhole = async (trigger: Locator, text: string) => {
          await expect(trigger).toHaveText(text);
          expect(
            await trigger.evaluate((button) => {
              const label = button.querySelector("span");

              return label !== null && label.scrollWidth <= label.clientWidth;
            }),
            `"${text}" fits its filter button`,
          ).toBe(true);
        };

        await type.click();
        await page
          .getByRole("menuitemradio", { name: "One-time gift" })
          .click();
        await page.keyboard.press("Escape");
        await expect(type).toHaveAccessibleName("Type: One-time gift");
        await showsWhole(type, "One-time");

        await type.click();
        await page.getByRole("menuitemradio", { name: "Monthly gift" }).click();
        await page.keyboard.press("Escape");
        await expect(type).toHaveAccessibleName("Type: Monthly gift");
        await showsWhole(type, "Monthly");

        await status.click();
        await page
          .getByRole("menuitemradio", { name: "Received, awaiting review" })
          .click();
        await page.keyboard.press("Escape");
        await expect(status).toHaveAccessibleName(
          "Status: Received, awaiting review",
        );
        await showsWhole(status, "Received");
        expect(await positions()).toEqual(before);

        await yearSelect.click();
        await page.getByRole("option", { name: String(year - 1) }).click();
        await expect(
          page.getByText(`Nothing to chart for ${year - 1}.`),
        ).toBeVisible();
        expect(await positions()).toEqual(before);
      } finally {
        gifts.resolve();
      }
    });
  });
}
