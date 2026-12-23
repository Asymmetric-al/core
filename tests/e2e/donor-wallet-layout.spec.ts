import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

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

    const confirmPause = page.getByRole("button", { name: "Confirm pause" });
    const onDate = page.getByRole("radio", { name: "Resume on a date" });
    const myself = page.getByRole("radio", { name: "I’ll resume it myself" });

    async function checkLayout(step: string) {
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);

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
        "Paused. Resumes on Apr 20, 2027. Next gift May 10, 2027.",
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
