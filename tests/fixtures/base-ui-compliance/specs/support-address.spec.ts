import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import {
  desk,
  destinations,
  details,
  domain,
  live,
  proved,
  review,
  SETUP_ID,
} from "../../../unit/apps/admin/features/support-hub/address-fixture";
import type { OpenReview } from "../../../unit/apps/admin/features/support-hub/address-fixture";

const SETUPS = "/api/admin/support/address-setups";
const DOMAIN = "arathernamedsupport.helpdesk.church.example";
const INBOX = "Care for everybody who writes to the whole organization";
const RECORDS = `DNS records of ${DOMAIN}`;
const CHECKED_AT = "2026-12-29T08:55:00.000Z";

const setup = live({
  path: "new",
  publicAddress: `care@${DOMAIN}`,
  mailService: null,
  receivingAddress: `care@${DOMAIN}`,
});

const connection = {
  state: "ready",
  reason: null,
  domains: [domain({ name: DOMAIN })],
} as const;

const stored = details({
  setup,
  forwards: false,
  obstacle: null,
  goesTo: { inboxId: "care", byDomainRule: false },
  mailbox: null,
  route: proved(),
  connection: { ...connection, domains: [...connection.domains] },
  records: [
    {
      type: "MX",
      name: DOMAIN,
      value: "inbound-smtp.example-region-1.mail.example.test",
      priority: 10,
      status: "verified",
      checkedAt: CHECKED_AT,
    },
  ],
});

async function open(page: Page, change: Partial<OpenReview>, isDark: boolean) {
  const inboxes = [
    { id: "care", name: INBOX, address: null, activeSetupId: SETUP_ID },
  ];

  const answers = new Map([
    [SETUPS, JSON.stringify(desk({ inboxes }))],
    [`${SETUPS}/${SETUP_ID}`, JSON.stringify(stored)],
    [
      `${SETUPS}/${SETUP_ID}/review`,
      JSON.stringify(review({ setup, ...change })),
    ],
    ["/api/email/reply-destinations", JSON.stringify(destinations())],
  ]);

  await page.route("**/api/**", async (route) => {
    const body = answers.get(new URL(route.request().url()).pathname);

    await route.fulfill({
      status: body === undefined ? 404 : 200,
      contentType: "application/json",
      body: body ?? JSON.stringify({ error: "Not found." }),
    });
  });
  await page.goto("/support-address.html");
  await page.evaluate(
    (dark) => document.documentElement.classList.toggle("dark", dark),
    isDark,
  );
}

const overflow = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );

test("the settings of a live address with long names fit a narrow screen", async ({
  page,
}, testInfo) => {
  await open(
    page,
    {
      olderMail: {
        count: 2,
        onItsWay: 0,
        more: false,
        oldestAt: CHECKED_AT,
        until: "2026-12-29T10:00:00.000Z",
      },
    },
    testInfo.project.use.colorScheme === "dark",
  );

  const records = page.getByRole("button", { name: RECORDS });
  await expect(records).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("button", { name: "Let them in" })).toBeVisible();
  await page.setViewportSize({ width: 320, height: 640 });
  expect(await overflow(page)).toBe(0);

  await records.press("Enter");
  await expect(records).toHaveAttribute("aria-expanded", "true");
  await expect(records).toBeFocused();
  expect(await overflow(page)).toBe(0);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.screenshot({
    path: testInfo.outputPath("address-settings.png"),
    fullPage: true,
  });
});

test("a problem with another inbox links there without widening the page", async ({
  page,
}, testInfo) => {
  await open(
    page,
    { unmet: [{ outcome: "address_in_use", inboxId: "care" }] },
    testInfo.project.use.colorScheme === "dark",
  );

  const link = page.getByRole("link", { name: `Open the ${INBOX} inbox` });
  await expect(link).toBeVisible();
  await page.setViewportSize({ width: 320, height: 640 });
  expect(await overflow(page)).toBe(0);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});
