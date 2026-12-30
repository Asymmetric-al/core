import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { compileTailwindCss } from "./helpers/compile-tailwind-css";

const root = process.cwd();

const bundleState = {
  directory: "",
  javascript: "",
  monthlyGift: "",
  css: "",
};

test.beforeAll(async () => {
  bundleState.directory = await mkdtemp(
    path.join(os.tmpdir(), "core-wallet-layout-"),
  );
  const bundle = path.join(bundleState.directory, "fixture.js");
  execFileSync(
    "bun",
    ["--no-env-file", "tests/e2e/fixtures/build-donor-wallet.mjs", bundle],
    { cwd: root, stdio: "pipe", timeout: 30_000 },
  );
  bundleState.javascript = await readFile(bundle, "utf-8");
  const monthlyGift = path.join(bundleState.directory, "monthly-gift.js");
  execFileSync(
    "bun",
    [
      "--no-env-file",
      "tests/e2e/fixtures/build-donor-wallet.mjs",
      monthlyGift,
      "tests/e2e/fixtures/donor-monthly-gift.tsx",
    ],
    { cwd: root, stdio: "pipe", timeout: 30_000 },
  );
  bundleState.monthlyGift = await readFile(monthlyGift, "utf-8");
  bundleState.css = await compileTailwindCss(
    path.join(root, "packages/ui/styles/globals.css"),
  );
});

test.afterAll(async () => {
  if (bundleState.directory) {
    await rm(bundleState.directory, { recursive: true, force: true });
  }
});

const cutOffControls = async (page: Page) =>
  await page.locator("button:visible, a:visible").evaluateAll((controls) =>
    controls
      .filter((control) => {
        const box = control.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(control);
        const words = range.getBoundingClientRect();

        return (
          box.width > 1 &&
          (words.left < box.left - 0.5 || words.right > box.right + 0.5)
        );
      })
      .map((control) => control.textContent),
  );

for (const theme of ["light", "dark"]) {
  for (const width of [320, 1280]) {
    for (const motion of ["reduce", "no-preference"] as const) {
      test(`wallet lists saved payment methods legibly in ${theme} at ${width}px with ${motion} motion`, async ({
        page,
      }) => {
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        // No network: the fixture seeds the wallet and portal queries.
        await page.route("**/*", (route) => route.abort());
        await page.setViewportSize({
          width,
          height: width === 320 ? 568 : 900,
        });
        await page.emulateMedia({ reducedMotion: motion });
        await page.setContent(
          `<!doctype html><html lang="en" class="${theme === "dark" ? "dark" : ""}"><head><meta charset="utf-8"><title>Wallet regression</title></head><body><div id="root"></div></body></html>`,
        );
        await page.addStyleTag({ content: bundleState.css });
        await page.addScriptTag({ content: bundleState.javascript });

        await expect(
          page.getByRole("heading", { name: "Payment methods", exact: true }),
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: "Manage payment methods" }),
        ).toBeVisible();

        const methods = page
          .getByRole("list", { name: "Saved payment methods" })
          .locator(":scope > li");

        await expect(methods).toHaveCount(3);

        const visa = page.getByRole("listitem", {
          name: "Visa ending in 4242",
        });

        await expect(visa.getByText("Default", { exact: true })).toBeVisible();
        await expect(visa.getByText("Nairobi Water Wells")).toBeVisible();
        await expect(visa.getByText("$120.00 a quarter")).toBeVisible();
        await expect(
          page
            .getByRole("listitem", { name: "Mastercard ending in 5454" })
            .getByText("Expired", { exact: true }),
        ).toBeVisible();

        // Long gift and bank names wrap inside their card, never past it.
        for (const item of await methods.all()) {
          const fits = await item.evaluate((element) => {
            const card = element.getBoundingClientRect();

            return [...element.querySelectorAll("p, span")].every((node) => {
              const range = document.createRange();
              range.selectNodeContents(node);

              return [...range.getClientRects()].every(
                (rect) =>
                  rect.left >= card.left - 0.5 &&
                  rect.right <= card.right + 0.5,
              );
            });
          });

          expect(fits).toBe(true);
        }

        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
        ).toBeLessThanOrEqual(width);
        expect(errors).toEqual([]);
      });
    }
  }
}

