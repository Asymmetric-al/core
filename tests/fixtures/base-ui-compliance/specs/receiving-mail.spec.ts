import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { ConsoleMessage, Page, Route } from "@playwright/test";
import { z } from "zod";

import { RECEIVING_NOT_SET_UP } from "../../receiving-status";

const CHECKED_AT = "2026-12-30T09:00:00.000Z";
const DOMAIN = "a-rather-long-name-for-support.help.example.org";

const ADDRESS =
  "https://admin.example.test/api/email/webhooks/resend/connection?id=00000000-0000-4000-8000-000000000001";

const consoleType = (message: ConsoleMessage) => message.type();

const PROVED = {
  ...RECEIVING_NOT_SET_UP,
  revision: 3,
  reason: "no_signed_address",
  keyHint: "wxyz",
  account: { outcome: "same", checkedAt: CHECKED_AT },
  signedAddress: ADDRESS,
  address: { outcome: "missing", checkedAt: CHECKED_AT, missingEvents: [] },
};

const domain = (state: string, isOnSharedPath = false) => ({
  name: DOMAIN,
  state,
  checkedAt: CHECKED_AT,
  isOnSharedPath,
  records: [
    {
      type: "MX",
      name: DOMAIN,
      value: "inbound-smtp.example-region-1.mail.example.test",
      priority: 10,
      status: "pending",
    },
  ],
});

const ready = (...items: ReturnType<typeof domain>[]) => ({
  ...PROVED,
  revision: 5,
  state: "ready",
  reason: null,
  address: { outcome: "ready", checkedAt: CHECKED_AT, missingEvents: [] },
  domains: { checkedAt: CHECKED_AT, isComplete: true, items },
});

const STOPPED = {
  ...ready(domain("failed"), { ...domain("ready"), name: "example.org" }),
  state: "paused",
  reason: "paused",
  pausedReason: "compromised",
  keyHint: null,
  account: null,
  movedDomains: ["example.org"],
  waitingMessages: 2,
  heldMessages: 1,
  lookupSince: CHECKED_AT,
  lastMessageAt: CHECKED_AT,
  lastRefusedAt: "2026-12-30T10:00:00.000Z",
};

const CONNECTED = {
  success: true,
  connected: true,
  sendReady: true,
  persisted: true,
  apiKeyHint: "abcd",
  validatedAt: CHECKED_AT,
  defaultFromEmail: `giving@${DOMAIN}`,
  defaultFromName: "Giving",
  replyToEmail: null,
  inboundProof: { status: "proved", domain: DOMAIN, provedAt: CHECKED_AT },
  senderIdentities: [],
  domainAuthentication: [],
  deliverabilityScore: 100,
  warnings: [],
};

const change = z.object({
  revision: z.int(),
  change: z.string(),
  domain: z.string().optional(),
});

class MailApi {
  status: object = RECEIVING_NOT_SET_UP;
  after: object | null = null;
  isPasswordFresh = false;
  readonly changes: z.infer<typeof change>[] = [];
  readonly problems: string[] = [];

  async install(page: Page) {
    page.on("pageerror", (error) => this.problems.push(error.message));
    page.on("console", (message) => {
      if (
        consoleType(message) === "error" &&
        !message.text().includes("the server responded with a status of 403")
      ) {
        this.problems.push(message.text());
      }
    });
    await page.route("**/api/**", (route) => this.answer(route));
  }

  private async answer(route: Route) {
    const request = route.request();
    const { pathname } = new URL(request.url());

    switch (`${request.method()} ${pathname}`) {
      case "GET /api/email/connect": {
        await route.fulfill({ json: CONNECTED });
        break;
      }

      case "GET /api/email/receiving": {
        await route.fulfill({ json: this.status });
        break;
      }

      case "POST /api/email/receiving/domains/check": {
        this.status = this.after ?? this.status;
        await route.fulfill({ json: { outcome: "missing" } });
        break;
      }

      case "POST /api/email/receiving/change": {
        this.changes.push(change.parse(request.postDataJSON()));
        await this.answerChange(route);
        break;
      }

      case "POST /api/admin/staff-session/password": {
        this.isPasswordFresh = true;
        await route.fulfill({ json: { ok: true } });
        break;
      }

      default: {
        this.problems.push(
          `Unexpected request: ${request.method()} ${pathname}`,
        );
        await route.abort();
      }
    }
  }

