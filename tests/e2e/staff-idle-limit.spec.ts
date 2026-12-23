import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Dialog, Locator, Page, Request, Route } from "@playwright/test";
import { z } from "zod";

import {
  signInAs,
  signsInThroughStub,
  tenantPath,
  TENANTS,
} from "./helpers/tenant-address";

declare global {
  interface Window {
    staffPromptViews?: { media: string; shell: boolean; draft: boolean }[];
    recordStaffFrame?: (sample: {
      afterEnd: number;
      frame: number;
    }) => Promise<void>;
  }
}

interface StubClockBody {
  advanceMs?: number;
}

const deadlinesPayloadSchema = z.looseObject({
  idleExpiresAt: z.union([z.string(), z.number()]).optional(),
  absoluteExpiresAt: z.union([z.string(), z.number()]).optional(),
});

const storedActivitySchema = z.object({
  deadlines: deadlinesPayloadSchema,
});

const dialogType = (prompt: Dialog) => prompt.type();

function createDeferred<T>() {
  let resolveDeferred!: (value: T | PromiseLike<T>) => void;
  let rejectDeferred!: (reason?: unknown) => void;

  const promise = new Promise<T>((resolve, reject) => {
    resolveDeferred = resolve;
    rejectDeferred = reject;
  });

  return { promise, resolve: resolveDeferred, reject: rejectDeferred };
}

function requireStubUrl(): string {
  if (!STUB_URL) {
    throw new Error("E2E_SUPABASE_STUB_URL is required.");
  }

  return STUB_URL;
}

function requireBaseUrl(): string {
  const baseURL = test.info().project.use.baseURL;

  if (!baseURL) {
    throw new Error("Project baseURL is required.");
  }

  return baseURL;
}

async function readSentDeadlines(page: Page) {
  const raw = await page.evaluate(() =>
    localStorage.getItem("asym-staff-activity-sent"),
  );

  if (!raw) {
    return null;
  }

  const parsed = storedActivitySchema.safeParse(JSON.parse(raw));

  return parsed.success ? parsed.data.deadlines : null;
}

async function tabUntilFocused(
  page: Page,
  target: Locator,
  maxTabs: number,
  runClockMs?: number,
) {
  for (let press = 0; press < maxTabs; press += 1) {
    if (
      await target.evaluate((element) => element === document.activeElement)
    ) {
      break;
    }

    await page.keyboard.press("Tab");

    if (runClockMs !== undefined) {
      await page.clock.runFor(runClockMs);
    }
  }
}

const STUB_URL = process.env.E2E_SUPABASE_STUB_URL ?? null;
const MINUTE = 60_000;
const ACTIVITY = "/api/auth/activity";
const STUB_LIMIT_MS = 15_000;
const FRAMES_FOR_FOCUS_MS = 500;

test.beforeEach(() => {
  test.skip(
    test.info().project.name !== "admin-boneyard",
    "Mission Control surface project only",
  );
  test.skip(
    !signsInThroughStub,
    "the idle limit needs a real session: a production build against the Supabase stub",
  );
});

async function stub(route: "reset" | "clock", body: StubClockBody = {}) {
  const response = await fetch(new URL(`/__stub/${route}`, requireStubUrl()), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(STUB_LIMIT_MS),
  });

  if (!response.ok) {
    throw new Error(`stub ${route}: ${response.status}`);
  }
}

function isActivitySignal(request: Request) {
  return (
    request.method() === "POST" && new URL(request.url()).pathname === ACTIVITY
  );
}

async function untilTheShellHasHydrated(page: Page) {
  await page.waitForFunction(() => {
    const main = document.querySelector("#mission-control-content");

    return (
      main !== null &&
      Object.keys(main).some((key) => key.startsWith("__reactFiber$"))
    );
  });
}

async function openHome(page: Page) {
  await stub("reset");
  await page.clock.install({ time: Date.now() });
  await signInAs(page, "admin", "demoAdmin", requireBaseUrl());
  await page.goto(tenantPath(TENANTS.demo, "/"));
  await expect(
    page.getByRole("heading", { level: 1, name: "Mission Control" }),
  ).toBeVisible();
  await untilTheShellHasHydrated(page);
}

async function passTime(page: Page, ms: number) {
  await stub("clock", { advanceMs: ms });
  await page.clock.fastForward(ms);
}

async function passTimeInTheBrowserOnly(page: Page, ms: number) {
  await page.clock.fastForward(ms);
}

async function endTheSessionAtTheServerWhenTheDocumentLoadsAgain(
  page: Page,
  whileReloadIsHeld?: () => Promise<void>,
) {
  const origin = new URL(page.url()).origin;
  let ended = false;
  await page.route(
    (url) => url.origin === origin && !url.pathname.startsWith("/_next/"),
    async (route) => {
      try {
        if (!ended && route.request().isNavigationRequest()) {
          ended = true;
          await stub("clock", { advanceMs: 61 * MINUTE });
          await whileReloadIsHeld?.();
        }
      } finally {
        await route.fallback();
      }
    },
  );
}

