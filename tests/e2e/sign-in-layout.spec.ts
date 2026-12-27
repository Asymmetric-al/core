import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import { hideNextDevOverlay } from "./helpers/next-dev-overlay";

function buttonPosition(button: Locator) {
  return button.evaluate((node) => {
    const bounds = node.getBoundingClientRect();
    const label = node.querySelector("span");

    if (!label) {
      throw new Error("The submit label is missing.");
    }

    const text = label.getBoundingClientRect();

    return {
      y: bounds.y + window.scrollY,
      labelOffset: Math.abs(
        text.x + text.width / 2 - (bounds.x + bounds.width / 2),
      ),
    };
  });
}

test.use({ hasTouch: true, isMobile: true });

for (const [width, height] of [
  [320, 640],
  [390, 844],
] as const) {
  test(`sign-in stays within reach as demo access and feedback arrive at ${width}px`, async ({
    page,
  }) => {
    await hideNextDevOverlay(page.context());
    await page.setViewportSize({ width, height });
    let releaseDemo: () => void = () => undefined;

    const demo = new Promise<void>((resolve) => {
      releaseDemo = resolve;
    });

    let releaseSignIn: () => void = () => undefined;

    const signIn = new Promise<void>((resolve) => {
      releaseSignIn = resolve;
    });

    await page.route("**/api/auth/demo-account", async (route) => {
      await demo;
      await route.fulfill({ json: { roles: { donor: true } } });
    });
    await page.route("**/api/auth/sign-in", async (route) => {
      await signIn;
      await route.fulfill({
        status: 401,
        json: {
          error: "The email or password was incorrect. Please try again.",
        },
      });
    });
    const checking = page.waitForRequest("**/api/auth/demo-account");
    await page.goto("/login", { waitUntil: "domcontentloaded" });
    const email = page.getByLabel("Email", { exact: true });
    const password = page.getByLabel("Password", { exact: true });
    const reveal = page.getByRole("button", { name: "Show password" });
    const submit = page.getByRole("button", { name: "Sign in", exact: true });
    const register = page.getByRole("link", { name: "Register" });

    try {
      await checking;
      await expect(submit).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      const before = await buttonPosition(submit);
      expect.soft(before.labelOffset).toBeLessThan(0.5);

      for (const field of [email, password, reveal, register]) {
        const box = await field.boundingBox();
        expect.soft(box?.height).toBeGreaterThanOrEqual(44);
        expect.soft(box?.width).toBeGreaterThanOrEqual(44);
      }

      await reveal.tap();
      await expect(password).toHaveAttribute("type", "text");
      await page.getByRole("button", { name: "Hide password" }).tap();
      await expect(password).toHaveAttribute("type", "password");
      releaseDemo();
      const demoButton = page.getByRole("button", { name: "Demo access" });
      await expect(demoButton).toBeVisible();
      await expect.soft(register).toBeInViewport({ ratio: 1 });
      await expect.soft(demoButton).toBeInViewport({ ratio: 1 });
      expect.soft(await buttonPosition(submit)).toEqual(before);
      await email.fill("avery@example.test");
      await password.fill("example-only");
      await submit.tap();
      await expect(submit).toBeDisabled();
      expect.soft(await buttonPosition(submit)).toEqual(before);
      releaseSignIn();
      await expect(page.getByRole("main").getByRole("alert")).toContainText(
        "Please try again.",
      );
      await expect(submit).toBeEnabled();
      expect.soft(await buttonPosition(submit)).toEqual(before);
      await expect(password).toHaveAccessibleDescription(/incorrect/);
      await expect(page.getByRole("main").getByRole("alert")).toBeInViewport({
        ratio: 1,
      });
      await expect(demoButton).toBeInViewport({ ratio: 1 });
      expect(
        await page.evaluate(() => document.documentElement.scrollHeight),
      ).toBeLessThanOrEqual(height);
    } finally {
      releaseDemo();
      releaseSignIn();
    }
  });
}

test("marks the fields only when the email and password are refused (UI-076)", async ({
  page,
}) => {
  await hideNextDevOverlay(page.context());

  const answers = [
    {
      status: 503,
      json: {
        ok: false,
        code: "SIGN_IN_UNAVAILABLE",
        error: "Sign-in isn’t available right now. Try again in a few minutes.",
      },
    },
    {
      status: 401,
      json: {
        ok: false,
        code: "SIGN_IN_REFUSED",
        error: "We couldn’t sign you in with that email and password.",
      },
    },
  ];

  await page.route("**/api/auth/demo-account", (route) =>
    route.fulfill({ json: { roles: {} } }),
  );
  await page.route("**/api/auth/sign-in", (route) =>
    route.fulfill(answers.shift() ?? { status: 500 }),
  );
  const checking = page.waitForRequest("**/api/auth/demo-account");
  await page.goto("/login", { waitUntil: "domcontentloaded" });
  await checking;
  const email = page.getByLabel("Email", { exact: true });
  const password = page.getByLabel("Password", { exact: true });
  const submit = page.getByRole("button", { name: "Sign in", exact: true });
  const alert = page.getByRole("main").getByRole("alert");

  await email.fill("avery@example.test");
  await password.fill("example-only");
  await submit.tap();
  await expect(alert).toContainText("isn’t available right now");

  for (const field of [email, password]) {
    await expect(field).not.toHaveAttribute("aria-invalid", /.*/);
    await expect(field).toHaveAccessibleDescription(/available right now/);
  }

  await submit.tap();
  await expect(alert).toContainText("that email and password");

  for (const field of [email, password]) {
    await expect(field).toHaveAttribute("aria-invalid", "true");
    await expect(field).toHaveAccessibleDescription(/that email and password/);
  }
});

for (const [route, action, content] of [
  [
    "/register",
    "Sign in",
    (page: Page) => page.getByText(/start from your organization’s website/),
  ],
  [
    "/forgot-password",
    "Back to sign in",
    (page: Page) => page.getByLabel("Email", { exact: true }),
  ],
] as const) {
  test(`${route} keeps the return link and content easy to reach`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(route);
    const back = page.getByRole("link", { name: action, exact: true });
    await expect(back).toBeVisible();
    const shown = content(page);
    await expect(shown).toBeVisible();
    expect.soft((await shown.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    expect.soft((await back.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await back.tap();
    await expect(
      page.getByRole("button", { name: "Sign in", exact: true }),
    ).toBeVisible();
  });
}

test("opening password reset directly offers a link request instead of a password form (UI-092)", async ({
  page,
}) => {
  await page.goto("/forgot-password/reset");
  await expect(page).toHaveTitle(/^Reset your password(?: \||$)/);
  await expect(
    page.getByRole("heading", { name: "Open your reset link" }),
  ).toBeVisible();
  await expect(page.getByLabel("New password", { exact: true })).toHaveCount(0);
  await page.getByRole("link", { name: "Request a reset link" }).click();
  await expect(page).toHaveURL(/\/forgot-password$/);
  await expect(page.getByLabel("Email", { exact: true })).toBeVisible();
});
