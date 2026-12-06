import { expect, test } from "@playwright/test";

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

  test("with giving off, checkout on Core's name offers no payment: its config answers 503 before it reads anyone, and a demo session, which is no verified sign-in, is asked to sign in and makes no donate post", async ({
    page,
  }) => {
    const session = await installDemoSessionInBrowser(page, "donor");
    if (!session.ok) {
      requireDemoSetup(
        `Donor demo session unavailable: POST /api/auth/demo-account returned ${session.status}.`,
      );
    }
    const donatePosts: string[] = [];
    const configPosts: string[] = [];
    page.on("request", (request) => {
      if (request.method() !== "POST") return;
      const path = new URL(request.url()).pathname;
      if (path === "/api/donate") donatePosts.push(request.url());
      if (path === "/api/checkout/config") configPosts.push(request.url());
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
    const config = await page.evaluate(async () => {
      const response = await fetch("/api/checkout/config", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          targets: [{ missionaryId: "20000000-0000-0000-0000-000000000001" }],
          surface: "donor_account",
        }),
      });
      return { status: response.status, body: await response.json() };
    });
    expect(config).toEqual({
      status: 503,
      body: { error: "giving_unavailable" },
    });
    expect(donatePosts).toHaveLength(0);
  });
});
