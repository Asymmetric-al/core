import { expect, test } from "@playwright/test";
import type { Locator } from "@playwright/test";

import { installDemoSessionInBrowser } from "./helpers/install-demo-session";
import { hideNextDevOverlay } from "./helpers/next-dev-overlay";
import { waitForOverlayOpen } from "./helpers/overlay";
import { expectTouchTarget } from "./helpers/touch";

test.use({ hasTouch: true, isMobile: true });

test("gift totals, long updates and the chosen missionary fit on phones and tablets", async ({
  page,
}) => {
  await hideNextDevOverlay(page.context());
  await page.setViewportSize({ width: 320, height: 640 });
  const session = await installDemoSessionInBrowser(page, "donor");
  expect(session.ok).toBe(true);
  const person = "Rosemarie Fernanda Van Warmenhuizen-Smith";

  const title =
    "Sowing seeds for the GlobalFellowshipOutreachPartnership programme";

  const now = new Date().toISOString();
  const missionary = { id: "worker-1", name: person, avatarUrl: null };
  await page.route("**/api/donor/portal", (route) =>
    route.fulfill({
      json: {
        portal: {
          profile: { displayName: "Avery Brooks", avatarUrl: null },
          summary: { statementYears: [] },
          donations: [
            {
              id: "gift-1",
              amountCents: 12_345_678,
              amount: 123_456.78,
              status: "Paid",
              type: "One-Time",
              method: "Card",
              statementYear: new Date(now).getUTCFullYear(),
              date: now,
              currency: "USD",
              designation: { ...missionary, type: "missionary" },
              missionary,
              fund: null,
            },
          ],
          donationsComplete: true,
          recurringGifts: [],
          paymentMethods: [],
        },
      },
    }),
  );
  await page.route("**/api/donor/payment-methods", (route) =>
    route.fulfill({ json: { status: "unavailable", methods: [] } }),
  );

  const posts = [person, "Jordan Hale"].map((author, index) => ({
    id: `update-${index + 1}`,
    ministry_assignment_id: `worker-${index + 1}`,
    post_author_public_name: author,
    author: null,
    title: index === 0 ? title : "The new classroom",
    content: "<p>An update from the field.</p>",
    media: [],
    created_at: now,
    status: "published",
    post_type: index === 0 ? "Story" : "Update",
    like_count: 0,
    prayer_count: 0,
    comment_count: 0,
  }));

  await page.route(
    (url) => url.pathname === "/api/posts",
    (route) => route.fulfill({ json: { posts } }),
  );
  const heading = page.getByRole("heading", { name: title });

  const expectReadable = async (target: Locator) => {
    await expect(target).toBeVisible();
    expect
      .soft(
        await target.evaluate(
          (node) => node.scrollWidth <= node.clientWidth + 1,
        ),
      )
      .toBe(true);
  };

  await page.goto("/donor-dashboard");
  const total = page.getByText("$123,456.78", { exact: true });
  await expect(total).toBeVisible();
  await page.evaluate(() => document.fonts.ready);

  const lines = await total.evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);

    return range.getClientRects().length;
  });

  expect.soft(lines).toBe(1);
  const repeat = page.getByRole("link", { name: `Give to ${person} again` });
  await expect(repeat).toBeVisible();
  expect
    .soft(
      await repeat
        .getByText(`Give to ${person} again`)
        .evaluate((label) => label.scrollHeight <= label.clientHeight + 1),
    )
    .toBe(true);
  await expectReadable(heading);

  const recipient = page
    .getByRole("region", { name: "Who you support" })
    .getByText(person);

  await expectReadable(recipient);
  await page.setViewportSize({ width: 768, height: 1024 });

  const nameLines = await recipient.evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);

    return [...range.getClientRects()].map((rect) => rect.y);
  });

  expect.soft(new Set(nameLines).size).toBeLessThanOrEqual(3);
  expect.soft((await repeat.boundingBox())?.height).toBeLessThanOrEqual(68);
  const nextGift = page.getByText("None scheduled", { exact: true });
  await expect(nextGift).toBeVisible();
  await expect
    .poll(() =>
      total
        .or(nextGift)
        .evaluateAll(
          (values) =>
            values.length === 2 &&
            new Set(values.map((value) => value.getBoundingClientRect().top))
              .size === 1,
        ),
    )
    .toBe(true);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.getByRole("link", { name: "Read the full update" }).tap();
  const select = page.getByRole("combobox", { name: "Missionary" });
  await expect(select).toBeVisible();
  await expectReadable(heading);
  await select.tap();
  await waitForOverlayOpen(page.getByRole("listbox"));
  await page.getByRole("option", { name: person }).tap();
  const selected = select.getByText(person, { exact: true });
  await expectReadable(selected);
  await expectReadable(select);
  expect
    .soft(await select.evaluate((node) => node.getBoundingClientRect().right))
    .toBeLessThanOrEqual(320);
  await expect(page.getByRole("article")).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    320,
  );
});