function warning(page: Page) {
  return page.getByRole("alertdialog", { name: "Are you still there?" });
}

test("an unattended tab with timers and prefetched links is signed out at 60 minutes", async ({
  page,
}) => {
  const signals: string[] = [];
  page.on("request", (request) => {
    if (isActivitySignal(request)) {
      signals.push(request.url());
    }
  });
  await openHome(page);
  await expect(page.locator("main a[href]").first()).toBeVisible();

  await passTime(page, 30 * MINUTE);
  await page.evaluate(() => {
    const send = (target: EventTarget, event: Event) =>
      target.dispatchEvent(event);

    send(window, new Event("focus"));
    send(document, new Event("visibilitychange"));
  });
  await passTime(page, 25 * MINUTE);
  await expect(warning(page)).toBeVisible();

  await passTime(page, 5 * MINUTE + 5000);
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
  const deadlines = deadlinesPayloadSchema.parse(await signal.json());
  await expect.poll(() => readSentDeadlines(page)).toEqual(deadlines);
  await expect(warning(page)).toHaveCount(0);
}

test("a person who keeps working is not signed out", async ({ page }) => {
  await openHome(page);

  for (let minute = 10; minute <= 90; minute += 10) {
    await workForTenMoreMinutes(page, minute);
  }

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
    page
      .getByRole("button", { name: "Search pages in Mission Control" })
      .click(),
  ]);

  const deadlines = deadlinesPayloadSchema.parse(await signal.json());
  await expect.poll(() => readSentDeadlines(page)).toEqual(deadlines);
  await field.fill(draft);
  await expect(field).toBeFocused();
  await expect(field).toHaveValue(draft);
  await expect(heading).toBeVisible();
  await expect(field).toBeVisible();

  const pending = createDeferred<Route>();
  await page.route(
    `**${ACTIVITY}`,
    (route) => {
      pending.resolve(route);
    },
    {
      times: 1,
    },
  );
  const pageNow = await page.evaluate(() => Date.now());
  await page.clock.pauseAt(pageNow + 61 * MINUTE);
  const check = await pending.promise;
  expect(check.request().method()).toBe("GET");
  await expect(heading, "shell when the deadline GET starts").toBeHidden();

  for (const [state, afterCheck] of [
    ["Checking your session", () => check.fulfill({ status: 503 })],
    ["Unable to verify your session", () => Promise.resolve()],
  ] as const) {
    const dialog = page.getByRole("alertdialog", { name: state });
    const reload = dialog.getByRole("button", { name: "Reload page" });

    for (const media of ["screen", "print"] as const) {
      await page.emulateMedia({ media });
      await expect(dialog).toBeVisible();
      await expect(reload).toBeVisible();
      await expect(heading, `${state}: shell in ${media}`).toBeHidden();
      await expect(field, `${state}: draft portal in ${media}`).toBeHidden();
    }

    await page.emulateMedia({ media: "screen" });
    await page.clock.runFor(FRAMES_FOR_FOCUS_MS);
    await page.keyboard.press("Tab");
    await page.clock.runFor(FRAMES_FOR_FOCUS_MS);
    await expect(reload).toBeFocused();
    await afterCheck();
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

const SESSION_EXPIRED = {
  status: 401,
  json: { code: "SESSION_EXPIRED", error: "Sign in again." },
};

async function openDraft(page: Page) {
  const field = page.getByPlaceholder("Search pages…");
  const draft = "Unfinished staff search";

  const [signal] = await Promise.all([
    page.waitForResponse((response) => isActivitySignal(response.request())),
    page
      .getByRole("button", { name: "Search pages in Mission Control" })
      .click(),
  ]);

  const deadlines = deadlinesPayloadSchema.parse(await signal.json());
  await expect.poll(() => readSentDeadlines(page)).toEqual(deadlines);
  await field.fill(draft);
  await expect(field).toHaveValue(draft);

  return { field, draft };
}

async function holdTheDeadlineCheck(page: Page, pass = passTime) {
  const pending = createDeferred<Route>();
  await page.route(
    `**${ACTIVITY}`,
    (route) => {
      pending.resolve(route);
    },
    {
      times: 1,
    },
  );
  await pass(page, 61 * MINUTE);
  const check = await pending.promise;
  expect(check.request().method()).toBe("GET");

  return check;
}

test("an ended session keeps the page and an open draft hidden on screen and in print until a person chooses to show them", async ({
  page,
}) => {
  await openHome(page);

  const heading = page
    .locator("main h1")
    .filter({ hasText: "Mission Control" });

  const { field, draft } = await openDraft(page);
  await page.evaluate(() => {
    const seen: { media: string; shell: boolean; draft: boolean }[] = [];
    Object.assign(window, { staffPromptViews: seen });
    window.addEventListener("beforeunload", (event) => {
      const visible = (selector: string) =>
        document.querySelector(selector)?.checkVisibility() ?? false;

      seen.push({
        media: matchMedia("print").matches ? "print" : "screen",
        shell: visible("main h1"),
        draft: visible('input[placeholder="Search pages…"]'),
      });
      event.preventDefault();
    });
  });

  const promptViews = () => page.evaluate(() => window.staffPromptViews ?? []);

  const prompts: string[] = [];

  const stay = async (prompt: Dialog) => {
    prompts.push(dialogType(prompt));
    await prompt.dismiss();
  };

  page.on("dialog", stay);

  const check = await holdTheDeadlineCheck(page, passTimeInTheBrowserOnly);
  await endTheSessionAtTheServerWhenTheDocumentLoadsAgain(page);
  await check.fulfill(SESSION_EXPIRED);
  await expect.poll(() => prompts).toEqual(["beforeunload"]);
  expect(await promptViews(), "while the reload prompt was up").toEqual([
    { media: "screen", shell: false, draft: false },
  ]);

  const ended = page.getByRole("alertdialog", {
    name: "Your session has ended",
  });

  const signIn = ended.getByRole("button", { name: "Sign in again" });
  const show = ended.getByRole("button", { name: "Show page to copy work" });

  for (const media of ["screen", "print"] as const) {
    await page.emulateMedia({ media });
    await expect(ended).toBeVisible();
    await expect(heading, `ended: shell in ${media}`).toBeHidden();
    await expect(field, `ended: draft in ${media}`).toBeHidden();
  }

  await expect(signIn).toBeFocused();

  await page.keyboard.press("Enter");
  await expect.poll(() => prompts).toEqual(["beforeunload", "beforeunload"]);
  expect(
    (await promptViews())[1],
    "while the Sign in again prompt was up, in print",
  ).toEqual({ media: "print", shell: false, draft: false });
  await page.emulateMedia({ media: "screen" });
  await expect(ended).toBeVisible();
  await expect(heading).toBeHidden();

  const axe = await new AxeBuilder({ page })
    .include('[role="alertdialog"]')
    .analyze();

  expect(axe.violations).toEqual([]);

  await expect(signIn).toBeFocused();
  await tabUntilFocused(page, show, 3, FRAMES_FOR_FOCUS_MS);

  await expect(show).toBeFocused();
  const requests: string[] = [];
  page.on("request", (request) => {
    if (
      request.isNavigationRequest() ||
      new URL(request.url()).pathname === ACTIVITY
    ) {
      requests.push(request.url());
    }
  });
  await page.keyboard.press("Enter");
  await expect(ended).toBeHidden();
  await expect(heading).toBeVisible();
  await expect(field).toBeVisible();
  await expect(field).toHaveValue(draft);
  await expect(field).toBeFocused();

  const notice = page.getByRole("alert").filter({
    hasText:
      "Copy anything you want to keep, then sign in again. Nothing on this page can be saved.",
  });

  await expect(notice).toBeVisible();
  await page.emulateMedia({ media: "print" });
  await expect(heading, "shown: shell in print").toBeHidden();
  await expect(field, "shown: draft in print").toBeHidden();
  await page.emulateMedia({ media: "screen" });
  await expect(heading).toBeVisible();
  expect(requests, "showing the page sends nothing").toEqual([]);

  await page.keyboard.press("Escape");
  await expect(field).toBeHidden();
  page.off("dialog", stay);
  page.once("dialog", async (prompt) => {
    await prompt.accept();
  });
  await notice.getByRole("button", { name: "Sign in again" }).click();
  await expect(page).toHaveURL(/\/login(?:\?|$)/);
  await expect(
    page.getByRole("heading", { level: 1, name: "Sign in" }),
  ).toBeVisible();
});

test("no frame paints the page between the session's end and sign-in", async ({
  page,
}) => {
  await openHome(page);

  const heading = page
    .locator("main h1")
    .filter({ hasText: "Mission Control" });

  const check = await holdTheDeadlineCheck(page, passTimeInTheBrowserOnly);
  await expect(heading).toBeHidden();
  let postEndSamples = 0;
  let postEndFrame = -1;
  let notifyPostEndFrame: (() => void) | null = null;
  await page.exposeFunction(
    "recordStaffFrame",
    (sample: { afterEnd: number; frame: number }) => {
      if (sample.afterEnd > postEndSamples) {
        postEndSamples = sample.afterEnd;

        if (Number.isFinite(sample.frame) && sample.frame > postEndFrame) {
          postEndFrame = sample.frame;
        }

        notifyPostEndFrame?.();
      }
    },
  );
  await page.evaluate(() => {
    const shell = document.querySelector("main h1");

    if (!shell) {
      throw new Error("Missing main h1 element.");
    }

    const note = (key: string) => {
      const next = Number(sessionStorage.getItem(key) ?? 0) + 1;
      sessionStorage.setItem(key, String(next));

      return next;
    };

    new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.width > 0 || entry.contentRect.height > 0) {
          note("staff-shell-laid-out");
        }
      }
    }).observe(shell);

    const frame = () => {
      note("staff-frames");

      const afterEnd = sessionStorage.getItem("asym:document-reload-refused")
        ? note("staff-frames-after-end")
        : 0;

      if (shell.checkVisibility()) {
        note("staff-shell-painted");
      }

      if (afterEnd > 0) {
        window
          .recordStaffFrame?.({
            afterEnd,
            frame: Number(document.timeline.currentTime),
          })
          .catch(() => undefined);
      }

      requestAnimationFrame(frame);
    };

    requestAnimationFrame(frame);
  });

  const recorded = () =>
    page.evaluate(() =>
      Object.fromEntries(
        [
          "staff-frames",
          "staff-frames-after-end",
          "staff-shell-painted",
          "staff-shell-laid-out",
        ].map((key) => [key, Number(sessionStorage.getItem(key) ?? 0)]),
      ),
    );

  await expect
    .poll(async () => (await recorded())["staff-frames"])
    .toBeGreaterThan(2);
  const beforeTheEnd = await recorded();
  expect(beforeTheEnd, "frames while the session is checked").toMatchObject({
    "staff-frames-after-end": 0,
    "staff-shell-painted": 0,
    "staff-shell-laid-out": 0,
  });

  const frameBeforeEnd = await page.evaluate(() =>
    Number(document.timeline.currentTime),
  );

  await endTheSessionAtTheServerWhenTheDocumentLoadsAgain(page, async () => {
    const heldFrame = Math.max(frameBeforeEnd, postEndFrame);
    const heldSamples = postEndSamples;
    const sampled = createDeferred<undefined>();
    const limit = AbortSignal.timeout(3000);

    const onAbort = () => {
      sampled.reject(
        new Error("No animation frame ran while the reload was held"),
      );
    };

    limit.addEventListener("abort", onAbort, { once: true });
    notifyPostEndFrame = () => {
      if (postEndSamples > heldSamples && postEndFrame > heldFrame) {
        sampled.resolve(undefined);
      }
    };

    try {
      notifyPostEndFrame();
      await sampled.promise;
    } finally {
      notifyPostEndFrame = null;
      limit.removeEventListener("abort", onAbort);
    }
  });
  await check.fulfill(SESSION_EXPIRED);
  await expect(page).toHaveURL(/\/login(?:\?|$)/);
  await expect(
    page.getByRole("heading", { level: 1, name: "Sign in" }),
  ).toBeVisible();
  let untilSignIn: Record<string, number> = {};
  await expect(async () => {
    untilSignIn = await recorded();
  }).toPass({ timeout: 30_000 });
  console.log("frames recorded until sign-in", JSON.stringify(untilSignIn));
  expect(
    untilSignIn["staff-frames-after-end"],
    "frames recorded after the reload request",
  ).toBeGreaterThan(0);
  expect(untilSignIn, "frames between the end and sign-in").toMatchObject({
    "staff-shell-painted": 0,
    "staff-shell-laid-out": 0,
  });
});