const GIFT_PAGE = "http://127.0.0.1:9/donor-dashboard/pledges";
const GIFT_ID = "6f1d7c53-0a4b-4d38-9f0e-3c1f8f6d2a10";

const monthlyGift = {
  group_id: GIFT_ID,
  status: "active",
  revision: 4,
  ctrl_state: "managed",
  amount_cents: 7500,
  currency: "usd",
  lines: [
    {
      line_id: "0b7c5d1e-2f3a-4b6c-8d9e-0f1a2b3c4d5e",
      label: "The Okonkwo-Hernandez Family Literacy and Teacher Training Fund",
      amount_cents: 4000,
      is_fee_cover: false,
    },
    {
      line_id: "1b7c5d1e-2f3a-4b6c-8d9e-0f1a2b3c4d5e",
      label: "Ruth Example",
      amount_cents: 3500,
      is_fee_cover: false,
    },
  ],
  giving_tz: "America/New_York",
  anchor_date: "2026-11-10",
  next_date: "2027-02-10",
  following_date: "2027-03-10",
  skip: null,
  skipped_dates: [],
  can_skip: true,
  invoice_status: "paid",
  cover_fees: false,
  pm_brand: "visa",
  pm_last4: "4242",
  pm_exp_month: 5,
  pm_exp_year: 2031,
};

const skippedGift = {
  ...monthlyGift,
  revision: 5,
  can_skip: false,
  next_date: "2027-03-10",
  following_date: "2027-04-10",
  skip: { date: "2027-02-10", state: "confirmed" },
};

