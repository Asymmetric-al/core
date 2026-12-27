import { AxeBuilder } from "@axe-core/playwright";
import { instant } from "@next/playwright";
import { expect, test } from "@playwright/test";
import type { ConsoleMessage, Page, TestInfo } from "@playwright/test";

import { installDemoSessionInBrowser } from "./helpers/install-demo-session";
import {
  DEMO_TENANT_PREFIX,
  demoTenantPath,
  routePathname,
} from "./helpers/tenant-address";

/**
 * Run against the Missionary application with playwright.missionary.config.ts.
 * The full suite uses next dev and run-with-ci-env.mjs's non-production demo
 * fixture, not a provider session. Production rigs can run the account-links
 * case with INSTANT_NAV_RIG=1; NODE_ENV=production intentionally disables the
 * fixture. Authenticated /login redirects require a real Supabase user.
 */
async function expectStandaloneAccountFrame(page: Page) {
  // AppHeader is nested inside SidebarInset's main, so banner roles alone
  // would miss the original unwanted shell.
  await expect(page.locator("header, footer")).toHaveCount(0);
  await expect(page.locator('[data-slot="sidebar-wrapper"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="sidebar"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="sidebar-inset"]')).toHaveCount(0);
  await expect(page.getByTestId("account-menu")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Search missionary pages" }),
  ).toHaveCount(0);
  await expect(page.getByRole("main")).toHaveCount(1);
  await expect(page.locator("main main")).toHaveCount(0);
}

async function expectFullViewportMain(page: Page) {
  const viewport = page.viewportSize();

  if (!viewport) {
    throw new Error("Expected page viewport size");
  }

  const main = await page.getByRole("main").boundingBox();
  expect(main).not.toBeNull();

  if (!main) {
    throw new Error("Expected main landmark bounding box");
  }

  expect(main.x).toBe(0);
  expect(main.y).toBe(0);
  expect(main.width).toBe(viewport.width);
  expect(main.height).toBeGreaterThanOrEqual(viewport.height);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    viewport.width,
  );
}

async function capture(page: Page, testInfo: TestInfo, name: string) {
  const path = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path, fullPage: true });
  await testInfo.attach(name, { path, contentType: "image/png" });
}

/**
 * A workspace page under the tenant address: the proxy's landing, the role
 * gate and the document scope come before the chrome, which streams after
 * them, and `next dev` compiles the route on its first visit. So wait for
 * the document scope with a timeout long enough to compile, then assert the
 * chrome at the ordinary timeout (council round 1, A17).
 */
const WORKSPACE_READY_MS = 90_000;
const LOGIN_AND_WORKSPACE_FIRST_COMPILES_MS = 2 * WORKSPACE_READY_MS;
const DEMO_ACCESS_SHOWN_MS = 45_000;

test.describe.configure({ timeout: LOGIN_AND_WORKSPACE_FIRST_COMPILES_MS });

async function timePhase(phase: string, run: () => Promise<void>) {
  const timing = {
    type: "timing",
    description: `${phase} started, not finished`,
  };

  test.info().annotations.push(timing);
  const startedAt = Date.now();
  let verb = "stopped after";

  try {
    await run();
    verb = "took";
  } finally {
    timing.description = `${phase} ${verb} ${((Date.now() - startedAt) / 1000).toFixed(1)} s`;
  }
}

async function clickDemoAccess(page: Page) {
  const demoAccess = page.getByRole("button", { name: "Demo Access" });
  await expect(
    demoAccess,
    "Demo Access control not found on the sign-in page; it appears only after GET /api/auth/demo-account reports the demo account available",
  ).toBeVisible({ timeout: DEMO_ACCESS_SHOWN_MS });
  await demoAccess.click();
}

