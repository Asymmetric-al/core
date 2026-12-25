import { expect, test } from "@playwright/test";

import { installDemoSessionInBrowser } from "./helpers/install-demo-session";

test.describe("Donor giving history (live query)", () => {
  test("phone history keeps long gift names, monthly amounts and the receipt within reach", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    const { ok, status } = await installDemoSessionInBrowser(page, "donor");
    expect(ok, `donor demo session failed with status ${status}`).toBeTruthy();
    const year = new Date().getFullYear();
    const recipient = "พันธกิจน้ำสะอาดเพื่อครอบครัว Community Water";

    const gift = {
      id: "long-name",
      date: `${year}-03-02T10:00:00`,
      amount: 80,
      amountCents: 8000,
      currency: "USD",
      refundedAmountCents: 1200,
      designation: { type: "fund", name: recipient, avatarUrl: null },
      missionary: null,
      fund: null,
      type: "One-Time",
      method: "Bank account (ACH)",
      status: "Paid",
      receiptFile: {
        state: "ready",
        url: "/api/donor/receipt-files/long-name",
      },
      statementYear: year,
    };

    await page.route("**/api/donor/portal", (route) =>
      route.fulfill({
        json: {
          portal: {
            donations: [
              gift,
              {
                ...gift,
                id: "reversed",
                designation: { ...gift.designation, name: "Reversed gift" },
                status: "Reversed",
                reversedAmountCents: 8000,
                refundedAmountCents: 0,
                receiptFile: undefined,
              },
              {
                ...gift,
                id: "void-import",
                amount: 0,
                amountCents: 0,
                refundedAmountCents: 0,
                designation: { ...gift.designation, name: "Imported gift" },
                method: "Recorded outside Asym",
                status: "Voided",
                receiptFile: undefined,
                statementYear: null,
              },
            ],
            donationsComplete: true,
          },
        },
      }),
    );
    await page.goto("/donor-dashboard/history");
    const card = page.getByRole("article", { name: `Gift to ${recipient}` });
    await expect(card).toBeVisible();
    await expect(
      card.getByText("Partially refunded", { exact: true }),
    ).toBeVisible();
    await expect(
      card.getByText("$12.00 refunded", { exact: true }),
    ).toBeVisible();
    await expect(card.getByText("$68.00 net", { exact: true })).toBeVisible();

    const reversed = page.getByRole("article", {
      name: "Gift to Reversed gift",
    });

    await expect(reversed.getByText("Reversed", { exact: true })).toBeVisible();
    await expect(reversed.getByText("No receipt due")).toBeVisible();
    await expect(
      reversed.getByText("$80.00 reversed", { exact: true }),
    ).toBeVisible();
    const voided = page.getByRole("article", { name: "Gift to Imported gift" });
    await expect(voided.getByText("Voided", { exact: true })).toBeVisible();
    await expect(voided.getByText("$0.00", { exact: true })).toBeVisible();
    const amounts = page.getByRole("button", { name: "Monthly amounts" });
    await amounts.focus();
    await page.keyboard.press("Enter");
    await expect(amounts).toBeFocused();
    await expect(
      page
        .getByRole("table", { name: `Paid gifts by month in ${year}` })
        .getByRole("row", { name: "March $68.00" }),
    ).toBeVisible();

    const receipt = card.getByRole("button", {
      name: /^Download net receipt for .*, \$68\.00$/,
    });

    await receipt.focus();
    await expect(receipt).toBeFocused();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(320);
    expect(
      await card.evaluate((el) => el.getBoundingClientRect().right),
    ).toBeLessThanOrEqual(320);
    expect(
      await receipt.evaluate((el) => el.getBoundingClientRect().right),
    ).toBeLessThanOrEqual(320);
  });

  test("a filtered list says the year summary stays the same", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    const { ok, status } = await installDemoSessionInBrowser(page, "donor");
    expect(ok, `donor demo session failed with status ${status}`).toBeTruthy();
    const year = new Date().getFullYear();

    const gift = (id: string, name: string, month: number) => ({
      id,
      date: `${year}-${String(month).padStart(2, "0")}-10T10:00:00`,
      amount: 50,
      amountCents: 5000,
      currency: "USD",
      designation: { id: null, type: "fund", name, avatarUrl: null },
      missionary: null,
      fund: null,
      type: "One-Time",
      method: "Card",
      status: "Paid",
      statementYear: year,
    });

    await page.route("**/api/donor/portal", (route) =>
      route.fulfill({
        json: {
          portal: {
            donations: [
              gift("jordan-1", "Jordan Hale", 1),
              gift("jordan-2", "Jordan Hale", 2),
              gift("wells", "Nairobi Water Wells", 3),
            ],
            donationsComplete: true,
          },
        },
      }),
    );
    await page.goto("/donor-dashboard/history");

    const total = page
      .getByText(`Paid in ${year}`, { exact: true })
      .locator("xpath=following-sibling::div[1]");

    const cue = page.getByText(
      `Search and filters change only the list below. The ${year} summary stays the same.`,
    );

    const search = page.getByRole("textbox", {
      name: "Search giving history",
    });

    await expect(total).toHaveText("$150.00");
    await expect(cue).toBeHidden();

    const searchTop = await search.evaluate(
      (node) => node.getBoundingClientRect().top,
    );

    await search.fill("jordan");
    await expect(
      page.getByRole("status").filter({ hasText: `2 gifts match in ${year}` }),
    ).toBeAttached();
    await expect(total).toHaveText("$150.00");
    await expect(cue).toBeVisible();
    await expect(
      page.getByText(/Checks and bank transfers.*after the latest import/),
    ).toBeVisible();
    expect(
      await search.evaluate((node) => node.getBoundingClientRect().top),
    ).toBe(searchTop);

    await search.fill("");
    await expect(cue).toBeHidden();
  });

  test("resolves giving history UI after navigation", async ({ page }) => {
    const { ok, status } = await installDemoSessionInBrowser(page, "donor");

    expect(ok, `donor demo session failed with status ${status}`).toBeTruthy();

    await page.goto("/donor-dashboard/history", {
      waitUntil: "domcontentloaded",
      timeout: 120_000,
    });
    await expect(
      page
        .getByTestId("giving-history-live")
        .or(page.getByTestId("giving-history-unlinked")),
    ).toBeVisible({ timeout: 90_000 });
  });
});
