import AxeBuilder from "@axe-core/playwright";
import {
  expect,
  test,
  type Page,
  type Request,
  type Route,
} from "@playwright/test";

import {
  signInAs,
  signsInThroughStub,
  tenantPath,
  TENANTS,
} from "./helpers/tenant-address";

const STUB_URL = process.env.E2E_SUPABASE_STUB_URL ?? null;
const MINUTE = 60_000;
const ACTIVITY = "/api/auth/activity";
const STUB_LIMIT_MS = 15_000;

test.beforeEach(({}, testInfo) => {
  test.skip(
    testInfo.project.name !== "admin-boneyard",
    "Mission Control surface project only",
  );
  test.skip(
    !signsInThroughStub,
    "the idle limit needs a real session: a production build against the Supabase stub",
  );
});

async function stub(route: "reset" | "clock", body: object = {}) {
  const response = await fetch(new URL(`/__stub/${route}`, STUB_URL!), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(STUB_LIMIT_MS),
  });
  if (!response.ok) throw new Error(`stub ${route}: ${response.status}`);
}

function isActivitySignal(request: Request) {
  return (
    request.method() === "POST" && new URL(request.url()).pathname === ACTIVITY
  );
}

async function openHome(page: Page) {
  await stub("reset");
  await page.clock.install({ time: Date.now() });
  await signInAs(page, "admin", "demoAdmin", test.info().project.use.baseURL!);
  await page.goto(tenantPath(TENANTS.demo, "/"));
  await expect(
    page.getByRole("heading", { level: 1, name: "Mission Control" }),
  ).toBeVisible();
  await untilTheShellHasHydrated(page);
}

async function untilTheShellHasHydrated(page: Page) {
  await page.waitForFunction(() => {
    const main = document.getElementById("mission-control-content");
    return (
      main !== null &&
      Object.keys(main).some((key) => key.startsWith("__reactFiber$"))
    );
  });
}

async function passTime(page: Page, ms: number) {
  await stub("clock", { advanceMs: ms });
  await page.clock.fastForward(ms);
}

function warning(page: Page) {
  return page.getByRole("alertdialog", { name: "Are you still there?" });
}

test("an unattended tab with timers and prefetched links is signed out at 60 minutes", async ({
  page,
}) => {
  const signals: string[] = [];
  page.on("request", (request) => {
    if (isActivitySignal(request)) signals.push(request.url());
  });
  await openHome(page);
  await expect(page.locator("main a[href]").first()).toBeVisible();

  await passTime(page, 30 * MINUTE);
  await page.evaluate(() => {
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await passTime(page, 25 * MINUTE);
  await expect(warning(page)).toBeVisible();

  await passTime(page, 5 * MINUTE + 5_000);
  await expect(page).toHaveURL(/\/login(?:\?|$)/);
  await expect(
    page.getByRole("heading", { level: 1, name: "Sign in" }),
  ).toBeVisible();
  expect(signals).toEqual([]);
});

async function workForTenMoreMinutes(page: Page, minute: number) {
  await passTime(page, 10 * MINUTE);
  const heading = page.getByRole("heading", {
    level: 1,
    name: "Mission Control",
  });
  const [signal] = await Promise.all([
    page.waitForResponse((response) => isActivitySignal(response.request())),
    heading.click(),
  ]);
  expect(signal.status(), `the signal at minute ${minute}`).toBe(200);
  const deadlines = await signal.json();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const sent = localStorage.getItem("asym-staff-activity-sent");
        return sent ? JSON.parse(sent).deadlines : null;
      }),
    )
    .toEqual(deadlines);
  await expect(warning(page)).toHaveCount(0);
}

test("a person who keeps working is not signed out", async ({ page }) => {
  await openHome(page);
  for (let minute = 10; minute <= 90; minute += 10)
    await workForTenMoreMinutes(page, minute);
  const home = page.url();
  await page.reload();
  await expect(page).toHaveURL(home);
  await untilTheShellHasHydrated(page);
  await workForTenMoreMinutes(page, 100);
});