async function expectWorkspaceReady(page: Page) {
  await expect(page.locator("[data-tenant-scope]")).toHaveCount(1, {
    timeout: WORKSPACE_READY_MS,
  });
  // The server renders the scope marker and the chrome, so neither says the
  // page can be used, and `networkidle` can come before the page's code has
  // run: since a demo sign-in loads a new document (A17), a click or a key
  // right after it landed before hydration and was lost (council round 2,
  // AR12). React marks a node it has hydrated: wait for the chrome's own
  // control to carry that mark, then for two frames, after which its effects
  // (the keyboard shortcuts) have run.
  const chrome = page.getByRole("button", { name: "Search missionary pages" });
  await expect(chrome).toBeVisible({ timeout: WORKSPACE_READY_MS });
  await expect
    .poll(
      () =>
        chrome.evaluate((element) =>
          Object.keys(element).some((key) => key.startsWith("__reactFiber$")),
        ),
      { timeout: WORKSPACE_READY_MS },
    )
    .toBe(true);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            resolve();
          });
        });
      }),
  );
}

async function enterDemoWorkspace(page: Page, next = "/") {
  await timePhase("sign-in: login page", async () => {
    await page.goto(`/login?next=${encodeURIComponent(next)}`);
    await expect(page.getByRole("heading", { name: "Sign In" })).toBeVisible();
  });
  await timePhase("sign-in: Demo Access click", () => clickDemoAccess(page));
  await timePhase("sign-in: workspace ready", async () => {
    // Signed-in pages live under the demo organization's address (plan 5.2).
    await page.waitForURL(
      (url) =>
        url.pathname.startsWith(DEMO_TENANT_PREFIX) &&
        `${routePathname(url)}${url.search}` === next,
      { timeout: WORKSPACE_READY_MS },
    );
    await expectWorkspaceReady(page);
  });
  await expect(
    page.getByRole("button", { name: "Search missionary pages" }),
  ).toBeVisible();
}

const messageType = (message: ConsoleMessage) => message.type();

function watchHydrationErrors(page: Page) {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (
      messageType(message) === "error" &&
      /hydrat|did not match/i.test(message.text())
    ) {
      errors.push(message.text());
    }
  });
  page.on("pageerror", (error) => {
    if (/hydrat|did not match/i.test(error.message)) {
      errors.push(error.message);
    }
  });

  return errors;
}

async function openLogin(page: Page, rigActive: boolean) {
  if (rigActive) {
    // A static destination alone could pass with the testing API disabled.
    // Login's request-time content must stay deferred until lock release.
    await instant(
      page,
      async () => {
        await page.goto("/login");
        await expect(
          page.getByRole("status", { name: "Loading sign-in" }),
        ).toBeVisible();
        await expectStandaloneAccountFrame(page);
        await expect(
          page.getByRole("heading", { name: "Sign In" }),
        ).toHaveCount(0);
      },
      { baseURL: test.info().project.use.baseURL },
    );

    return;
  }

  await page.goto("/login");
}

async function openPasswordHelpFlow(
  page: Page,
  rigActive: boolean,
  openPasswordHelp: () => Promise<void>,
) {
  await (rigActive ? instant(page, openPasswordHelp) : openPasswordHelp());
}