  private async answerChange(route: Route) {
    if (!this.isPasswordFresh) {
      await route.fulfill({
        status: 403,
        headers: { "x-asym-fresh-proof": "required" },
        json: {
          error: "Confirm your password to continue.",
          code: "FRESH_PROOF_REQUIRED",
        },
      });

      return;
    }

    this.status = this.after ?? this.status;
    await route.fulfill({ json: { outcome: "done" } });
  }
}

async function open(page: Page, api: MailApi, isDark: boolean) {
  await page.goto("/receiving-mail.html");
  await page.evaluate(
    (dark) => document.documentElement.classList.toggle("dark", dark),
    isDark,
  );
  await expect(
    page.getByRole("heading", { name: "Receiving mail" }),
  ).toBeVisible();
  expect(api.problems).toEqual([]);
}

const fits = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth <=
      document.documentElement.clientWidth,
  );

async function expectAccessible(page: Page) {
  await page.evaluate(async () => {
    await Promise.allSettled(
      document
        .getAnimations()
        .filter(
          (animation) =>
            animation.effect?.getComputedTiming().iterations !== Infinity,
        )
        .map((animation) => animation.finished),
    );
  });
  expect(await fits(page)).toBe(true);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
}

test("every state of receiving mail is readable, named and fits the screen", async ({
  page,
}, testInfo) => {
  const isDark = testInfo.project.use.colorScheme === "dark";
  const api = new MailApi();
  await api.install(page);

  const states: [string, object, string][] = [
    ["off", { ...RECEIVING_NOT_SET_UP, isOn: false }, "Not available here yet"],
    ["key", RECEIVING_NOT_SET_UP, "Save and check"],
    ["address", PROVED, "Add your address at Resend"],
    ["records", ready(domain("pending")), "Waiting for DNS"],
    [
      "new-key",
      {
        ...ready(domain("ready")),
        movedDomains: [DOMAIN],
        waitingKeyHint: "efgh",
        domains: {
          checkedAt: CHECKED_AT,
          isComplete: false,
          items: [domain("unknown")],
        },
      },
      "It takes over once a check confirms it.",
    ],
    ["stopped", STOPPED, "The receiving key was stopped"],
  ];

  const size = page.viewportSize();

  for (const [name, status, text] of states) {
    api.status = status;
    await open(page, api, isDark);
    await expect(page.getByText(text, { exact: true })).toBeVisible();
    await expect(
      page.locator("#receiving-mail").getByRole("status"),
    ).toHaveCount(1);
    await expectAccessible(page);
    await page.screenshot({
      path: testInfo.outputPath(`receiving-${name}.png`),
      fullPage: true,
    });
    await page.setViewportSize({ width: 320, height: 640 });
    expect(await fits(page)).toBe(true);
    await page.setViewportSize(size ?? { width: 1280, height: 844 });
  }

  expect(api.problems).toEqual([]);
});

test("a move survives the password prompt and ends at the heading, by keyboard alone", async ({
  page,
}, testInfo) => {
  const api = new MailApi();
  api.status = ready(domain("not_moved", true));
  api.after = {
    ...ready(domain("ready")),
    revision: 6,
    movedDomains: [DOMAIN],
  };
  await api.install(page);
  await open(page, api, testInfo.project.use.colorScheme === "dark");

  await page.getByRole("button", { name: `Move ${DOMAIN}` }).focus();
  await page.keyboard.press("Enter");

  const dialog = page.getByRole("alertdialog", {
    name: `Move mail for ${DOMAIN}?`,
  });

  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await expectAccessible(page);
  await page.screenshot({ path: testInfo.outputPath("receiving-move.png") });
  await dialog.getByRole("button", { name: "Move mail" }).focus();
  await page.keyboard.press("Enter");

  const prompt = page.getByRole("dialog", { name: "Confirm your identity" });
  await expect(prompt).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("receiving-proof.png") });
  await expect(prompt.getByLabel("Current password")).toBeFocused();
  await page.keyboard.type("a password");
  await page.keyboard.press("Enter");

  const confirmed = page.getByRole("dialog", { name: "Identity confirmed" });
  await confirmed.getByRole("button", { name: "Done" }).press("Enter");
  await expect(confirmed).toBeHidden();
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByText("Confirm your password to continue."),
  ).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Move mail" })).toBeFocused();
  await page.keyboard.press("Enter");

  await expect(dialog).toBeHidden();
  await expect(
    page.getByRole("heading", { name: "Receiving mail" }),
  ).toBeFocused();
  await expect(
    page.getByText("Mail to this domain comes in through your own"),
  ).toBeVisible();
  expect(api.changes).toEqual([
    { revision: 5, change: "move_domain", domain: DOMAIN },
    { revision: 5, change: "move_domain", domain: DOMAIN },
  ]);
  expect(api.problems).toEqual([]);
});