test("protected content and an open draft disappear from screen and print until the session is verified", async ({
  page,
}) => {
  await openHome(page);
  const heading = page
    .locator("main h1")
    .filter({ hasText: "Mission Control" });
  const field = page.getByPlaceholder("Search pages…");
  const draft = "Unfinished staff search";
  const [signal] = await Promise.all([
    page.waitForResponse((response) => isActivitySignal(response.request())),
    page.getByRole("button", { name: "Open Mission Control search" }).click(),
  ]);
  const deadlines = await signal.json();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          JSON.parse(localStorage.getItem("asym-staff-activity-sent") ?? "null")
            ?.deadlines,
      ),
    )
    .toEqual(deadlines);
  await field.fill(draft);
  await expect(field).toBeFocused();
  await expect(field).toHaveValue(draft);
  await expect(heading).toBeVisible();
  await expect(field).toBeVisible();

  const pending = Promise.withResolvers<Route>();
  await page.route(`**${ACTIVITY}`, (route) => pending.resolve(route), {
    times: 1,
  });
  await page.clock.fastForward(61 * MINUTE);
  const check = await pending.promise;
  expect(check.request().method()).toBe("GET");
  expect(await heading.isVisible(), "shell when the deadline GET starts").toBe(
    false,
  );

  for (const state of [
    "Checking your session",
    "Unable to verify your session",
  ]) {
    const dialog = page.getByRole("alertdialog", { name: state });
    const reload = dialog.getByRole("button", { name: "Reload page" });
    for (const media of ["screen", "print"] as const) {
      await page.emulateMedia({ media });
      await expect(dialog).toBeVisible();
      await expect(reload).toBeVisible();
      expect(await heading.isVisible(), `${state}: shell in ${media}`).toBe(
        false,
      );
      expect(
        await field.isVisible(),
        `${state}: draft portal in ${media}`,
      ).toBe(false);
    }
    await page.emulateMedia({ media: "screen" });
    await page.keyboard.press("Tab");
    await expect(reload).toBeFocused();
    if (state === "Checking your session") await check.fulfill({ status: 503 });
  }

  const live = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === ACTIVITY &&
      response.request().method() === "GET",
  );
  await page.clock.fastForward(10_000);
  expect((await live).status()).toBe(200);
  await expect(heading).toBeVisible();
  await expect(field).toBeVisible();
  await expect(field).toHaveValue(draft);
  await expect(field).toBeFocused();
});

for (const minutes of [61, 480]) {
  test(`a live session loads once after the browser time origin lags by ${minutes} minutes`, async ({
    page,
  }) => {
    await stub("reset");
    await signInAs(
      page,
      "admin",
      "demoAdmin",
      test.info().project.use.baseURL!,
    );
    await page.addInitScript((lag) => {
      Object.defineProperty(performance, "timeOrigin", {
        value: performance.timeOrigin - lag,
      });
      new MutationObserver(() => {
        if (
          Array.from(document.querySelectorAll('[role="alert"]')).some(
            (alert) => alert.textContent?.includes("Your session has ended"),
          )
        )
          sessionStorage.setItem("observed-session-end", "1");
      }).observe(document, { childList: true, subtree: true });
    }, minutes * MINUTE);
    let documents = 0;
    page.on("response", (response) => {
      const request = response.request();
      if (
        request.isNavigationRequest() &&
        request.frame() === page.mainFrame() &&
        response.ok()
      )
        documents++;
    });
    await page.goto(tenantPath(TENANTS.demo, "/"));
    await new Promise((resolve) => setTimeout(resolve, 10_000));
    expect(documents).toBe(1);
    expect(
      await page.evaluate(() => sessionStorage.getItem("observed-session-end")),
    ).toBeNull();
    const heading = page.getByRole("heading", {
      level: 1,
      name: "Mission Control",
    });
    const [signal] = await Promise.all([
      page.waitForResponse((response) => isActivitySignal(response.request())),
      heading.click(),
    ]);
    expect(signal.status()).toBe(200);
    await expect(heading).toBeVisible();
    expect(documents).toBe(1);
  });
}

test("the warning names Mission Control, counts down without announcing each minute, and has no accessibility violations", async ({
  page,
}) => {
  await openHome(page);
  await passTime(page, 55 * MINUTE);
  const dialog = warning(page);
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(
    "For security, Mission Control signs you out after 60 minutes without activity.",
  );
  const countdown = dialog.getByTestId("staff-idle-limit-countdown");
  await expect(countdown).toHaveText("5 minutes left");
  expect(
    await countdown.evaluate(
      (element) =>
        element.closest("[aria-live], [role=status], [role=timer]") !== null,
    ),
  ).toBe(false);
  const results = await new AxeBuilder({ page })
    .include('[role="alertdialog"]')
    .analyze();
  expect(results.violations).toEqual([]);
});

test("the warning is answered from the keyboard, and focus returns where it was", async ({
  page,
}) => {
  await openHome(page);
  const where = page.locator("main a[href]").first();
  await where.focus();
  await passTime(page, 55 * MINUTE);
  const dialog = warning(page);
  await expect(dialog).toBeVisible();
  await expect
    .poll(() =>
      dialog.evaluate((element) => element.contains(document.activeElement)),
    )
    .toBe(true);

  const signals: string[] = [];
  page.on("request", (request) => {
    if (isActivitySignal(request)) signals.push(request.url());
  });
  const stay = dialog.getByRole("button", { name: "Stay signed in" });
  for (let press = 0; press < 3; press += 1) {
    if (await stay.evaluate((element) => element === document.activeElement))
      break;
    await page.keyboard.press("Tab");
  }
  await expect(stay).toBeFocused();
  await expect(dialog).toBeVisible();
  expect(signals).toEqual([]);

  const signal = page.waitForResponse((response) =>
    isActivitySignal(response.request()),
  );
  await page.keyboard.press("Enter");
  expect((await signal).status()).toBe(200);
  await expect(dialog).toBeHidden();
  await expect(where).toBeFocused();
});