for (const viewport of [
  { name: "desktop", width: 1280, height: 800 },
  { name: "mobile", width: 390, height: 844 },
]) {
  test(`anonymous login fills the ${viewport.name} viewport without workspace chrome`, async ({
    page,
  }, testInfo) => {
    const hydrationErrors = watchHydrationErrors(page);
    await page.setViewportSize(viewport);
    await page.goto("/login");
    await expect(
      page.getByRole("heading", { name: "Sign in", exact: true, level: 1 }),
    ).toBeVisible();
    await expect(page).toHaveTitle(/^Sign in \| /);
    await expectStandaloneAccountFrame(page);
    await expectFullViewportMain(page);
    await expect(page.getByLabel("Email", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
    await page.getByLabel("Email", { exact: true }).focus();
    await page.keyboard.press("Tab");
    await expect(
      page.getByRole("link", { name: "Forgot password?" }),
    ).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByLabel("Password", { exact: true })).toBeFocused();

    const accessibility = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();

    expect(accessibility.violations).toEqual([]);
    expect(hydrationErrors).toEqual([]);
    await capture(page, testInfo, `login-${viewport.name}`);
  });
}

async function verifyFirstPaint(
  page: Page,
  path: string,
  check: () => Promise<void>,
) {
  const errors = watchHydrationErrors(page);
  let releaseScripts: () => void = () => undefined;

  const scripts = new Promise<void>((resolve) => {
    releaseScripts = resolve;
  });

  await page.route(
    (url) => url.pathname.endsWith(".js"),
    async (route) => {
      await scripts;
      await route.continue();
    },
  );

  try {
    await page.goto(path, { waitUntil: "commit" });
    await check();
  } finally {
    releaseScripts();
  }

  await page.waitForLoadState("load");
  expect(errors).toEqual([]);
}

test.describe("workspace before scripts arrive", () => {
  test.use({
    reducedMotion: "reduce",
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });

  test("/boneyard/tasks paints its server content and hydrates without hiding it", async ({
    page,
  }) => {
    await verifyFirstPaint(page, "/boneyard/tasks", async () => {
      const task = page.getByRole("checkbox", {
        name: /Mark Follow up with Jordan Lee/,
      });

      await expect(task).toBeVisible({ timeout: WORKSPACE_READY_MS });
      expect
        .soft(
          await task.evaluate((el) =>
            el.checkVisibility({ checkOpacity: true }),
          ),
        )
        .toBe(true);
    });

    const actions = page.getByRole("button", {
      name: /Actions for Follow up with Jordan Lee/,
    });

    await actions.tap();
    await expect(
      page.getByRole("menuitem", { name: "Edit task" }),
    ).toBeVisible();
  });

  test("/donors paints its server content and hydrates without hiding it", async ({
    page,
    baseURL,
  }) => {
    const session = await installDemoSessionInBrowser(
      page,
      "missionary",
      baseURL,
    );

    expect(session.ok).toBe(true);
    await verifyFirstPaint(page, demoTenantPath("/donors"), async () => {
      const heading = page.getByRole("heading", {
        name: "Partners",
        exact: true,
      });

      await expect(heading).toBeVisible({ timeout: WORKSPACE_READY_MS });
      expect
        .soft(
          await heading.evaluate((el) =>
            el.checkVisibility({ checkOpacity: true }),
          ),
        )
        .toBe(true);
      const list = page.getByRole("status", { name: "Loading partners" });
      await expect(list).toBeVisible();
      expect
        .soft(
          await list
            .locator('[data-slot="skeleton"]')
            .first()
            .evaluate((el) => el.checkVisibility({ checkOpacity: true })),
        )
        .toBe(true);
    });
    await expectWorkspaceReady(page);
  });
});

test.describe("initial server account frame", () => {
  test.use({ javaScriptEnabled: false });

  for (const route of [
    { path: "/login", label: "Loading sign-in" },
    { path: "/register", label: "Loading registration" },
  ]) {
    test(`${route.path} streams a full-page fallback before the JavaScript swap`, async ({
      page,
    }, testInfo) => {
      await page.goto(route.path);
      // This is the real Next.js server Suspense fallback. With JavaScript
      // disabled the completed stream stays hidden and cannot replace it.
      await expect(
        page.getByRole("status", { name: route.label }),
      ).toBeVisible();
      await expect(page.getByRole("main")).toHaveAttribute("aria-busy", "true");
      await expectStandaloneAccountFrame(page);
      await expectFullViewportMain(page);
      await capture(page, testInfo, `${route.path.slice(1)}-server-fallback`);
    });
  }
});

test("account links preserve invitation-only registration and reach password reset", async ({
  page,
}) => {
  const rigActive = process.env.INSTANT_NAV_RIG === "1";

  await openLogin(page, rigActive);

  await expect(page.getByRole("heading", { name: "Sign In" })).toBeVisible();

  const openPasswordHelp = async () => {
    await page.getByRole("link", { name: "Forgot password?" }).click();
    await expect(
      page.getByRole("heading", { name: "Reset your password" }),
    ).toBeVisible();
    await expectStandaloneAccountFrame(page);
  };

  await openPasswordHelpFlow(page, rigActive, openPasswordHelp);

  await expect(page).toHaveURL(/\/forgot-password$/);
  await expect(
    page.getByRole("heading", { name: "Reset your password" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Send reset link" }),
  ).toBeVisible();
  await expectStandaloneAccountFrame(page);
  await page.getByRole("link", { name: "Back to sign in" }).click();
  await expect(page.getByRole("heading", { name: "Sign In" })).toBeVisible();
  await expectStandaloneAccountFrame(page);
  // Registration is by invitation, so sign-in says so instead of linking to
  // a page that only says registration is unavailable.
  await expect(
    page.getByRole("link", { name: "Register", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByText(
      "Missionary accounts are set up by invitation from your organization.",
    ),
  ).toBeVisible();
  // A direct or old /register link still lands on the invitation-only page.
  await page.goto("/register");
  await expect(
    page.getByRole("heading", { name: "Registration unavailable" }),
  ).toBeVisible();
  const registration = page.getByRole("main");
  await expect(registration.getByRole("status")).toHaveText(
    "Ask your administrator for an invitation to the missionary workspace.",
  );
  await expect(registration.getByText(/invitation/i)).toHaveCount(1);
  await expect(
    registration.getByText(/self-service registration/i),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Create Account" }),
  ).toHaveCount(0);
  await expectStandaloneAccountFrame(page);
  await page.getByRole("link", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Sign In" })).toBeVisible();
  await expectStandaloneAccountFrame(page);
});

test("protected deep links retain their validated destination through the authorized demo fixture", async ({
  page,
}, testInfo) => {
  const destination = "/settings?tab=account";
  await page.goto(destination);
  await expect(page).toHaveURL(/\/login\?next=/);
  expect(new URL(page.url()).searchParams.get("next")).toBe(destination);
  await expectStandaloneAccountFrame(page);
  await timePhase("deep-link sign-in: Demo Access click", () =>
    clickDemoAccess(page),
  );
  await timePhase("deep-link sign-in: workspace ready", async () => {
    await expect(page).toHaveURL(/\/settings\?tab=account$/, {
      timeout: WORKSPACE_READY_MS,
    });
    await expectWorkspaceReady(page);
  });
  await expect(page.getByTestId("account-menu")).toBeVisible();
  await expect(page.locator('[data-slot="sidebar"]')).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Search missionary pages" }),
  ).toBeVisible();
  await page.reload();
  await expect(page).toHaveURL(/\/settings\?tab=account$/);
  await expectWorkspaceReady(page);
  await expect(page.getByTestId("account-menu")).toBeVisible();
  await capture(page, testInfo, "fixture-protected-return");
});

test("mobile workspace sign-out removes sidebar portals and shortcuts and demo sign-in restores navigation", async ({
  page,
}, testInfo) => {
  const hydrationErrors = watchHydrationErrors(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await enterDemoWorkspace(page);
  await page.getByRole("button", { name: "Toggle Sidebar" }).click();
  await expect(
    page.getByRole("dialog", { name: "Sidebar", exact: true }),
  ).toBeVisible();
  await expect(page.getByTestId("account-menu")).toBeVisible();
  await capture(page, testInfo, "mobile-workspace-sidebar");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "Search missionary pages" }).click();
  await expect(
    page.getByRole("dialog", { name: "Missionary navigation" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "Toggle Sidebar" }).click();
  await page.getByTestId("account-menu").click();
  await page.getByTestId("auth-signout").click();
  await expect(page).toHaveURL(/\/login\?reason=signed_out$/);
  await expect(page.getByRole("heading", { name: "Sign In" })).toBeVisible();
  await expectStandaloneAccountFrame(page);
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.keyboard.press("Control+b");
  await expect(page.locator('[data-slot="sidebar"]')).toHaveCount(0);
  await timePhase("sign-back: Demo Access click", () => clickDemoAccess(page));
  await timePhase("sign-back: workspace ready", async () => {
    await expect(page).toHaveURL(new RegExp(`${DEMO_TENANT_PREFIX}$`));
    // A new document: wait until it can take the shortcut (AR12).
    await expectWorkspaceReady(page);
  });
  await page.keyboard.press("Control+k");
  await expect(
    page.getByRole("dialog", { name: "Missionary navigation" }),
  ).toBeVisible();
  expect(hydrationErrors).toEqual([]);
});

test("no-access preserves the session until a successful explicit switch and exposes pending failures", async ({
  page,
}, testInfo) => {
  await enterDemoWorkspace(page);
  const signOutRequests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/auth/signout") {
      signOutRequests.push(request.method());
    }
  });
  await page.goto("/no-access");
  await expect(page.getByRole("heading", { name: "No access" })).toBeVisible();
  await expectStandaloneAccountFrame(page);
  expect(signOutRequests).toEqual([]);

  let releaseFailure!: () => void;

  const pendingFailure = new Promise<void>((resolve) => {
    releaseFailure = resolve;
  });

  await page.route("**/api/auth/signout", async (route) => {
    await pendingFailure;
    await route.fulfill({
      status: 503,
      json: { error: "Unable to sign out. Please try again." },
    });
  });

  try {
    await page.getByRole("button", { name: "Switch account" }).click();
    await expect(
      page.getByRole("button", { name: "Signing out…" }),
    ).toBeDisabled();
    await expect(page).toHaveURL(/\/no-access$/);
    releaseFailure();
    await expect(
      page.getByRole("alert").filter({ hasText: "Unable to sign out" }),
    ).toHaveText("Unable to sign out. Please try again.");
    await expect(
      page.getByRole("button", { name: "Switch account" }),
    ).toBeEnabled();
    await expect(page).toHaveURL(/\/no-access$/);

    // The failed operation must not invalidate the authorized fixture session.
    const protectedResponse = await page.request.get(
      demoTenantPath("/settings"),
      { maxRedirects: 0 },
    );

    expect(protectedResponse.status()).toBe(200);
    await capture(page, testInfo, "no-access-signout-failure");
  } finally {
    releaseFailure();
    await page.unroute("**/api/auth/signout");
  }

  // Exercise the application's real sign-out handler on retry.
  const signOutResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/auth/signout" &&
      response.request().method() === "POST",
  );

  await page.getByRole("button", { name: "Switch account" }).click();
  expect((await signOutResponse).status()).toBe(200);
  await expect(page).toHaveURL(/\/login\?reason=signed_out$/);
  await expect(page.getByRole("heading", { name: "Sign In" })).toBeVisible();
  await expectStandaloneAccountFrame(page);
  // Existing fixture sign-out clears only its legacy cookie, so this verifies
  // the shared operation and UI redirect rather than provider revocation.
});

test("Boneyard keeps its capture frame while existing workspace help retains chrome", async ({
  page,
}, testInfo) => {
  await page.goto("/boneyard/tasks");
  await expect(page.getByRole("heading", { name: "Tasks" })).toBeVisible();
  await expect(page.locator('[data-slot="sidebar-wrapper"]')).toHaveCount(0);
  await expect(page.getByTestId("account-menu")).toHaveCount(0);
  await capture(page, testInfo, "boneyard-capture-frame");

  await enterDemoWorkspace(page, "/settings");
  await page.getByTestId("account-menu").click();
  await page
    .getByRole("menuitem", { name: "About this app", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "About this app" }),
  ).toBeVisible();
  await expect(page.locator('[data-slot="sidebar-wrapper"]')).toHaveCount(1);
  await expect(page.locator("header")).toHaveCount(1);
  // The workspace has no footer.
  await expect(page.locator("footer")).toHaveCount(0);
  await expect(page.getByTestId("account-menu")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Search missionary pages" }),
  ).toBeVisible();
});
