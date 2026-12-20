import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { z } from "zod";

import {
  DEMO_AUTH_CONTRACT,
  requireSetupUnder,
} from "./helpers/fixture-contract";
import { installDemoSessionInBrowser } from "./helpers/install-demo-session";

const requireDemoSetup = requireSetupUnder(
  DEMO_AUTH_CONTRACT,
  test,
  process.env,
);

const checkoutConfigErrorSchema = z.object({
  error: z.string(),
});

async function requireDonorDemoSession(page: Page) {
  const session = await installDemoSessionInBrowser(page, "donor");

  if (!session.ok) {
    requireDemoSetup(
      `Donor demo session unavailable: POST /api/auth/demo-account returned ${session.status}.`,
    );
  }

  return session;
}

test.describe("Checkout by touch", () => {
  test.use({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 320, height: 640 },
  });

  test("the amount and fee choice have full tap targets and the label changes the choice", async ({
    page,
  }) => {
    const session = await requireDonorDemoSession(page);
    test.skip(!session.synthetic, "This check uses the local sign-in prompt.");
    await page.goto(
      "/checkout?amount=100&missionary_id=20000000-0000-0000-0000-000000000001",
    );
    const amount = page.getByRole("textbox", { name: "Amount (USD)" });
    const fee = page.getByRole("checkbox", { name: /Add the card fee/ });

    const label = page.getByText(
      "Add the card fee so the full amount reaches the ministry",
      { exact: true },
    );

    await expect(amount).toHaveValue("100.00");
    await expect(fee).toBeVisible();
    expect
      .soft((await amount.boundingBox())?.height)
      .toBeGreaterThanOrEqual(44);
    expect.soft((await label.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await label.tap();
    await expect(fee).toBeChecked();
    await label.tap();
    await expect(fee).not.toBeChecked();
    await expect(amount).toHaveValue("100.00");
  });
});

test.describe("Donation flow", () => {
  test("signed-out checkout goes to sign-in, keeps the gift, and never reaches payment UI or API", async ({
    page,
  }) => {
    const donateApiRequests: string[] = [];

    page.on("request", (request) => {
      const requestUrl = new URL(request.url());

      if (requestUrl.pathname === "/api/donate") {
        donateApiRequests.push(request.url());
      }
    });

    await page.goto(
      "/checkout?amount=100&workerId=miss-001&missionary_id=20000000-0000-0000-0000-000000000001&fund_id=40000000-0000-0000-0000-000000000001",
      {
        waitUntil: "domcontentloaded",
      },
    );

    await page.waitForURL((url) => url.pathname === "/login");
    const redirectedUrl = new URL(page.url());
    expect(redirectedUrl.searchParams.get("next")).toBe(
      "/checkout?amount=100&workerId=miss-001&missionary_id=20000000-0000-0000-0000-000000000001&fund_id=40000000-0000-0000-0000-000000000001",
    );
    await expect(page.getByText(/sign in to finish your gift/i)).toBeVisible();
    await expect(page.getByRole("heading", { name: /your gift/i })).toHaveCount(
      0,
    );
    await expect(
      page.getByRole("heading", { name: /secure payment/i }),
    ).toHaveCount(0);
    expect(donateApiRequests).toHaveLength(0);
  });

  test("with giving off, checkout on Core's name offers no payment: its config answers 503, and a synthetic demo session, which is no verified sign-in, is asked to sign in and makes no donate post", async ({
    page,
  }) => {
    const session = await requireDonorDemoSession(page);

    test.skip(
      !session.synthetic,
      "This run's demo session is a verified sign-in; the verified case covers it.",
    );
    const donatePosts: string[] = [];
    const configPosts: string[] = [];
    page.on("request", (request) => {
      if (request.method() !== "POST") {
        return;
      }

      const path = new URL(request.url()).pathname;

      if (path === "/api/donate") {
        donatePosts.push(request.url());
      }

      if (path === "/api/checkout/config") {
        configPosts.push(request.url());
      }
    });

    await page.goto(
      "/checkout?amount=100&missionary_id=20000000-0000-0000-0000-000000000001",
    );

    await expect(page).toHaveURL(/\/checkout/);
    await expect(
      page.getByRole("link", { name: "Sign in to give from your account" }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /^Give \$/ })).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: /secure payment/i }),
    ).toHaveCount(0);
    expect(configPosts).toHaveLength(0);

    const configRaw = await page.evaluate(async () => {
      const response = await fetch("/api/checkout/config", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          targets: [{ missionaryId: "20000000-0000-0000-0000-000000000001" }],
          surface: "donor_account",
        }),
      });

      return { status: response.status, text: await response.text() };
    });

    expect({
      status: configRaw.status,
      body: checkoutConfigErrorSchema.parse(JSON.parse(configRaw.text)),
    }).toEqual({
      status: 503,
      body: { error: "giving_unavailable" },
    });
    expect(donatePosts).toHaveLength(0);
  });

  test("with giving off, a verified demo session on Core's name is told giving is unavailable: each config post answers 503, and it makes no donate post", async ({
    page,
  }) => {
    const session = await requireDonorDemoSession(page);

    test.skip(
      session.synthetic,
      "This run's demo session is synthetic, not a verified sign-in; the synthetic case covers it.",
    );
    const donatePosts: string[] = [];
    const configAnswers: number[] = [];
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        new URL(request.url()).pathname === "/api/donate"
      ) {
        donatePosts.push(request.url());
      }
    });
    page.on("response", (response) => {
      if (
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === "/api/checkout/config"
      ) {
        configAnswers.push(response.status());
      }
    });

    await page.goto(
      "/checkout?amount=100&missionary_id=20000000-0000-0000-0000-000000000001",
    );

    await expect(page).toHaveURL(/\/checkout/);
    await expect(
      page.getByText(/Giving here is unavailable right now\./),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Sign in to give from your account" }),
    ).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Give \$/ })).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: /secure payment/i }),
    ).toHaveCount(0);
    expect(configAnswers).not.toHaveLength(0);
    expect(configAnswers.filter((status) => status !== 503)).toEqual([]);
    expect(donatePosts).toHaveLength(0);
  });
});