for (const { width, theme } of [
  { width: 320, theme: "light" },
  { width: 375, theme: "dark" },
  { width: 1280, theme: "light" },
]) {
  test(`a donor skips the next monthly gift by keyboard at ${width}px`, async ({
    page,
  }, testInfo) => {
    const errors: string[] = [];
    const sent: unknown[] = [];

    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/*", (route) => {
      const { pathname } = new URL(route.request().url());

      if (pathname === "/donor-dashboard/pledges") {
        return route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><html lang="en" class="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Recurring gifts</title></head><body><div id="root"></div></body></html>`,
        });
      }

      if (pathname === "/api/donor/recurring") {
        return route.fulfill({
          json: {
            commitments: [sent.length > 0 ? skippedGift : monthlyGift],
            nextCursor: null,
          },
        });
      }

      if (pathname === `/api/donor/recurring/${GIFT_ID}/skip`) {
        sent.push(route.request().postDataJSON());

        return route.fulfill({
          status: 202,
          json: { revision: 5, status: "active" },
        });
      }

      return route.abort();
    });
    await page.setViewportSize({ width, height: width === 1280 ? 900 : 640 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(GIFT_PAGE);
    await page.addStyleTag({ content: bundleState.css });
    await page.addScriptTag({ content: bundleState.monthlyGift });

    const skip = page.getByRole("button", { name: "Skip next gift" });
    const confirm = page.getByRole("button", { name: "Confirm skip" });

    async function checkLayout(step: string) {
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
      expect(
        await cutOffControls(page),
        "text that is wider than its button or link",
      ).toEqual([]);

      const { violations } = await new AxeBuilder({ page })
        .include("#root")
        .analyze();

      expect(violations.map((entry) => entry.id)).toEqual([]);
      await testInfo.attach(step, {
        body: await page.screenshot({ fullPage: true }),
        contentType: "image/png",
      });
    }

    await expect(skip).toBeVisible();
    await checkLayout("before");
    await skip.focus();
    await page.keyboard.press("Enter");

    await expect(confirm).toHaveAccessibleDescription(
      /^Skip your \$75\.00 gift on Feb 10, 2027 to The Okonkwo-Hernandez .* and Ruth Example\. You won’t owe it later\. Your next gift would then be on Mar 10, 2027\./,
    );
    await checkLayout("preview");

    const explained = page
      .locator("[tabindex='-1']")
      .filter({ hasText: "You won’t owe it later." });

    await expect(explained).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(confirm).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Back" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(skip).toBeFocused();
    expect(sent).toEqual([]);

    await page.keyboard.press("Enter");
    await expect(explained).toBeFocused();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");

    await expect(
      page.getByText("Your gift on Feb 10, 2027 will be skipped."),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "$75.00 a month" }),
    ).toBeFocused();
    await expect(skip).toHaveCount(0);
    await expect(page.getByText(/Next gifts in .*Mar 10, 2027/)).toBeVisible();
    expect(sent).toEqual([
      expect.objectContaining({ revision: 4, date: "2027-02-10" }),
    ]);
    await checkLayout("skipped");
    expect(errors).toEqual([]);
  });
}

const pausableGift = { ...monthlyGift, pause: null, can_pause: true };

const pausedGift = {
  ...pausableGift,
  revision: 5,
  can_skip: false,
  can_resume: true,
  next_date: "2027-05-10",
  following_date: "2027-06-10",
  pause: {
    state: "paused",
    starts_on: "2027-01-20",
    resumes_on: "2027-04-20",
  },
};

const resumingGift = {
  ...pausableGift,
  revision: 6,
  can_pause: false,
  can_skip: false,
  can_resume: false,
  pause: { state: "resume_requested", starts_on: null, resumes_on: null },
};

const pausePlan = {
  action: "pause",
  revision: 4,
  starts_on: "2027-01-20",
  resumes_on: "2027-04-20",
  ends_on: null,
  today_goes_through: false,
  today_stays_paused: false,
  first_paused: "2027-02-10",
  paused_count: 3,
  paused_dates: ["2027-02-10", "2027-03-10", "2027-04-10"],
  next_dates: ["2027-05-10", "2027-06-10", "2027-07-10"],
  final_date: null,
};

const resumePlan = {
  ...pausePlan,
  action: "resume",
  revision: 5,
  starts_on: null,
  resumes_on: null,
  ends_on: "2027-01-20",
  first_paused: null,
  paused_count: null,
  paused_dates: [],
  next_dates: ["2027-02-10", "2027-03-10", "2027-04-10"],
};

for (const { width, theme, text } of [
  { width: 320, theme: "light", text: 100 },
  { width: 375, theme: "dark", text: 100 },
  { width: 1280, theme: "light", text: 100 },
  { width: 375, theme: "light", text: 200 },
]) {
  test(`a donor pauses and resumes a monthly gift by keyboard at ${width}px with ${text}% text`, async ({
    page,
  }, testInfo) => {
    const errors: string[] = [];
    const reviewed: string[] = [];
    const sent: { path: string; body: unknown }[] = [];
    const states = [pausableGift, pausedGift, resumingGift];

    page.on("pageerror", (error) => errors.push(error.message));
    await page.clock.setFixedTime(new Date("2027-01-20T15:00:00Z"));
    await page.route("**/*", (route) => {
      const request = route.request();
      const { pathname, search } = new URL(request.url());

      if (pathname === "/donor-dashboard/pledges") {
        return route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><html lang="en" class="${theme}" style="font-size:${text}%"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Recurring gifts</title></head><body><div id="root"></div></body></html>`,
        });
      }

      if (pathname === "/api/donor/recurring") {
        return route.fulfill({
          json: { commitments: [states[sent.length]], nextCursor: null },
        });
      }

      const action = pathname.replace(`/api/donor/recurring/${GIFT_ID}/`, "");

      if (action !== "pause" && action !== "resume") {
        return route.abort();
      }

      if (request.method() === "GET") {
        reviewed.push(`${action}${search}`);

        return route.fulfill({
          json: action === "pause" ? pausePlan : resumePlan,
        });
      }

      sent.push({ path: action, body: request.postDataJSON() });

      return route.fulfill({
        status: 202,
        json: { revision: 4 + sent.length },
      });
    });
    await page.setViewportSize({ width, height: width === 1280 ? 900 : 640 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(GIFT_PAGE);
    await page.addStyleTag({ content: bundleState.css });
    await page.addScriptTag({ content: bundleState.monthlyGift });

    const heading = page.getByRole("heading", { name: "$75.00 a month" });

    const pause = page.getByRole("button", {
      name: "Pause monthly gift",
      exact: true,
    });

    const confirmPause = page.getByRole("button", { name: "Pause giving" });
    const onDate = page.getByRole("radio", { name: "Resume on a date" });
    const myself = page.getByRole("radio", { name: "I’ll resume it myself" });

    async function checkLayout(step: string) {
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
      expect(
        await cutOffControls(page),
        "text that is wider than its button or link",
      ).toEqual([]);

      const { violations } = await new AxeBuilder({ page })
        .include("#root")
        .analyze();

      expect(violations.map((entry) => entry.id)).toEqual([]);

      const low = await page
        .locator("#root button, #root label")
        .evaluateAll((controls) =>
          controls
            .filter((control) => control.getBoundingClientRect().height < 43.5)
            .map((control) => control.textContent),
        );

      expect(low).toEqual([]);
      await testInfo.attach(step, {
        body: await page.screenshot({ fullPage: true }),
        contentType: "image/png",
      });
    }

    await expect(pause).toBeVisible();
    await checkLayout("before");
    await pause.focus();
    await page.keyboard.press("Enter");

    await expect(
      page.getByText("When should your gift start again?"),
    ).toBeFocused();
    await expect(onDate).not.toBeChecked();
    await expect(myself).not.toBeChecked();
    await expect(confirmPause).toBeDisabled();
    await page.keyboard.press("Tab");
    await expect(onDate).toBeFocused();
    await expect(onDate).not.toBeChecked();
    await page.keyboard.press("Space");
    await expect(onDate).toBeChecked();
    await checkLayout("calendar");

    const today = page.getByRole("button", { name: /January 21, 2027/ });

    await today.focus();
    await page.keyboard.press("PageDown");
    await page.keyboard.press("PageDown");
    await page.keyboard.press("PageDown");
    await page.keyboard.press("ArrowLeft");
    await expect(
      page.getByRole("button", { name: /April 20, 2027/ }),
    ).toBeFocused();
    expect(reviewed).toEqual([]);
    await expect(confirmPause).toBeDisabled();
    await page.keyboard.press("Enter");

    await expect(confirmPause).toBeEnabled();
    await expect(confirmPause).toHaveAccessibleDescription(
      /^Pause your monthly gift of \$75\.00: The Okonkwo-Hernandez .* \(\$40\.00\) and Ruth Example \(\$35\.00\)\. These gifts will not be taken: Feb 10, 2027, Mar 10, 2027, and Apr 10, 2027\. You won’t owe the paused gifts later\. Your gift resumes on Apr 20, 2027\. First gift after the pause: May 10, 2027, then Jun 10, 2027 and Jul 10, 2027\.$/,
    );
    expect(reviewed).toEqual(["pause?resumesOn=2027-04-20"]);
    await checkLayout("pause review");
    expect(sent).toEqual([]);

    await confirmPause.focus();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Back" })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Enter");

    await expect(
      page.getByText(
        "Paused — Resumes on Apr 20, 2027. Next gift May 10, 2027.",
      ),
    ).toBeVisible();
    await expect(heading).toBeFocused();
    await expect(
      page.getByRole("button", { name: "Change pause" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Skip next gift" }),
    ).toHaveCount(0);
    await checkLayout("paused");

    const resume = page.getByRole("button", { name: "Resume monthly gift" });
    const confirmResume = page.getByRole("button", { name: "Confirm resume" });

    await resume.focus();
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("heading", { name: "Resume your monthly gift" }),
    ).toBeFocused();
    await expect(confirmResume).toBeEnabled();
    await expect(confirmResume).toHaveAccessibleDescription(
      /^Next gift: \$75\.00 from visa ending in 4242 on Feb 10, 2027, then .* Nothing is charged now\.$/,
    );
    await checkLayout("resume review");
    await page.keyboard.press("Tab");
    await expect(confirmResume).toBeFocused();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect(resume).toBeFocused();
    expect(sent).toHaveLength(1);

    await page.keyboard.press("Enter");
    await expect(confirmResume).toBeEnabled();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect(
      page.getByText("Resume requested, being confirmed."),
    ).toBeVisible();
    await expect(heading).toBeFocused();
    expect(sent).toEqual([
      {
        path: "pause",
        body: {
          key: expect.any(String),
          revision: 4,
          startsOn: "2027-01-20",
          resumesOn: "2027-04-20",
        },
      },
      {
        path: "resume",
        body: {
          key: expect.any(String),
          revision: 5,
          endsOn: "2027-01-20",
        },
      },
    ]);
    expect(errors).toEqual([]);
  });
}

const NEXT_ID = "7f1d7c53-0a4b-4d38-9f0e-3c1f8f6d2a11";
const FUND_ID = "9f1d7c53-0a4b-4d38-9f0e-3c1f8f6d2a13";
const LONG_NAME = monthlyGift.lines[0]?.label ?? "";

const stoppedGift = {
  ...monthlyGift,
  status: "cancelled",
  next_date: null,
  following_date: null,
  can_skip: false,
  restart: "ready",
  restart_of: null,
  restarted_as: [],
};

const startedGift = {
  ...monthlyGift,
  group_id: NEXT_ID,
  amount_cents: 4000,
  lines: monthlyGift.lines.slice(0, 1),
  restart: "running",
  restart_of: { group_id: GIFT_ID, stopped_on: "2027-01-10" },
  restarted_as: [],
};

const startedAgain = {
  started_on: "2027-01-20",
  state: "running",
};

const STRIPE_STUB = `window.Stripe = () => {
  const element = (options) => {
    const handlers = {};
    return {
      on(name, handler) { handlers[name] = handler; return this; },
      once() { return this; },
      off() { return this; },
      mount(node) {
        node.textContent = "Card fields";
        setTimeout(() => handlers.ready && handlers.ready(), 0);
      },
      update() {}, unmount() {}, destroy() {}, focus() {},
    };
  };
  return {
    elements: () => ({
      create: (kind, options) => element(options),
      getElement: () => null,
      update() {},
      on() {},
      submit: async () => ({}),
    }),
    confirmPayment: async () => ({ paymentIntent: { status: "succeeded" } }),
    retrievePaymentIntent: async () => ({ paymentIntent: { status: "succeeded" } }),
    createToken() {}, createPaymentMethod() {}, confirmCardPayment() {},
    registerAppInfo() {}, _registerWrapper() {},
  };
};
window.Stripe.version = "fixture";`;

async function finishConfirmation(
  page: Page,
  pendingReads: number,
  checkLayout: (step: string) => Promise<void>,
) {
  if (pendingReads === 5) {
    const check = page.getByRole("button", { name: "Check again" });
    await check.waitFor({ state: "visible", timeout: 35_000 });
    await checkLayout("waiting");
    await check.focus();
    await page.keyboard.press("Enter");
  }

  const received = page.getByText("Your gift was received.");
  await expect(received).toBeVisible();
  await expect(
    page.getByRole("status").filter({ has: received }),
  ).toBeFocused();
}

for (const { width, theme, text } of [
  { width: 320, theme: "light", text: 100 },
  { width: 390, theme: "dark", text: 100 },
  { width: 1280, theme: "light", text: 100 },
  { width: 1280, theme: "dark", text: 100 },
  { width: 390, theme: "light", text: 200 },
]) {
  const pendingReads = width === 320 ? 5 : 1;

  test(`a donor starts a stopped monthly gift again by keyboard at ${width}px, ${theme}, with ${text}% text`, async ({
    page,
  }, testInfo) => {
    const errors: string[] = [];
    const asked: unknown[] = [];
    let notKnownYet = false;
    const checks: unknown[] = [];
    const sent: unknown[] = [];

    page.on("pageerror", (error) => errors.push(error.message));
    await page.clock.setFixedTime(new Date("2027-01-20T15:00:00Z"));
    await page.route("**/*", (route) => {
      const request = route.request();
      const { hostname, pathname } = new URL(request.url());

      if (hostname === "js.stripe.com") {
        return route.fulfill({
          contentType: "text/javascript",
          body: STRIPE_STUB,
        });
      }

      switch (pathname) {
        case "/donor-dashboard/pledges":
        case "/checkout": {
          return route.fulfill({
            contentType: "text/html",
            body: `<!doctype html><html lang="en" class="${theme}" style="font-size:${text}%"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Monthly gift</title></head><body><div id="root"></div></body></html>`,
          });
        }

        case "/api/donor/recurring": {
          return route.fulfill({
            json: {
              commitments:
                sent.length === 0
                  ? [stoppedGift]
                  : [
                      startedGift,
                      {
                        ...stoppedGift,
                        restarted_as: [
                          {
                            ...startedAgain,
                            group_id: NEXT_ID,
                          },
                        ],
                      },
                    ],
              nextCursor: null,
            },
          });
        }

        case "/api/checkout/restart": {
          asked.push(request.postDataJSON());

          return route.fulfill({
            json: {
              state: "ready",
              groupId: GIFT_ID,
              stoppedOn: "2027-01-10",
              currency: "usd",
              coverFees: false,
              wasAnonymous: true,
              hadFinalDate: true,
              restartedAs:
                sent.length === 0
                  ? []
                  : [
                      {
                        groupId: NEXT_ID,
                        startedFrom: GIFT_ID,
                        startedOn: startedAgain.started_on,
                        state: notKnownYet ? "unconfirmed" : startedAgain.state,
                        targets: [FUND_ID],
                      },
                    ],
              destinations: [
                {
                  fundId: FUND_ID,
                  amountCents: notKnownYet ? null : 4000,
                  open: true,
                  label: LONG_NAME,
                },
                { amountCents: 3500, open: false },
              ],
            },
          });
        }

        case "/api/checkout/config": {
          if (new URL(request.url()).searchParams.get("read") === "payment") {
            checks.push(request.postDataJSON());

            return route.fulfill({
              json: {
                state: checks.length <= pendingReads ? "pending" : "paid",
              },
            });
          }

          return route.fulfill({
            headers: { "X-Asym-Monthly-Start": "2027-01-20" },
            json: {
              publishableKey: "pk_test_fixture",
              connectedAccountId: "acct_fixture",
              wayBackHost: null,
              recipientName: LONG_NAME,
            },
          });
        }

        case "/api/auth/session": {
          return route.fulfill({
            json: { user: { id: "fixture-giver" } },
          });
        }

        case "/api/donate/recurring": {
          sent.push(request.postDataJSON());

          return route.fulfill({
            json: {
              intakeId: NEXT_ID,
              clientSecret: "pi_fixture_secret_fixture",
              connectedAccountId: "acct_fixture",
              amountCents: 4000,
              anchorDate: "2027-01-20",
            },
          });
        }

        default: {
          return route.abort();
        }
      }
    });
    await page.setViewportSize({ width, height: width === 1280 ? 900 : 640 });
    await page.emulateMedia({ reducedMotion: "reduce" });

    async function visit(address: string) {
      await page.goto(new URL(address, GIFT_PAGE).href);
      await page.addStyleTag({ content: bundleState.css });
      await page.addScriptTag({ content: bundleState.monthlyGift });
    }

    async function checkLayout(step: string) {
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
      expect(
        await cutOffControls(page),
        "text that is wider than its button or link",
      ).toEqual([]);

      const { violations } = await new AxeBuilder({ page })
        .include("#root")
        .analyze();

      expect(violations.map((entry) => entry.id)).toEqual([]);
      await testInfo.attach(step, {
        body: await page.screenshot({ fullPage: true }),
        contentType: "image/png",
      });
    }

    await visit("/donor-dashboard/pledges");

    const again = page.getByRole("link", { name: "Start this gift again" });

    await expect(again).toBeVisible();
    await expect(
      page.getByText(
        "Each destination starts again as its own monthly gift, one at a time.",
      ),
    ).toBeVisible();
    expect((await again.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await page.keyboard.press("Tab");
    await expect(again).toBeFocused();
    await checkLayout("stopped gift");

    await expect(again).toHaveAttribute("href", `/checkout?restart=${GIFT_ID}`);
    await visit(`/checkout?restart=${GIFT_ID}`);

    const start = page.getByRole("button", {
      name: `Start ${LONG_NAME} again`,
    });

    await expect(start).toBeVisible();
    await expect(page.getByRole("listitem")).toHaveCount(2);
    await expect(
      page.getByText("Giving here is unavailable right now."),
    ).toBeVisible();
    expect((await start.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await checkLayout("destinations");
    await page.keyboard.press("Tab");
    await expect(start).toBeFocused();
    await page.keyboard.press("Enter");

    const give = page.getByRole("button", { name: "Give $40.00 monthly" });

    await expect(give).toBeEnabled();
    await expect(
      page.locator("[tabindex='-1']").filter({
        hasText:
          "This is a new monthly gift. The one that stopped on Jan 10, 2027",
      }),
    ).toBeFocused();
    await expect(
      page.getByText(
        "Your next three gift dates are Feb 20, 2027, Mar 20, 2027 and Apr 20, 2027 (UTC).",
      ),
    ).toBeVisible();
    await expect(
      page.getByText("This one has none and runs until you stop it."),
    ).toBeVisible();
    await checkLayout("review");
    expect(sent).toEqual([]);
    await give.focus();
    await page.keyboard.press("Enter");

    await expect(
      page.getByText(
        "We're confirming your payment. You don't need to pay again.",
      ),
    ).toBeVisible();
    await finishConfirmation(page, pendingReads, checkLayout);
    expect(checks[0]).toMatchObject({ intakeId: NEXT_ID, monthly: true });
    expect(checks).toEqual(
      Array.from({ length: pendingReads + 1 }, () => checks[0]),
    );
    expect(sent).toEqual([
      expect.objectContaining({
        lines: [{ fundId: FUND_ID, amountCents: 4000 }],
        restart: { groupId: GIFT_ID, known: [] },
        isAnonymous: true,
      }),
    ]);
    await checkLayout("started again");

    const next = page.getByRole("button", {
      name: "Start another destination",
    });

    await next.focus();
    await page.keyboard.press("Enter");
    await expect(
      page.getByText("Started again on Jan 20, 2027."),
    ).toBeVisible();
    await start.focus();
    await page.keyboard.press("Enter");
    await expect(
      page.getByText(
        "This gift, or one linked to it, was started again on Jan 20, 2027, and that gift is running.",
      ),
    ).toBeVisible();
    await expect(give).toHaveCount(0);
    await checkLayout("asks once more");

    const other = page.getByRole("button", {
      name: "Choose another destination",
    });

    await other.focus();
    await page.keyboard.press("Enter");
    await expect(
      page.locator("[tabindex='-1']").filter({
        hasText: "Your earlier gift had 2 destinations.",
      }),
    ).toBeFocused();

    notKnownYet = true;
    await visit(`/checkout?restart=${GIFT_ID}`);
    await start.focus();
    await page.keyboard.press("Enter");
    await expect(
      page.getByText(
        "A new gift was started from this one, or from one linked to it, on Jan 20, 2027, and its first payment isn't confirmed yet.",
      ),
    ).toBeVisible();
    await checkLayout("first payment not known");
    await page
      .getByRole("button", { name: "Start another monthly gift" })
      .press("Enter");
    await expect(
      page.getByRole("textbox", { name: "Amount (USD)" }),
    ).toHaveValue("");
    await expect(other).toBeVisible();
    await checkLayout("amount not known");

    await visit("/donor-dashboard/pledges");

    const after = page.getByRole("link", {
      name: "Started again on Jan 20, 2027",
    });

    await expect(after).toBeVisible();
    await checkLayout("history");
    await after.focus();
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("heading", { name: "$40.00 a month" }),
    ).toBeFocused();
    await page
      .getByRole("link", { name: "Follows the gift stopped on Jan 10, 2027" })
      .press("Enter");
    await expect(
      page.getByRole("heading", { name: "$75.00 a month" }),
    ).toBeFocused();
    expect(asked).toEqual([
      { groupId: GIFT_ID },
      { groupId: GIFT_ID },
      { groupId: GIFT_ID },
    ]);
    expect(errors).toEqual([]);
  });
}