test("all donor settings sections fit on a small phone and preserve an edit between tabs", async ({
  page,
}) => {
  await hideNextDevOverlay(page.context());
  await page.setViewportSize({ width: 320, height: 640 });
  const session = await installDemoSessionInBrowser(page, "donor");
  expect(session.ok).toBe(true);
  await page.route("**/api/donor/portal", (route) =>
    route.fulfill({
      json: {
        portal: {
          profile: {
            displayName: "Avery Brooks",
            email: "avery@example.test",
            avatarUrl: null,
          },
        },
      },
    }),
  );
  await page.goto("/donor-dashboard/settings");
  const tabs = page.getByRole("tablist", { name: "Settings sections" });
  await expect(tabs).toBeVisible();
  await page.evaluate(() => document.fonts.ready);

  for (const name of ["Profile", "Email & privacy", "Security"]) {
    const tab = tabs.getByRole("tab", { name });
    await expectTouchTarget(tab);
    expect
      .soft(await tab.evaluate((node) => node.getBoundingClientRect().right))
      .toBeLessThanOrEqual(320);
  }

  const firstName = page.getByRole("textbox", { name: "First name" });

  for (const name of ["First name", "Last name", "Phone"]) {
    await expectTouchTarget(page.getByRole("textbox", { name, exact: true }));
  }

  await firstName.fill("Marin");
  const security = tabs.getByRole("tab", { name: "Security" });
  await security.tap();
  await expect(security).toHaveAttribute("aria-selected", "true");
  await tabs.getByRole("tab", { name: "Profile" }).tap();
  await expect(firstName).toHaveValue("Marin");
});

test("an unlinked wallet points to giving without promising card storage or a Stripe portal", async ({
  page,
}) => {
  await hideNextDevOverlay(page.context());
  await page.setViewportSize({ width: 390, height: 844 });
  const session = await installDemoSessionInBrowser(page, "donor");
  expect(session.ok).toBe(true);
  await page.route("**/api/donor/portal", (route) =>
    route.fulfill({
      json: {
        portal: {
          organizationWebsiteHost: "harbor.example.org",
          donationsComplete: false,
          recurringGiftsComplete: false,
          paymentMethods: [
            {
              id: "history:card",
              label: "Historical card",
              source: "donation_history",
              stripeManaged: true,
              recurringGiftIds: [],
            },
          ],
        },
      },
    }),
  );
  await page.route("**/api/donor/payment-methods", (route) =>
    route.fulfill({ json: { status: "not_linked", methods: [] } }),
  );

  await page.goto("/donor-dashboard/wallet");
  const main = page.getByRole("main");
  const give = main.getByRole("link", { name: "Support our ministry" });
  await expect(give).toBeVisible();
  await expect(give).toHaveAttribute(
    "href",
    "https://harbor.example.org/#support-our-ministry",
  );
  await expect(main).not.toContainText(
    /Historical card|manage .*in Stripe|save a card for next time/i,
  );
  await expect(
    main.getByRole("button", { name: /manage payment methods/i }),
  ).toHaveCount(0);
});

for (const width of [320, 768, 1024, 1280]) {
  test(`donor navigation keeps every destination visible and tappable at ${width}px`, async ({
    page,
  }) => {
    await hideNextDevOverlay(page.context());
    await page.setViewportSize({ width, height: 800 });
    const session = await installDemoSessionInBrowser(page, "donor");
    expect(session.ok).toBe(true);
    await page.route("**/api/donor/portal", (route) =>
      route.fulfill({
        json: {
          portal: {
            profile: { displayName: "Avery Brooks", avatarUrl: null },
            recurringGifts: [],
          },
        },
      }),
    );
    await page.route("**/api/donor/payment-methods", (route) =>
      route.fulfill({ json: { status: "unavailable", methods: [] } }),
    );
    await page.goto("/donor-dashboard/wallet");
    const nav = page.getByRole("navigation", { name: "Donor workspace" });

    const account = page.getByRole("button", {
      name: "Account menu for AB Avery Brooks",
    });

    await expect(account).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await expect(nav.getByRole("link")).toHaveCount(5);

    const clippedLabels = await nav
      .getByRole("link")
      .evaluateAll((links) =>
        links
          .filter((link) =>
            [...link.querySelectorAll("span")].some(
              (part) =>
                part.clientWidth > 0 && part.scrollWidth > part.clientWidth,
            ),
          )
          .map((link) => link.textContent),
      );

    expect.soft(clippedLabels).toEqual([]);
    expect
      .soft(await page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(width);
    expect
      .soft(
        await account.evaluate((node) => node.getBoundingClientRect().right),
      )
      .toBeLessThanOrEqual(width);
    const banner = page.getByRole("banner");
    await expectTouchTarget(
      banner.getByRole("link", { name: /donor portal/i }),
    );
    await expectTouchTarget(banner.getByRole("link", { name: "Settings" }));
    await expectTouchTarget(account);

    const names = account.getByText("Avery Brooks", { exact: true });

    const labelFits = await names.evaluateAll((labels) =>
      labels.some((label) => {
        const range = document.createRange();
        range.selectNodeContents(label);

        return (
          label.getBoundingClientRect().width > 0 &&
          range.getBoundingClientRect().width <=
            label.getBoundingClientRect().width
        );
      }),
    );

    expect.soft(labelFits).toBe(width >= 1024);

    const footer = page.getByRole("contentinfo");

    for (const name of ["Privacy", "Terms", "Help"]) {
      await expectTouchTarget(footer.getByRole("link", { name }));
    }

    await account.tap();
    await expect(
      page.getByRole("menuitem", { name: "Sign out" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toBeHidden();
  });
}