for (const minutes of [61, 480]) {
  test(`a live session loads once after the browser time origin lags by ${minutes} minutes`, async ({
    page,
  }) => {
    await stub("reset");
    await signInAs(page, "admin", "demoAdmin", requireBaseUrl());
    await page.addInitScript((lag) => {
      Object.defineProperty(performance, "timeOrigin", {
        value: performance.timeOrigin - lag,
      });
      new MutationObserver(() => {
        if (
          [
            ...document.querySelectorAll(
              '[role="alert"], [role="alertdialog"]',
            ),
          ].some((alert) =>
            alert.textContent?.includes("Your session has ended"),
          )
        ) {
          sessionStorage.setItem("observed-session-end", "1");
        }
      }).observe(document, { childList: true, subtree: true });
    }, minutes * MINUTE);
    let documents = 0;
    page.on("response", (response) => {
      const request = response.request();

      if (
        request.isNavigationRequest() &&
        request.frame() === page.mainFrame() &&
        response.ok()
      ) {
        documents++;
      }
    });
    await page.goto(tenantPath(TENANTS.demo, "/"));
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 10_000);
    });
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
    if (isActivitySignal(request)) {
      signals.push(request.url());
    }
  });
  const stay = dialog.getByRole("button", { name: "Stay signed in" });
  await tabUntilFocused(page, stay, 3);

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