test("Escape leaves everything as it was and returns to the button", async ({
  page,
}, testInfo) => {
  const api = new MailApi();
  api.status = { ...ready(domain("ready")), movedDomains: [DOMAIN] };
  await api.install(page);
  await open(page, api, testInfo.project.use.colorScheme === "dark");

  for (const name of ["Stop key now", "Remove receiving"]) {
    const opener = page.getByRole("button", { name });
    await opener.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("alertdialog")).toBeVisible();
    await expectAccessible(page);
    await page.screenshot({
      path: testInfo.outputPath(
        `${name.toLowerCase().replaceAll(" ", "-")}.png`,
      ),
    });
    await page.keyboard.press("Escape");
    await expect(page.getByRole("alertdialog")).toBeHidden();
    await expect(opener).toBeFocused();
  }

  expect(api.changes).toEqual([]);
  expect(api.problems).toEqual([]);
});

test("a long disconnect review fits a short screen and keeps both actions reachable", async ({
  page,
}, testInfo) => {
  const api = new MailApi();
  api.status = {
    ...STOPPED,
    movedDomains: Array.from(
      { length: 40 },
      (_, index) => `${index}.${DOMAIN}`,
    ),
  };
  await api.install(page);
  await page.setViewportSize({ width: 320, height: 320 });
  await open(page, api, testInfo.project.use.colorScheme === "dark");
  const trigger = page.getByRole("button", { name: "Disconnect" });
  await trigger.press("Enter");
  const dialog = page.getByRole("alertdialog");
  const cancel = dialog.getByRole("button", { name: "Cancel" });
  await expect(cancel).toBeFocused();
  await expect(cancel).toBeInViewport();
  await page.keyboard.press("Tab");
  const confirm = dialog.getByRole("button", { name: "Disconnect" });
  await expect(confirm).toBeFocused();
  await expect(confirm).toBeInViewport();
  expect(
    await dialog.evaluate(
      (node) =>
        node.scrollWidth <= node.clientWidth &&
        node.scrollHeight > node.clientHeight,
    ),
  ).toBe(true);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  expect(api.problems).toEqual([]);
});

test("offline confirmation never queues removal for reconnect", async ({
  page,
  context,
}, testInfo) => {
  const api = new MailApi();
  api.status = STOPPED;
  await api.install(page);
  await open(page, api, testInfo.project.use.colorScheme === "dark");
  const trigger = page.getByRole("button", { name: "Remove receiving" });
  await trigger.press("Enter");
  const dialog = page.getByRole("alertdialog");
  await context.setOffline(true);
  await dialog.getByRole("button", { name: "Remove receiving" }).press("Enter");
  await expect(dialog.getByText(/nothing was sent/i)).toBeVisible();
  await expectAccessible(page);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();

  const refreshed = page.waitForResponse((response) =>
    response.url().endsWith("/api/email/receiving"),
  );

  await context.setOffline(false);
  await refreshed;
  await expect(trigger).toBeEnabled();
  expect(api.changes).toEqual([]);
  expect(api.problems).toEqual([]);
});

test("the last domain can disappear without losing its explanation or keyboard focus", async ({
  page,
}, testInfo) => {
  const api = new MailApi();
  api.status = ready(domain("not_moved", true));
  api.after = ready();
  await api.install(page);
  await open(page, api, testInfo.project.use.colorScheme === "dark");
  await page.getByRole("button", { name: `Check ${DOMAIN}` }).press("Enter");
  const problem = page.getByRole("alert").filter({ hasText: DOMAIN });
  await expect(problem).toContainText("Add it there");
  await expect(problem).toBeFocused();
  await expectAccessible(page);
  expect(api.problems).toEqual([]);
});
