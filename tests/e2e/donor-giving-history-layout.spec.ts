import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { installDemoSessionInBrowser } from "./helpers/install-demo-session";

interface HistoryLayoutDonation {
  id: string;
  date: string;
  amount: number;
  status: string;
  type: string;
  method: string;
  designation: {
    name: string;
    type: string;
    avatarUrl: null;
  };
  fund: null;
  missionary: null;
  receiptFile?: {
    state: string;
    url: string;
  };
}

function createDeferred() {
  let resolveDeferred!: () => void;

  const promise = new Promise<void>((resolve) => {
    resolveDeferred = resolve;
  });

  return { promise, resolve: resolveDeferred };
}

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

const donations: HistoryLayoutDonation[] = [
  "Paid",
  "Received",
  "Processing",
  "Failed",
  "Refunded",
].map((status, index) => {
  const donation: HistoryLayoutDonation = {
    id: `history-layout-gift-${index}`,
    date: `${year}-01-15T10:00:00`,
    amount: index === 0 ? 1234.56 : 25,
    status,
    type: "Recurring",
    method: "Card",
    designation: {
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

for (const viewport of [
  { width: 390, height: 844, mobile: true },
  { width: 1440, height: 900, mobile: false },
]) {
  test.describe(`giving history at ${viewport.width}px`, () => {
    test.use({ isMobile: viewport.mobile, hasTouch: viewport.mobile });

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

      const gifts = createDeferred();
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
          page.getByText(/checks and bank transfers.*import/i),
        ).toBeVisible();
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

        await type.click();
        await page.getByRole("menuitemradio", { name: "Monthly gift" }).click();
        await page.keyboard.press("Escape");
        await expect(type).toHaveAccessibleName("Type: Monthly gift");

        await status.click();
        await page
          .getByRole("menuitemradio", { name: "Received, awaiting review" })
          .click();
        await page.keyboard.press("Escape");
        await expect(status).toHaveAccessibleName(
          "Status: Received, awaiting review",
        );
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
