import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type {
  ConsoleMessage,
  Locator,
  Page,
  PlaywrightWorkerArgs,
  Route,
  TestInfo,
} from "@playwright/test";
import { z } from "zod";

import { donorBaseURL } from "./base-urls";
import { getDemoRoleMap } from "./helpers/demo-auth";
import { installDemoSessionInBrowser } from "./helpers/install-demo-session";
import { hideNextDevOverlay } from "./helpers/next-dev-overlay";
import { expectTouchTarget } from "./helpers/touch";
import { MISSIONARY_SURFACE, resolveSurfaceBaseUrl } from "./playwright-shared";
import { skipUnlessRequired } from "./ui-sdk-real-apps-required";
import { DEMO_PROFILE_ID, DEMO_TENANT_ID } from "../../packages/auth/constants";
import type {
  MissionaryPortalSnapshot,
  MissionaryPortalTask,
} from "../../packages/database/hooks/missionary-portal";

// Keyboard, focus and naming on the donor portal and the missionary
// workspace, proven in the running Next.js apps (real server rendering,
// hydration, compiled CSS and real key presses). The pages load their data in
// the browser, so each test answers those requests with fixtures through
// `page.route`; everything else (layouts, providers, Base UI owners) is the
// app's own. `ui-sdk-real-apps.spec.ts` covers the shells of the same apps.
//
// Placeholder Supabase has no session, so the browser client is given one:
// a session cookie plus answers for `auth/v1/user` and the profile row. The
// retained-draft provider needs that profile to accept writing at all.

const missionaryBaseURL = resolveSurfaceBaseUrl(MISSIONARY_SURFACE);
const SUPABASE_URL = "https://example.supabase.co";

const VIEWPORTS = [
  { label: "1280", width: 1280, height: 900, phone: false },
  { label: "375", width: 375, height: 812, phone: true },
] as const;

type Viewport = (typeof VIEWPORTS)[number];

type PortalRole = "donor" | "missionary";

type PortalApp = { title: string; baseURL: string; role: PortalRole };

const DONOR_APP: PortalApp = {
  title: "donor portal",
  baseURL: donorBaseURL,
  role: "donor",
};

const MISSIONARY_APP: PortalApp = {
  title: "missionary workspace",
  baseURL: missionaryBaseURL,
  role: "missionary",
};

const HYDRATION = /hydrat|did not match|server rendered html/i;
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21aa"];

// ---------------------------------------------------------------------------
// Console and hydration

type Collected = { hydration: string[]; errors: string[] };

type JsonPrimitive = string | number | boolean | null;

type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(jsonValueSchema),
    z.record(z.string(), jsonValueSchema),
  ]),
);

const demoAvailabilitySchema = z.looseObject({
  roles: z
    .record(
      z.string(),
      z.union([z.boolean(), z.object({ available: z.boolean().optional() })]),
    )
    .optional(),
  accounts: z
    .record(
      z.string(),
      z.union([z.boolean(), z.object({ available: z.boolean().optional() })]),
    )
    .optional(),
});

const profilePatchSchema = z.looseObject({
  firstName: z.string().optional(),
  lastName: z.string().optional(),
  phone: z.string().optional(),
});

const taskCreateSchema = z.looseObject({ title: z.string() });

const taskPatchSchema = z.looseObject({
  status: z.string().optional(),
});

const consoleType = (message: ConsoleMessage) => message.type();

function requireItem<T>(value: T | undefined, label: string): T {
  if (value === undefined) {
    throw new Error(`Expected ${label}.`);
  }

  return value;
}

const consoleOf = new WeakMap<Page, Collected>();

function collectConsole(page: Page) {
  const collected: Collected = { hydration: [], errors: [] };
  consoleOf.set(page, collected);
  page.on("console", (message) => {
    const kind = consoleType(message);
    const text = `${kind}: ${message.text()}`;

    if (HYDRATION.test(message.text())) {
      collected.hydration.push(text);
    } else if (kind === "error") {
      collected.errors.push(text);
    }
  });
  page.on("pageerror", (error) => {
    const text = `pageerror: ${error.message}`;

    if (HYDRATION.test(error.message)) {
      collected.hydration.push(text);
    } else {
      collected.errors.push(text);
    }
  });
}

async function attachJson(testInfo: TestInfo, name: string, value: unknown) {
  await testInfo.attach(name, {
    body: JSON.stringify(value, null, 2),
    contentType: "application/json",
  });
}

async function snap(page: Page, testInfo: TestInfo, name: string) {
  await testInfo.attach(name, {
    body: await page.screenshot(),
    contentType: "image/png",
  });
}

// ---------------------------------------------------------------------------
// Sign-in

/**
 * Skips the block, with the reason, when its server is not running or its
 * demo role is not configured; in CI it fails instead
 * (`ui-sdk-real-apps-required.ts`). Any other answer than 200 is a broken
 * server, and fails the block.
 */
async function requireApp(
  playwright: PlaywrightWorkerArgs["playwright"],
  app: PortalApp,
) {
  const request = await playwright.request.newContext();

  try {
    const availability = new URL("/api/auth/demo-account", app.baseURL);

    const response = await request
      .get(availability.toString(), { timeout: 120_000 })
      .catch((error: unknown) =>
        error instanceof Error ? error : new Error(String(error)),
      );

    if (response instanceof Error) {
      // No server listening skips the block; a server that hangs or errors fails it.
      if (!response.message.includes("ECONNREFUSED")) {
        throw response;
      }

      skipUnlessRequired(
        true,
        `The ${app.title} server at ${app.baseURL} did not answer: ${response.message}`,
      );

      return;
    }

    // A working server answers 200, with each role's availability inside.
    expect(
      response.status(),
      `The ${app.title} demo availability endpoint at ${availability.toString()} answered ${response.status()}: ${await response.text()}`,
    ).toBe(200);

    const roles =
      getDemoRoleMap(demoAvailabilitySchema.parse(await response.json())) ?? {};

    skipUnlessRequired(
      !roles[app.role],
      `The ${app.role} demo account is not configured at ${app.baseURL}.`,
    );
  } finally {
    await request.dispose();
  }
}

/**
 * Answers Core's session route with a signed-in user and profile (D-18,
 * AL-2671 N6 PR 1: no page script reads a session or the profiles table),
 * and the placeholder project's requests empty, so no request waits on a
 * host that does not exist.
 */
async function installClientIdentity(page: Page, app: PortalApp) {
  const origin = new URL(app.baseURL).origin;
  const userId = `e2e-${app.role}-user`;
  const user = { id: userId, email: `hermetic-${app.role}@example.test` };

  const headers = {
    "access-control-allow-origin": origin,
    "access-control-allow-credentials": "true",
    "access-control-allow-headers": "*",
    "access-control-allow-methods": "GET,POST,PATCH,DELETE,OPTIONS",
  };

  // Registered first, so the specific routes below take precedence.
  await page.route(`${SUPABASE_URL}/**`, (route) =>
    route.request().method() === "OPTIONS"
      ? route.fulfill({ status: 204, headers })
      : route.fulfill({ json: [], headers }),
  );

  const profile = {
    id: DEMO_PROFILE_ID,
    user_id: userId,
    email: user.email,
    first_name: app.role === "donor" ? "Avery" : "Sam",
    last_name: app.role === "donor" ? "Brooks" : "Carter",
    display_name: null,
    avatar_url: null,
  };

  await page.route(
    (url) => url.origin === origin && url.pathname === "/api/auth/session",
    (route) =>
      route.fulfill({
        json:
          new URL(route.request().url()).searchParams.get("profile") === "1"
            ? { user, profile }
            : { user },
      }),
  );
}

async function signIn(page: Page, app: PortalApp, viewport: Viewport) {
  await page.setViewportSize({
    width: viewport.width,
    height: viewport.height,
  });

  const session = await installDemoSessionInBrowser(
    page,
    app.role,
    app.baseURL,
  );

  expect(
    session.ok,
    `The ${app.role} demo sign-in answered ${session.status}`,
  ).toBe(true);
  await installClientIdentity(page, app);
}

async function open(page: Page, app: PortalApp, path: string) {
  await page.goto(new URL(path, app.baseURL).toString(), {
    waitUntil: "domcontentloaded",
    timeout: 180_000,
  });
}

/** Waits until React has hydrated `element` and the frame after it painted. */
async function hydrated(page: Page, element: Locator) {
  // The first hit of a route compiles it.
  await expect(element).toBeVisible({ timeout: 180_000 });
  await expect
    .poll(
      () =>
        element.evaluate((node) =>
          Object.keys(node).some((key) => key.startsWith("__reactFiber$")),
        ),
      { timeout: 120_000 },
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

// ---------------------------------------------------------------------------
// Keyboard helpers

const hasFocus = (element: Locator) =>
  element.evaluate((node) => node === document.activeElement);

/** Presses Tab (or Shift+Tab) until `target` has focus. */
async function tabTo(
  page: Page,
  target: Locator,
  { backwards = false, limit = 40 } = {},
) {
  for (let presses = 0; presses < limit; presses += 1) {
    if (await hasFocus(target)) {
      return;
    }

    await page.keyboard.press(backwards ? "Shift+Tab" : "Tab");
  }

  await expect(target).toBeFocused();
}

/** The `tabindex` of each item, by accessible name. */
async function tabStops(items: Locator) {
  return await items.evaluateAll((nodes) => {
    const readAttr = (node: Element, attr: string) => node.getAttribute(attr);

    return nodes.map((node) => ({
      name: readAttr(node, "aria-label") ?? node.textContent?.trim() ?? "",
      tabIndex: readAttr(node, "tabindex"),
    }));
  });
}

/** Exactly one item is in the tab order, and it is `name`. */
async function expectOneTabStop(items: Locator, name: string) {
  await expect
    .poll(async () =>
      (await tabStops(items))
        .filter((item) => item.tabIndex === "0")
        .map((item) => item.name),
    )
    .toEqual([name]);
}

const focusIsInside = (container: Locator) =>
  container.evaluate((node) => node.contains(document.activeElement));

/** The element's opacity as painted: its own times every ancestor's. */
const effectiveOpacity = (element: Locator) =>
  element.evaluate((node) => {
    let opacity = 1;

    for (let at: Element | null = node; at; at = at.parentElement) {
      opacity *= Number(getComputedStyle(at).opacity);
    }

    return opacity;
  });

// ---------------------------------------------------------------------------
// Accessibility

type AxeSummary = { id: string; impact: string | null; nodes: string[] }[];

/** Runs axe on the page and attaches every violation it finds. */
async function axeViolations(
  page: Page,
  testInfo: TestInfo,
  name: string,
  include = "main",
): Promise<AxeSummary> {
  const results = await new AxeBuilder({ page })
    .include(include)
    .withTags(AXE_TAGS)
    .analyze();

  const summary = results.violations.map((violation) => ({
    id: violation.id,
    impact: violation.impact ?? null,
    nodes: violation.nodes.map((node) => node.target.join(" ")),
  }));

  await attachJson(
    testInfo,
    `axe-${name}`,
    results.violations.map((violation) => ({
      id: violation.id,
      help: violation.help,
      nodes: violation.nodes.map((node) => ({
        target: node.target.join(" "),
        html: node.html,
        failure: node.failureSummary,
      })),
    })),
  );

  return summary;
}

// ---------------------------------------------------------------------------
// Request capture

type Captured = { method: string; url: string; body: JsonValue | null };

function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({ status, json: body });
}

function requestBody(route: Route): JsonValue | null {
  const raw = route.request().postData();

  return raw ? jsonValueSchema.parse(JSON.parse(raw)) : null;
}

async function verifyInitialTaskView(
  page: Page,
  views: Locator,
  board: Locator,
  list: Locator,
  viewport: Viewport,
) {
  const opening = viewport.phone ? list : board;
  const other = viewport.phone ? board : list;
  await expect(opening).toHaveAttribute("aria-pressed", "true");
  await expect(other).toHaveAttribute("aria-pressed", "false");
  await expectOneTabStop(views, viewport.phone ? "List view" : "Board view");

  await opening.click();
  await expect(opening).toBeFocused();
  await page.keyboard.press(viewport.phone ? "ArrowLeft" : "ArrowRight");
  await expect(other).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(other).toHaveAttribute("aria-pressed", "true");
  await expect(opening).toHaveAttribute("aria-pressed", "false");
  await expectOneTabStop(views, viewport.phone ? "Board view" : "List view");

  if (viewport.phone) {
    await page.keyboard.press("ArrowRight");
    await expect(list).toBeFocused();
    await page.keyboard.press("Space");
    await expect(list).toHaveAttribute("aria-pressed", "true");
  }
}

async function captureDesktopEmptyDetail(
  emptyDetail: Locator,
  viewport: Viewport,
) {
  if (viewport.phone) {
    return null;
  }

  const box = await emptyDetail.boundingBox();
  expect(box).not.toBeNull();

  return box;
}

async function verifyDesktopEmptyDetailY(
  emptyDetail: Locator,
  emptyBefore: { y: number } | null,
  viewport: Viewport,
) {
  if (!viewport.phone) {
    expect((await emptyDetail.boundingBox())?.y).toBe(emptyBefore?.y);
  }
}

async function verifyPhoneDetailBackFocus(page: Page, viewport: Viewport) {
  if (viewport.phone) {
    await expect(
      page.getByRole("button", { name: "Back to partner list" }),
    ).toBeFocused();
  }
}

// ---------------------------------------------------------------------------
// Fixtures: posts

const YEAR = new Date().getFullYear();

/**
 * A post as `GET /api/posts` returns it (packages/api/src/posts): the whole
 * `posts` row, its author's profile, and the signed-in user's reactions.
 */
function apiPost(fixture: {
  id: string;
  postType: string;
  title: string;
  content: string;
  author: { id: string; first: string; last: string };
  daysAgo: number;
  status?: "published" | "draft";
  counts?: { likes: number; prayers: number; fires: number; comments: number };
}) {
  const created = new Date(
    Date.now() - fixture.daysAgo * 86_400_000,
  ).toISOString();

  const counts = fixture.counts ?? {
    likes: 0,
    prayers: 0,
    fires: 0,
    comments: 0,
  };

  return {
    id: fixture.id,
    tenant_id: DEMO_TENANT_ID,
    ministry_assignment_id: `worker-${fixture.author.id}`,
    post_author_public_name: `${fixture.author.first} ${fixture.author.last}`,
    title: fixture.title,
    content: fixture.content,
    media: [],
    image_url: null,
    post_type: fixture.postType,
    type: "missionary_update",
    visibility: "public",
    status: fixture.status ?? "published",
    like_count: counts.likes,
    prayer_count: counts.prayers,
    fires_count: counts.fires,
    comment_count: counts.comments,
    created_at: created,
    updated_at: created,
    author: {
      id: fixture.author.id,
      first_name: fixture.author.first,
      last_name: fixture.author.last,
      avatar_url: null,
    },
    user_liked: false,
    user_prayed: false,
  };
}

// ---------------------------------------------------------------------------
// Fixtures: donor portal

function feedPost(
  id: string,
  postType: string,
  title: string,
  author: { id: string; first: string; last: string },
  daysAgo: number,
) {
  return apiPost({
    id,
    postType,
    title,
    content: `<p>${title}. A short note from the field for the people who pray and give.</p>`,
    author,
    daysAgo,
    counts: { likes: 2, prayers: 1, fires: 0, comments: 0 },
  });
}

const JORDAN = { id: "missionary-jordan", first: "Jordan", last: "Hale" };
const GRACE = { id: "missionary-grace", first: "Grace", last: "Okafor" };

const DONOR_FEED = [
  feedPost("feed-1", "Story", "A new well in Kibera", JORDAN, 1),
  feedPost("feed-2", "Prayer Request", "Pray for the clinic team", JORDAN, 2),
  feedPost("feed-3", "Story", "Graduation day at the school", GRACE, 3),
  feedPost("feed-4", "Update", "Visas approved for the new term", GRACE, 4),
];

type Gift = {
  id: string;
  day: string;
  amount: number;
  missionary: string | null;
  fund: string | null;
  type: "Recurring" | "One-Time";
  status: "Paid" | "Processing" | "Failed" | "Refunded";
};

const GIFTS: Gift[] = [
  {
    id: "G-1004",
    day: "03-02",
    amount: 250,
    missionary: "Jordan Hale",
    fund: null,
    type: "One-Time",
    status: "Paid",
  },
  {
    id: "G-1003",
    day: "02-15",
    amount: 100,
    missionary: "Jordan Hale",
    fund: null,
    type: "Recurring",
    status: "Paid",
  },
  {
    id: "G-1002",
    day: "01-20",
    amount: 75,
    missionary: null,
    fund: "Clean Water Fund",
    type: "One-Time",
    status: "Processing",
  },
  {
    id: "G-1001",
    day: "01-15",
    amount: 100,
    missionary: "Jordan Hale",
    fund: null,
    type: "Recurring",
    status: "Failed",
  },
];

function portalSnapshot(profile: {
  displayName: string;
  email: string;
  phone: string | null;
}) {
  return {
    profile: { id: DEMO_PROFILE_ID, avatarUrl: null, ...profile },
    donor: {
      id: "donor-avery",
      status: "active",
      joinedDate: `${YEAR - 3}-04-01`,
      preferredContact: "email",
      receiptEmailFrequency: "each",
      defaultUpdateFrequency: null,
      preferredLanguage: "en",
      doNotContact: false,
      doNotEmail: false,
      newsOptOut: false,
      givingPreferences: {},
      address: null,
      stripeCustomerConfigured: false,
    },
    summary: {
      yearToDateCents: 35_000,
      lifetimeGivenCents: 125_000,
      giftCount: GIFTS.length,
      activeRecurringGiftCount: 1,
      supportedDesignationCount: 2,
      receiptCount: 2,
      statementYears: [YEAR],
      latestImpactLabel: null,
    },
    donations: GIFTS.map((gift) => ({
      id: gift.id,
      date: `${YEAR}-${gift.day}T10:00:00`,
      amountCents: gift.amount * 100,
      amount: gift.amount,
      currency: "USD",
      status: gift.status,
      type: gift.type,
      method: "Card",
      receiptFile: {
        state: "ready",
        url: `/api/donor/receipt-files/${gift.id}`,
      },
      statementYear: YEAR,
      designation: gift.missionary
        ? {
            id: "missionary-jordan",
            name: gift.missionary,
            type: "missionary",
            avatarUrl: null,
          }
        : { id: "fund-water", name: gift.fund, type: "fund", avatarUrl: null },
      missionary: gift.missionary
        ? { id: "missionary-jordan", name: gift.missionary, avatarUrl: null }
        : null,
      fund: gift.fund ? { id: "fund-water", name: gift.fund } : null,
    })),
    donationsComplete: true,
    recurringGifts: [],
    recurringGiftsComplete: true,
    paymentMethods: [],
    feedPreferences: {
      showOrgPosts: true,
      showMissionaryPosts: true,
      followOrg: true,
      emailOrgPosts: false,
      emailMissionaryPosts: true,
      pushOrgPosts: false,
      pushMissionaryPosts: false,
    },
  };
}

const AVERY = {
  displayName: "Avery Brooks",
  email: "avery@example.test",
  phone: "+1 555 0100",
};

// ---------------------------------------------------------------------------
// Fixtures: missionary workspace

function inDays(days: number) {
  return new Date(Date.now() + days * 86_400_000).toISOString();
}

type TaskFixture = {
  id: string;
  title: string;
  task_type: string;
  status: string;
  priority: string;
  sort_key: number;
  donor_id: string | null;
};

function task(fixture: TaskFixture): MissionaryPortalTask {
  return {
    ...fixture,
    description: null,
    due_date: inDays(fixture.sort_key + 2),
    donor:
      fixture.donor_id === "partner-avery"
        ? {
            id: "partner-avery",
            name: "Avery Brooks",
            email: "avery@example.test",
            avatar_url: null,
          }
        : null,
    is_auto_generated: false,
    created_at: inDays(-10),
    updated_at: inDays(-10),
    completed_at: fixture.status === "completed" ? inDays(-1) : null,
  };
}

const TASKS = [
  task({
    id: "task-call",
    title: "Call Avery Brooks",
    task_type: "call",
    status: "not_started",
    priority: "high",
    sort_key: 1,
    donor_id: "partner-avery",
  }),
  task({
    id: "task-email",
    title: "Email the Rivera family",
    task_type: "email",
    status: "in_progress",
    priority: "medium",
    sort_key: 2,
    donor_id: null,
  }),
  task({
    id: "task-thanks",
    title: "Thank Grace Community Church",
    task_type: "thank_you",
    status: "not_started",
    priority: "low",
    sort_key: 3,
    donor_id: null,
  }),
  task({
    id: "task-newsletter",
    title: "Plan the spring newsletter",
    task_type: "to_do",
    status: "completed",
    priority: "none",
    sort_key: 4,
    donor_id: null,
  }),
];

/** A pledge as `GET /api/missionary/donors` maps it: amounts in cents. */
type RecurringGift = {
  id: string;
  amount: number;
  currency: string | null;
  frequency: "Monthly" | "Quarterly" | "Annually" | "One-Time";
  status: "active" | "paused" | "completed" | "cancelled";
  start_date: string;
  end_date?: string;
  next_payment_date?: string;
  total_paid: number;
  total_expected: number;
  payments_completed: number;
  payments_remaining: number;
};

/**
 * A partner row as `buildMissionaryDonorRows` returns it (packages/api
 * missionary-portal/donors.ts): the stored totals are never sent, monthly
 * giving follows the partner's active pledges, and "partner since" is no
 * later than the first pledge. Rows come sorted by name.
 */
function partner(
  id: string,
  name: string,
  fixture: {
    type: "Individual" | "Organization" | "Church";
    status: "Active" | "Lapsed" | "New" | "At Risk";
    frequency: RecurringGift["frequency"];
    last_gift_date: string | null;
    joined_date: string;
    tags?: string[];
    recurring_donations?: RecurringGift[];
  },
) {
  const recurring = fixture.recurring_donations ?? [];

  const [joined] = [
    fixture.joined_date,
    ...recurring.map((gift) => gift.start_date),
  ].sort();

  return {
    id,
    type: fixture.type,
    status: fixture.status,
    total_given: null,
    last_gift_date: fixture.last_gift_date,
    last_gift_amount: null,
    frequency: fixture.frequency,
    score: 80,
    recurring_donations: recurring,
    has_active_pledge: recurring.some((gift) => gift.status === "active"),
    joined_date: joined,
    name,
    initials: name
      .split(" ")
      .map((part) => part[0] ?? "")
      .join("")
      .toUpperCase()
      .slice(0, 2),
    email: `${id}@example.test`,
    phone: "+1 555 0101",
    preferred_contact: "email",
    location: "Nashville, TN",
    address: { city: "Nashville", state: "TN", country: "US" },
    tags: fixture.tags ?? [],
    activities: [],
    is_anonymous: false,
  };
}

const PARTNERS = [
  partner("partner-avery", "Avery Brooks", {
    type: "Individual",
    status: "Active",
    frequency: "Monthly",
    last_gift_date: `${YEAR}-03-01`,
    joined_date: `${YEAR - 2}-05-01`,
    tags: ["monthly-partner"],
    recurring_donations: [
      {
        id: "pledge-avery",
        amount: 10_000,
        currency: "USD",
        frequency: "Monthly",
        status: "active",
        start_date: `${YEAR - 1}-03-01`,
        next_payment_date: inDays(12).slice(0, 10),
        total_paid: 120_000,
        total_expected: 240_000,
        payments_completed: 12,
        payments_remaining: 12,
      },
    ],
  }),
  partner("partner-grace", "Grace Community Church", {
    type: "Church",
    status: "Active",
    frequency: "One-Time",
    last_gift_date: `${YEAR}-02-01`,
    joined_date: `${YEAR - 3}-09-15`,
  }),
  // The stored frequency still says Monthly, but no pledge is active.
  partner("partner-morgan", "Morgan Lee", {
    type: "Individual",
    status: "Lapsed",
    frequency: "Monthly",
    last_gift_date: `${YEAR - 1}-06-01`,
    joined_date: `${YEAR - 2}-07-01`,
  }),
];

// The signed-in missionary's own updates.
const SAM = { id: DEMO_PROFILE_ID, first: "Sam", last: "Carter" };

const PUBLISHED_UPDATE = apiPost({
  id: "post-clinic",
  postType: "Story",
  title: "Clinic opening in Gulu",
  content: "<p>The clinic opened its doors this week.</p>",
  author: SAM,
  daysAgo: 2,
  counts: { likes: 3, prayers: 2, fires: 1, comments: 0 },
});

const DRAFT_UPDATES = [
  apiPost({
    id: "draft-harvest",
    postType: "Prayer Request",
    title: "Pray for the harvest",
    content: "<p>The rains came late this year.</p>",
    author: SAM,
    daysAgo: 1,
    status: "draft",
  }),
  apiPost({
    id: "draft-school",
    postType: "Update",
    title: "School term starts",
    content: "<p>Forty new students enrolled.</p>",
    author: SAM,
    daysAgo: 3,
    status: "draft",
  }),
];

/** A route answer the test releases when it is ready to see the result. */
function deferred() {
  let release: () => void = () => {};

  const released = new Promise<void>((resolve) => {
    release = resolve;
  });

  return { released, release };
}

// ---------------------------------------------------------------------------
// The suites

test.use({ reducedMotion: "reduce" });

// The dev-only Next.js overlay covers bottom-left controls; see the helper.
test.beforeEach(async ({ context }) => {
  await hideNextDevOverlay(context);
});

test.describe("Donor portal keyboard and forms in the running app", () => {
  // First hits compile routes.
  test.describe.configure({ timeout: 300_000 });

  test.beforeAll(async ({ playwright }) => {
    await requireApp(playwright, DONOR_APP);
  });

  test.beforeEach(async ({ page }) => {
    collectConsole(page);
  });

  test.afterEach(async ({ page }, testInfo) => {
    const collected = consoleOf.get(page);

    if (!collected) {
      return;
    }

    await attachJson(testInfo, "console-errors", collected.errors);
    expect(collected.hydration, "hydration errors").toEqual([]);
  });

  for (const viewport of VIEWPORTS) {
    test(
      `Recurring gifts: receiving the billing notice does not move the gift list at ${viewport.label}`,
      { tag: "@layout-stability" },
      async ({ page }) => {
        await signIn(page, DONOR_APP, viewport);
        const gifts = deferred();
        const wallet = deferred();
        await page.route("**/api/donor/portal", async (route) => {
          await gifts.released;
          await json(route, { portal: portalSnapshot(AVERY) });
        });
        await page.route("**/api/donor/payment-methods", async (route) => {
          await wallet.released;
          await json(route, { status: "unavailable", methods: [] });
        });

        try {
          await open(page, DONOR_APP, "/donor-dashboard/pledges");

          const loading = page.getByRole("status", {
            name: "Loading recurring gifts",
          });

          await hydrated(page, loading);
          await page.evaluate(() => document.fonts.ready.then(() => undefined));

          const top = () =>
            loading.evaluate((node) => node.getBoundingClientRect().y);

          const before = await top();
          wallet.release();
          await expect(
            page.getByRole("status", { name: "Billing availability" }),
          ).toHaveText(
            "Saved payment methods and billing settings aren't available here yet.",
          );
          expect(await top()).toBeCloseTo(before, 0);
        } finally {
          wallet.release();
          gifts.release();
        }
      },
    );

    test(`Updates: the type-of-update toggle group is one tab stop, moves with arrows and announces the result at ${viewport.label}`, async ({
      page,
    }, testInfo) => {
      await signIn(page, DONOR_APP, viewport);
      const feedRequests: string[] = [];
      await page.route(
        (url) => url.pathname === "/api/posts",
        (route) => {
          if (route.request().method() !== "GET") {
            return route.continue();
          }

          feedRequests.push(route.request().url());

          return json(route, { posts: DONOR_FEED });
        },
      );
      await open(page, DONOR_APP, "/donor-dashboard/feed");

      const group = page.getByRole("group", { name: "Type of update" });
      const chips = group.getByRole("button");

      const chip = (name: string) =>
        group.getByRole("button", { name, exact: true });

      const articles = page.getByRole("main").getByRole("article");
      const result = page.locator('p[role="status"][aria-atomic="true"]');

      await hydrated(page, chip("All"));
      await expect(articles).toHaveCount(4);
      expect(feedRequests.length).toBeGreaterThan(0);
      // Chips come from the updates themselves, sorted, after "All".
      await expect(chips).toHaveText([
        "All",
        "Prayer request",
        "Story",
        "Update",
      ]);
      await expect(chip("All")).toHaveAttribute("aria-pressed", "true");
      await expectOneTabStop(chips, "All");
      await expect(result).toHaveText("");

      // Arrows move focus without pressing; Enter presses.
      await chip("All").click();
      await expect(chip("All")).toBeFocused();
      await page.keyboard.press("ArrowRight");
      await expect(chip("Prayer request")).toBeFocused();
      await expect(chip("Prayer request")).toHaveAttribute(
        "aria-pressed",
        "false",
      );
      await page.keyboard.press("ArrowRight");
      await expect(chip("Story")).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(chip("Story")).toHaveAttribute("aria-pressed", "true");
      await expect(chip("All")).toHaveAttribute("aria-pressed", "false");
      await expect(result).toHaveText(
        "2 updates match: Story, out of 4 loaded",
      );
      await expect(articles).toHaveCount(2);
      await expectOneTabStop(chips, "Story");

      // Pressing the chosen type again keeps one type on.
      await page.keyboard.press("Space");
      await expect(chip("Story")).toHaveAttribute("aria-pressed", "true");
      await expect(result).toHaveText(
        "2 updates match: Story, out of 4 loaded",
      );

      // Tab leaves the group in one step; Shift+Tab returns to the pressed chip.
      await page.keyboard.press("Tab");
      expect(await focusIsInside(group)).toBe(false);
      await expect(
        page.getByRole("combobox", { name: "Missionary" }),
      ).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(chip("Story")).toBeFocused();

      // Arrows wrap; End and Home jump to the ends.
      await page.keyboard.press("End");
      await expect(chip("Update")).toBeFocused();
      await page.keyboard.press("ArrowRight");
      await expect(chip("All")).toBeFocused();
      await page.keyboard.press("ArrowLeft");
      await expect(chip("Update")).toBeFocused();
      await page.keyboard.press("Space");
      await expect(result).toHaveText(
        "1 update matches: Update, out of 4 loaded",
      );
      await expect(articles).toHaveCount(1);
      await snap(page, testInfo, `donor-feed-filtered-${viewport.label}`);

      await page.keyboard.press("Home");
      await expect(chip("All")).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(chip("All")).toHaveAttribute("aria-pressed", "true");
      await expect(result).toHaveText("");
      await expect(articles).toHaveCount(4);
      expect(await axeViolations(page, testInfo, "donor-feed")).toEqual([]);

      await page.getByRole("combobox", { name: "Missionary" }).click();
      await page.getByRole("option", { name: "Grace Okafor" }).click();
      await expect(articles).toHaveCount(2);
      await expect(articles.first()).toContainText("Grace Okafor");
      await expect(articles.last()).toContainText("Grace Okafor");

      expect(
        await axeViolations(page, testInfo, "donor-feed-by-worker"),
      ).toEqual([]);
    });

    test(`Giving history: the filter menus are named and work from the keyboard at ${viewport.label}`, async ({
      page,
    }, testInfo) => {
      await signIn(page, DONOR_APP, viewport);
      await page.route(
        (url) => url.pathname === "/api/donor/portal",
        (route) =>
          route.request().method() === "GET"
            ? json(route, { portal: portalSnapshot(AVERY) })
            : route.continue(),
      );
      await open(page, DONOR_APP, "/donor-dashboard/history");

      const search = page.getByRole("textbox", {
        name: "Search giving history",
      });

      const typeTrigger = page.getByRole("button", { name: /^Type: / });
      const statusTrigger = page.getByRole("button", { name: /^Status: / });
      const result = page.locator('p[role="status"][aria-atomic="true"]');
      await hydrated(page, search);
      await expect(page.getByTestId("giving-history-live")).toBeVisible();
      await expect(typeTrigger).toHaveAccessibleName("Type: All types");
      await expect(statusTrigger).toHaveAccessibleName("Status: All statuses");

      // From the search box, Tab reaches the Type menu next.
      await search.click();
      await page.keyboard.press("Tab");
      await expect(typeTrigger).toBeFocused();
      await page.keyboard.press("Enter");
      const menu = page.getByRole("menu");
      await expect(menu).toBeVisible();
      await expect(menu.getByRole("group", { name: "Type" })).toBeVisible();
      const allTypes = menu.getByRole("menuitemradio", { name: "All types" });

      const monthly = menu.getByRole("menuitemradio", {
        name: "Monthly gift",
      });

      await expect(allTypes).toHaveAttribute("aria-checked", "true");
      await expect(monthly).toHaveAttribute("aria-checked", "false");
      await expect(allTypes).toBeFocused();
      await page.keyboard.press("ArrowDown");
      await expect(monthly).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(monthly).toHaveAttribute("aria-checked", "true");
      await expect(result).toHaveText(`2 gifts match in ${YEAR}: Monthly gift`);
      await snap(page, testInfo, `donor-history-type-menu-${viewport.label}`);
      // A radio item keeps the menu open; Escape closes it to its trigger.
      await page.keyboard.press("Escape");
      await expect(menu).toBeHidden();
      await expect(typeTrigger).toBeFocused();
      await expect(typeTrigger).toHaveAccessibleName("Type: Monthly gift");
      await expect(typeTrigger).toHaveText("Monthly");

      // The Status menu, opened with the arrow key.
      await page.keyboard.press("Tab");
      await expect(statusTrigger).toBeFocused();
      await page.keyboard.press("ArrowDown");
      await expect(menu).toBeVisible();
      await expect(menu.getByRole("group", { name: "Status" })).toBeVisible();
      const paid = menu.getByRole("menuitemradio", { name: "Paid" });
      await expect(
        menu.getByRole("menuitemradio", { name: "All statuses" }),
      ).toBeFocused();
      await page.keyboard.press("ArrowDown");
      await expect(paid).toBeFocused();
      await page.keyboard.press("Space");
      await expect(paid).toHaveAttribute("aria-checked", "true");
      await expect(result).toHaveText(
        `1 gift matches in ${YEAR}: Monthly gift, Paid`,
      );
      await page.keyboard.press("Escape");
      await expect(statusTrigger).toBeFocused();
      await expect(statusTrigger).toHaveAccessibleName("Status: Paid");

      // Reopened, the menu starts on its first item, with the choice still
      // checked; choosing "All statuses" clears that filter.
      await page.keyboard.press("Enter");

      const allStatuses = menu.getByRole("menuitemradio", {
        name: "All statuses",
      });

      await expect(allStatuses).toBeFocused();
      await expect(paid).toHaveAttribute("aria-checked", "true");
      await page.keyboard.press("Enter");
      await expect(allStatuses).toHaveAttribute("aria-checked", "true");
      await expect(paid).toHaveAttribute("aria-checked", "false");
      await page.keyboard.press("Escape");
      await expect(statusTrigger).toBeFocused();
      await expect(statusTrigger).toHaveAccessibleName("Status: All statuses");
      await expect(result).toHaveText(`2 gifts match in ${YEAR}: Monthly gift`);

      expect(await axeViolations(page, testInfo, "donor-history")).toEqual([]);
    });

    test(`Settings: Enter saves the details once, a blank first name is flagged, and a refused save leaves the form read-only at ${viewport.label}`, async ({
      page,
    }, testInfo) => {
      await signIn(page, DONOR_APP, viewport);
      const patches: Captured[] = [];
      let refuse = false;
      let profile = { ...AVERY, firstName: "Avery", lastName: "Brooks" };
      await page.route(
        (url) => url.pathname === "/api/donor/portal",
        async (route) => {
          const request = route.request();

          if (request.method() === "GET") {
            await json(route, { portal: portalSnapshot(profile) });

            return;
          }

          if (request.method() !== "PATCH") {
            await route.continue();

            return;
          }

          const body = requestBody(route);
          patches.push({ method: "PATCH", url: request.url(), body });

          if (refuse) {
            await json(route, { error: "Forbidden" }, 403);

            return;
          }

          const parsedPatch = profilePatchSchema.safeParse(body);

          if (!parsedPatch.success) {
            await json(route, { error: "Expected a profile patch" }, 400);

            return;
          }

          profile = { ...profile, ...parsedPatch.data };
          await json(route, { saved: true, portal: portalSnapshot(profile) });
        },
      );
      await open(page, DONOR_APP, "/donor-dashboard/settings");

      const form = page.getByRole("form", { name: "Your details" });
      const firstName = form.getByRole("textbox", { name: "First name" });
      const lastName = form.getByRole("textbox", { name: "Last name" });
      const phone = form.getByRole("textbox", { name: "Phone" });
      const save = form.getByRole("button", { name: "Save changes" });
      await hydrated(page, firstName);
      await expect(firstName).toHaveValue("Avery");
      await expect(lastName).toHaveValue("Brooks");
      await expect(
        form.getByRole("group", { name: "Sign-in email" }),
      ).toContainText("hermetic-donor@example.test");
      await expect(firstName).not.toHaveAttribute("readonly", "");

      // Enter in a field submits the form once.
      await lastName.click();
      await page.keyboard.press("ControlOrMeta+A");
      await page.keyboard.type("Brooks-Rivera");
      await page.keyboard.press("Enter");
      await expect(form.getByRole("status")).toHaveText("Saved.");
      await expect(
        form.getByRole("paragraph").filter({ hasText: /^Saved\.$/ }),
      ).toBeVisible();
      expect(patches).toEqual([
        {
          method: "PATCH",
          url: new URL("/api/donor/portal", DONOR_APP.baseURL).toString(),
          body: { lastName: "Brooks-Rivera" },
        },
      ]);
      await expect(lastName).toBeFocused();
      await expect(firstName).toHaveValue("Avery");
      await expect(lastName).toHaveValue("Brooks-Rivera");
      await expect(phone).toHaveValue("+1 555 0100");

      // A blank first name is flagged on the field, which takes focus, and
      // nothing is sent.
      await firstName.click();
      await page.keyboard.press("ControlOrMeta+A");
      await page.keyboard.press("Backspace");
      await phone.click();
      await page.keyboard.press("Enter");
      await expect(firstName).toHaveAttribute("aria-invalid", "true");
      await expect(firstName).toBeFocused();
      await expect(firstName).toHaveAccessibleDescription(
        "First name is required.",
      );
      expect(patches).toHaveLength(1);
      await snap(page, testInfo, `donor-settings-invalid-${viewport.label}`);

      // Typing a name clears the flag.
      await page.keyboard.type("Avery Jane");
      await expect(firstName).not.toHaveAttribute("aria-invalid", "true");

      // The server refuses the next save: the profile becomes read-only.
      refuse = true;
      await page.keyboard.press("Enter");
      await expect(
        page.getByRole("status").filter({ hasText: "read-only" }),
      ).toBeVisible();
      expect(patches).toHaveLength(2);
      expect(patches[1]).toEqual({
        method: "PATCH",
        url: new URL("/api/donor/portal", DONOR_APP.baseURL).toString(),
        body: { firstName: "Avery Jane" },
      });

      for (const field of [firstName, lastName, phone]) {
        await expect(field).toHaveAttribute("readonly", "");
      }

      await expect(save).toBeDisabled();
      // A read-only field still takes focus but keeps its value.
      await firstName.click();
      await expect(firstName).toBeFocused();
      await page.keyboard.type("x");
      await expect(firstName).toHaveValue("Avery Jane");
      await expect(lastName).toHaveValue("Brooks-Rivera");
      await expect(phone).toHaveValue("+1 555 0100");
      // Enter in a read-only form sends nothing. A request sent after the
      // key press reaches the route only after any the key press sent.
      await page.keyboard.press("Enter");
      await expect(firstName).toBeFocused();
      await page.evaluate(() =>
        fetch("/api/donor/portal").then(() => undefined),
      );
      expect(patches).toHaveLength(2);
      await snap(page, testInfo, `donor-settings-read-only-${viewport.label}`);

      expect(await axeViolations(page, testInfo, "donor-settings")).toEqual([]);
    });

    test(`Overview: Try again on "Updates couldn't load" keeps focus while it retries and lands on the page heading at ${viewport.label}`, async ({
      page,
    }, testInfo) => {
      await signIn(page, DONOR_APP, viewport);
      await page.route(
        (url) => url.pathname === "/api/donor/portal",
        (route) =>
          route.request().method() === "GET"
            ? json(route, { portal: portalSnapshot(AVERY) })
            : route.continue(),
      );
      await page.route(
        (url) => url.pathname === "/api/donor/payment-methods",
        (route) =>
          route.request().method() === "GET"
            ? json(
                route,
                {
                  code: "billing_unavailable",
                  error:
                    "Saved payment methods and billing settings aren't available here yet.",
                },
                503,
              )
            : route.continue(),
      );
      await page.route(
        (url) => url.pathname === "/api/donor/recurring",
        (route) =>
          route.request().method() === "GET"
            ? json(route, { commitments: [], nextCursor: null })
            : route.continue(),
      );
      const feedRequests: string[] = [];
      let feedLoads = false;
      let hold: ReturnType<typeof deferred> | null = null;
      await page.route(
        (url) => url.pathname === "/api/posts",
        async (route) => {
          if (route.request().method() !== "GET") {
            await route.continue();

            return;
          }

          feedRequests.push(route.request().url());
          const loads = feedLoads;

          if (hold) {
            await hold.released;
          }

          await (loads
            ? json(route, { posts: DONOR_FEED })
            : json(route, { error: "Service unavailable" }, 503));
        },
      );
      await open(page, DONOR_APP, "/donor-dashboard");

      const heading = page.getByRole("heading", {
        level: 1,
        name: /^Welcome back/,
      });

      const latest = page.getByRole("region", { name: "Latest update" });
      const more = page.getByRole("region", { name: "More updates" });
      const alert = latest.getByRole("alert");

      const retry = latest.getByRole("button", {
        name: /^(Try again|Trying again…)$/,
      });

      await hydrated(page, heading);
      await expect(heading).toHaveText("Welcome back, Avery");
      // The query retries a failed load three times before it gives up.
      await expect(alert).toHaveText("Updates couldn't load right now", {
        timeout: 60_000,
      });
      await expect(retry).toHaveText("Try again");
      await expect(more).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(
        1,
      );
      await expect(
        latest.getByRole("link", { name: "Go to Updates" }),
      ).toHaveAttribute("href", "/donor-dashboard/feed");
      const failedLoads = feedRequests.length;
      expect(failedLoads).toBe(4);
      await snap(
        page,
        testInfo,
        `donor-overview-updates-error-${viewport.label}`,
      );
      expect(
        await axeViolations(page, testInfo, "donor-overview-updates-error"),
      ).toEqual([]);

      await heading.click();
      await tabTo(page, retry);
      feedLoads = true;
      hold = deferred();
      await page.keyboard.press("Enter");
      await expect(retry).toHaveText("Trying again…");
      await expect(retry).toBeFocused();
      await expect(retry).toHaveAttribute("aria-disabled", "true");
      await expect(more).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: "Trying again…" }),
      ).toHaveCount(1);
      await expect.poll(() => feedRequests.length).toBe(failedLoads + 1);
      // Pressing it again while it retries sends nothing more.
      await page.keyboard.press("Enter");
      await expect(retry).toBeFocused();
      hold.release();

      // The updates replace the button; focus lands on the page heading.
      await expect(
        latest.getByRole("heading", {
          name: requireItem(DONOR_FEED[0], "first donor feed item").title,
        }),
      ).toBeVisible();
      await expect(retry).toHaveCount(0);
      await expect(more.getByRole("link")).toHaveCount(4);
      await expect(heading).toBeFocused();
      await page.evaluate(() =>
        fetch("/api/donor/portal").then(() => undefined),
      );
      expect(feedRequests).toHaveLength(failedLoads + 1);

      for (const url of feedRequests) {
        expect(new URL(url).searchParams.toString()).toBe(
          "status=published&limit=5",
        );
      }

      await snap(page, testInfo, `donor-overview-updates-${viewport.label}`);
      expect(await axeViolations(page, testInfo, "donor-overview")).toEqual([]);
    });
  }

  test("Giving history: the sortable header exposes aria-sort and rows are one tab stop at 1280", async ({
    page,
  }, testInfo) => {
    await signIn(page, DONOR_APP, VIEWPORTS[0]);
    await page.route(
      (url) => url.pathname === "/api/donor/portal",
      (route) =>
        route.request().method() === "GET"
          ? json(route, { portal: portalSnapshot(AVERY) })
          : route.continue(),
    );
    await open(page, DONOR_APP, "/donor-dashboard/history");

    const grid = page.getByRole("grid", { name: "Giving history" });
    const header = grid.getByRole("columnheader", { name: /^Gift to/ });
    const sortButton = header.getByRole("button");
    const rows = grid.locator("tbody").getByRole("row");
    await hydrated(page, sortButton);
    await expect(rows).toHaveCount(4);

    // Every sortable header says it is unsorted.
    for (const name of ["Date", "Gift to", "Fund", "Amount", "Payment"]) {
      await expect(
        grid.getByRole("columnheader", { name: new RegExp(`^${name}`) }),
      ).toHaveAttribute("aria-sort", "none");
    }

    // Enter on the header button sorts; aria-sort and the name follow.
    await page.getByRole("textbox", { name: "Search giving history" }).click();
    await tabTo(page, sortButton);
    await page.keyboard.press("Enter");
    await expect(header).toHaveAttribute("aria-sort", "ascending");
    // The visually hidden suffix is read after the title.
    await expect(sortButton).toHaveAccessibleName(
      /^Gift to\s*, sorted ascending$/,
    );
    await expect(rows.first()).toContainText("Clean Water Fund");
    await page.keyboard.press("Enter");
    await expect(header).toHaveAttribute("aria-sort", "descending");
    await expect(sortButton).toHaveAccessibleName(
      /^Gift to\s*, sorted descending$/,
    );
    await expect(rows.first()).toContainText("Jordan Hale");
    await page.keyboard.press("Enter");
    await expect(header).toHaveAttribute("aria-sort", "none");
    await expect(sortButton).toHaveAccessibleName("Gift to");
    // Unsorted again: newest first, as the page orders them.
    await expect(rows.first()).toContainText(`Mar 2, ${YEAR}`);
    await expect(rows.nth(1)).toContainText(`Feb 15, ${YEAR}`);

    // The rows are one tab stop: the first row, until the arrows move it.
    const rowStops = () =>
      rows.evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute("tabindex")),
      );

    expect(await rowStops()).toEqual(["0", "-1", "-1", "-1"]);
    await tabTo(page, rows.first());
    await page.keyboard.press("ArrowDown");
    await expect(rows.nth(1)).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(rows.nth(2)).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(rows.nth(1)).toBeFocused();
    expect(await rowStops()).toEqual(["-1", "0", "-1", "-1"]);
    await snap(page, testInfo, "donor-history-row-focus-1280");

    // Tab moves into the focused row's link; Enter there follows the link
    // instead of being taken by the row.
    await page.keyboard.press("Tab");
    const monthlyLink = rows.nth(1).getByRole("link", { name: "Monthly gift" });
    await expect(monthlyLink).toBeFocused();
    await page.keyboard.press("Enter");
    await page.waitForURL("**/donor-dashboard/pledges", { timeout: 120_000 });

    await page.goBack();
    await hydrated(page, grid.getByRole("columnheader", { name: /^Date/ }));
    expect(await axeViolations(page, testInfo, "donor-history-grid")).toEqual(
      [],
    );
  });

  test("Giving history: on a phone each gift is a card and its link follows on Enter at 375", async ({
    page,
  }, testInfo) => {
    await signIn(page, DONOR_APP, VIEWPORTS[1]);
    await page.route(
      (url) => url.pathname === "/api/donor/portal",
      (route) =>
        route.request().method() === "GET"
          ? json(route, { portal: portalSnapshot(AVERY) })
          : route.continue(),
    );
    await open(page, DONOR_APP, "/donor-dashboard/history");

    const cards = page.getByRole("article", { name: /^Gift to / });
    const search = page.getByRole("textbox", { name: "Search giving history" });
    await hydrated(page, search);
    await expect(cards).toHaveCount(4);
    // No grid and so no row model on a phone.
    await expect(page.getByRole("grid")).toHaveCount(0);

    const monthlyLink = cards
      .nth(1)
      .getByRole("link", { name: "Monthly gift" });

    await search.click();
    await tabTo(page, monthlyLink);
    await snap(page, testInfo, "donor-history-card-link-375");
    await page.keyboard.press("Enter");
    await page.waitForURL("**/donor-dashboard/pledges", { timeout: 120_000 });
  });
});

async function checkPhonePartnerTabs(
  page: Page,
  recurring: Locator,
  width: number,
) {
  if (width !== 320) {
    return;
  }

  await expectTouchTarget(
    page.getByRole("button", { name: "Back to partner list" }),
  );
  await expect
    .configure({ soft: true })
    .poll(() =>
      recurring.evaluate((tab) => {
        const viewport = tab.closest('[data-slot="scroll-area-viewport"]');
        const rect = tab.getBoundingClientRect();
        const frame = viewport?.getBoundingClientRect();

        return (
          frame &&
          rect.left >= frame.left + 23 &&
          rect.right <= frame.right - 23
        );
      }),
    )
    .toBe(true);
}

test.describe("Missionary workspace keyboard and focus in the running app", () => {
  test.describe.configure({ timeout: 300_000 });

  test.beforeAll(async ({ playwright }) => {
    await requireApp(playwright, MISSIONARY_APP);
  });

  test.beforeEach(async ({ page }) => {
    collectConsole(page);
  });

  test.afterEach(async ({ page }, testInfo) => {
    const collected = consoleOf.get(page);

    if (!collected) {
      return;
    }

    await attachJson(testInfo, "console-errors", collected.errors);
    expect(collected.hydration, "hydration errors").toEqual([]);
  });

  async function stubTaskCounts(page: Page) {
    await page.route(
      (url) => url.pathname === "/api/missionary/tasks/counts",
      (route) =>
        json(route, {
          by_status: {
            not_started: 2,
            in_progress: 1,
            waiting: 0,
            completed: 1,
            deferred: 0,
          },
          overdue: 0,
          due_today: 0,
          oldest_overdue: null,
        }),
    );
  }

  async function stubPartnerGifts(page: Page) {
    await page.route(
      (url) => url.pathname === "/api/missionary/donors/partner-avery/gifts",
      (route) =>
        json(route, {
          gifts: [
            {
              gift_id: "00000000-0000-4000-8000-000000000001",
              gift_date: "2027-01-15",
              currency: "usd",
              amount_cents: 12_550,
              is_recurring: true,
            },
          ],
        }),
    );
  }

  async function stubTasks(page: Page) {
    const patches: Captured[] = [];
    let tasks = TASKS;
    await page.route(
      (url) => url.pathname === "/api/missionary/tasks",
      (route) => {
        if (route.request().method() !== "GET") {
          return route.continue();
        }

        const donorId = new URL(route.request().url()).searchParams.get(
          "donorId",
        );

        return json(route, {
          tasks: donorId
            ? tasks.filter((item) => item.donor_id === donorId)
            : tasks,
        });
      },
    );
    await page.route(
      (url) => url.pathname.startsWith("/api/missionary/tasks/"),
      (route) => {
        const request = route.request();

        if (request.method() !== "PATCH") {
          return route.continue();
        }

        const id = new URL(request.url()).pathname.split("/").at(-1);
        const body = requestBody(route);
        const parsedPatch = taskPatchSchema.parse(body);
        patches.push({ method: "PATCH", url: request.url(), body });
        tasks = tasks.map((item) =>
          item.id === id ? { ...item, ...parsedPatch } : item,
        );

        return json(route, { task: tasks.find((item) => item.id === id) });
      },
    );
    await stubTaskCounts(page);

    return patches;
  }

  test("a new task whose answer was lost is saved once when the person tries again", async ({
    page,
  }) => {
    await signIn(page, MISSIONARY_APP, VIEWPORTS[0]);
    await stubTaskCounts(page);
    const sent: { key: string; title: string }[] = [];
    const stored = new Map<string, MissionaryPortalTask>();
    await page.route(
      (url) => url.pathname === "/api/missionary/tasks",
      (route) => {
        const request = route.request();

        if (request.method() !== "POST") {
          return json(route, { tasks: [...stored.values()] });
        }

        const key = request.headers()["idempotency-key"] ?? "";
        const { title } = taskCreateSchema.parse(requestBody(route));
        sent.push({ key, title });

        const saved =
          stored.get(key) ??
          task({
            id: `task-${stored.size + 1}`,
            title,
            task_type: "to_do",
            status: "not_started",
            priority: "none",
            sort_key: 1,
            donor_id: null,
          });

        stored.set(key, saved);

        return sent.length === 1
          ? route.abort("connectionreset")
          : json(route, { task: saved });
      },
    );
    await open(page, MISSIONARY_APP, "/tasks");
    const addTask = page.getByRole("button", { name: "Add task", exact: true });
    await hydrated(page, addTask);
    await addTask.click();
    const dialog = page.getByRole("dialog", { name: "Create Task" });
    const title = dialog.getByRole("textbox", { name: /Title/ });
    await title.fill("Call Avery on Friday");
    const create = dialog.getByRole("button", { name: "Create Task" });
    await create.click();
    await expect(
      page.getByText(
        "We couldn’t tell whether this was saved. Try again: it won’t be saved twice.",
      ),
    ).toBeVisible();
    await expect(title).toHaveValue("Call Avery on Friday");
    await create.click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText("Call Avery on Friday")).toHaveCount(1);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[0]?.key).not.toBe("");
    expect(stored.size).toBe(1);
  });

  test("Tasks restores keyboard focus to the heading after the session recovers", async ({
    page,
  }) => {
    await signIn(page, MISSIONARY_APP, VIEWPORTS[0]);
    await stubTasks(page);
    const identity = deferred();
    let unavailable = true;

    await page.route(
      (url) =>
        url.pathname === "/api/auth/session" &&
        url.searchParams.get("profile") === "1",
      async (route) => {
        await identity.released;

        await (unavailable
          ? json(route, { user: null, profile: null }, 503)
          : route.fallback());
      },
    );

    const addTask = page.getByRole("button", { name: "Add task", exact: true });

    try {
      await open(page, MISSIONARY_APP, "/tasks");
      await hydrated(page, addTask);
      await expect(addTask).toBeDisabled();
      await expect(
        page.getByRole("button", { name: "Refresh tasks" }),
      ).toBeDisabled();
    } finally {
      identity.release();
    }

    const retry = page.getByRole("button", { name: "Try again", exact: true });
    await hydrated(page, retry);
    await expect(page.getByText("We couldn’t load your tasks.")).toBeVisible();
    await expect(addTask).toBeHidden();
    await retry.focus();
    unavailable = false;
    await retry.press("Enter");
    await expect(addTask).toBeVisible();
    await expect(addTask).toBeEnabled();
    await expect(
      page.getByRole("heading", { name: "Call Avery Brooks", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { level: 1, name: "Tasks" }),
    ).toBeFocused();
  });

  test.describe("touch layouts", () => {
    test.use({ hasTouch: true, isMobile: true, reducedMotion: "reduce" });

    test.beforeEach(async ({ page }) => {
      await page.route("**/api/follower-requests**", (route) =>
        json(route, { requests: [] }),
      );
      await page.route("**/api/missionary/portal", (route) =>
        json(route, { portal: { tasks: [], support: null } }),
      );
      await stubTaskCounts(page);
    });

    test("Giving page keeps one set of actions in reach and leaves the focused fields tappable", async ({
      page,
    }) => {
      await signIn(page, MISSIONARY_APP, VIEWPORTS[1]);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.route("**/api/profile", (route) =>
        json(route, {
          profile: {
            first_name: SAM.first,
            last_name: SAM.last,
            missionary: { tagline: "Community support" },
          },
        }),
      );
      await open(page, MISSIONARY_APP, "/profile");
      const tagline = page.getByRole("textbox", { name: "Tagline" });
      const about = page.getByRole("textbox", { name: "About you" });
      const save = page.getByRole("button", { name: "Save changes" });
      const discard = page.getByRole("button", { name: "Discard" });
      await hydrated(page, tagline);
      await expect(save).toBeDisabled();

      const receivesTouch = (field: Locator) =>
        field.evaluate((node) => {
          const box = node.getBoundingClientRect();

          return (
            document.elementFromPoint(
              box.x + box.width / 2,
              box.y + box.height / 2,
            ) === node
          );
        });

      for (const field of [tagline, about]) {
        await field.evaluate((node) => {
          window.scrollBy(
            0,
            node.getBoundingClientRect().bottom - innerHeight + 36,
          );
        });
        await field.tap();
        await page.keyboard.type("!");
        await expect(field).toBeFocused();
        await expect.poll(() => receivesTouch(field)).toBe(true);
      }

      const placeTaglineBelowHeader = () =>
        tagline.evaluate((node) => {
          const header = document.querySelector("header");
          const top = (header?.getBoundingClientRect().bottom ?? 0) + 4;
          window.scrollBy(0, node.getBoundingClientRect().top - top);
          const box = node.getBoundingClientRect();

          return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        });

      await page.setViewportSize({ width: 390, height: 480 });
      await placeTaglineBelowHeader();
      await page.keyboard.press("Shift+Tab");
      await expect(tagline).toBeFocused();
      await expect(tagline).toBeInViewport({ ratio: 1 });
      await expect.poll(() => receivesTouch(tagline)).toBe(true);
      await expect(save).toHaveCount(1);
      await expect(discard).toHaveCount(1);
      await expectTouchTarget(save);
      await expectTouchTarget(discard);
      await expect(save).toBeInViewport({ ratio: 1 });
      await expect(discard).toBeInViewport({ ratio: 1 });
      await discard.tap();
      await expect(tagline).toHaveValue("Community support");
      await expect(about).toHaveValue("");
      await expect(save).toBeDisabled();

      const point = await placeTaglineBelowHeader();
      await page.touchscreen.tap(point.x, point.y);
      await expect(tagline).toBeFocused();
      await page.keyboard.type("!");
      await expect(save).toBeEnabled();
      await expect.poll(() => receivesTouch(tagline)).toBe(true);
    });

    test("Updates distinguishes a pending account from a refused read", async ({
      page,
    }) => {
      await signIn(page, MISSIONARY_APP, VIEWPORTS[1]);
      const identity = deferred();
      await page.route(
        (url) => url.pathname === "/api/auth/session",
        async (route) => {
          await identity.released;
          await route.fallback();
        },
      );
      await page.route("**/api/posts**", (route) =>
        json(route, { error: "Unavailable" }, 403),
      );

      const refused = page.getByText(
        "Your updates are unavailable in this account.",
      );

      const editor = page.getByRole("heading", { name: "Share an update" });

      try {
        await open(page, MISSIONARY_APP, "/feed");
        await expect(
          page.getByRole("button", { name: "Search missionary pages" }),
        ).toBeVisible();
        await expect.soft(refused).toHaveCount(0, { timeout: 2500 });
        await expect
          .soft(page.getByRole("status", { name: "Loading updates" }))
          .toBeVisible({ timeout: 2500 });
        await expect(editor).toHaveCount(0);
      } finally {
        identity.release();
      }

      await expect(refused).toBeVisible();
      await expect(editor).toHaveCount(0);
    });

    test("the entire task filter stays in reach when switching to List on a tablet", async ({
      page,
    }) => {
      await signIn(page, MISSIONARY_APP, VIEWPORTS[1]);
      await page.setViewportSize({ width: 768, height: 1024 });
      await stubTasks(page);
      await open(page, MISSIONARY_APP, "/tasks");
      const list = page.getByRole("button", { name: "List view" });
      await hydrated(page, list);
      await expectTouchTarget(list);
      await list.tap();
      const rail = page.getByRole("tablist", { name: "Show tasks" });
      const all = rail.getByRole("tab", { name: "All", exact: true });
      await expect(all).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      await expectTouchTarget(
        page.getByRole("button", { name: "Refresh tasks" }),
      );
      await expectTouchTarget(page.getByPlaceholder("Search tasks…"));

      for (const width of [768, 320, 820, 1024]) {
        await page.setViewportSize({ width, height: 840 });
        expect
          .soft(await rail.evaluate((el) => el.getBoundingClientRect().right))
          .toBeLessThanOrEqual(width);
        expect
          .soft(await page.evaluate(() => document.documentElement.scrollWidth))
          .toBe(width);
      }

      await page.setViewportSize({ width: 768, height: 1024 });
      await all.tap();
      await expect(all).toHaveAttribute("aria-selected", "true");
      await page.getByRole("button", { name: "Refine" }).tap();

      const email = page.getByRole("menuitemradio", {
        name: "Email",
        exact: true,
      });

      await expectTouchTarget(email);
      await email.tap();
      await page.keyboard.press("Escape");
      await expect(email).toBeHidden();

      const clear = page.getByRole("button", {
        name: "Remove Type: Email filter",
      });

      await expectTouchTarget(clear);
      await clear.tap();
      await expect(clear).toHaveCount(0);
    });

    test("the giving chart, recent gifts and monthly amounts stay readable", async ({
      page,
    }) => {
      await signIn(page, MISSIONARY_APP, VIEWPORTS[1]);
      await page.setViewportSize({ width: 320, height: 640 });
      const church = "Grace Community Church";
      const date = new Date().toISOString();
      await page.route("**/api/missionary/portal", (route) =>
        json(route, {
          portal: {
            profile: { id: DEMO_PROFILE_ID, displayName: "Sam Carter" },
            support: {
              goalCents: 500_000,
              goalCurrency: "USD",
              recurringMonthlyCents: 200_000,
              recurringCurrency: "USD",
              monthlyPartnerCount: 1,
            },
            donorRelationships: [
              {
                id: "partner-grace",
                displayName: church,
                email: null,
                phone: null,
                preferredContact: null,
                avatarUrl: null,
                location: null,
                status: "active",
                totalGivenCents: null,
                lastGiftAt: date,
                lastGiftAmountCents: null,
                giftCount: 1,
                frequency: null,
                tags: [],
                hasActivePledge: false,
              },
            ],
            recentGifts: [
              {
                id: "gift-1",
                donorId: "partner-grace",
                date,
                amountCents: 5000,
                currency: "USD",
                type: "One-Time",
              },
            ],
            ministryUpdates: [],
            tasks: [],
          } satisfies MissionaryPortalSnapshot,
        }),
      );
      await page.route("**/api/missionaries/*/metrics**", (route) =>
        json(route, {
          currency: "USD",
          donations: [
            {
              id: "gift-1",
              donor_id: "partner-grace",
              created_at: date,
              amount: 5000,
              currency: "USD",
              status: "completed",
              donation_type: "one_time",
            },
          ],
        }),
      );
      await open(page, MISSIONARY_APP, "/");
      const chart = page.getByRole("region", { name: "Giving by month" });

      const ticks = chart.locator(
        ".recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value",
      );

      await expect(ticks.first()).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      await expect
        .configure({ soft: true })
        .poll(() =>
          ticks.evaluateAll((labels) =>
            labels
              .filter((label) => {
                const svg = label.closest("svg");

                return (
                  !svg ||
                  label.getBoundingClientRect().left <
                    svg.getBoundingClientRect().left - 1
                );
              })
              .map((label) => label.textContent),
          ),
        )
        .toEqual([]);

      const recipient = page
        .getByRole("region", { name: "Recent gifts" })
        .getByText(church, { exact: true });

      await expect(recipient).toBeVisible();
      expect
        .soft(
          await recipient.evaluate((el) => el.scrollWidth <= el.clientWidth),
        )
        .toBe(true);
      await page.setViewportSize({ width: 768, height: 1024 });

      const stats = page
        .getByRole("region", { name: "Monthly support" })
        .getByRole("definition");

      await expect(stats).toHaveCount(4);

      const positions = await stats.evaluateAll((items) =>
        items.map((item) => item.getBoundingClientRect().top),
      );

      expect.soft(positions[0]).toBe(positions[1]);
      expect.soft(positions[2]).toBe(positions[3]);
      await page.setViewportSize({ width: 1024, height: 768 });
      await page.route("**/api/missionaries/*/metrics**", (route) =>
        json(route, {
          currency: "USD",
          donations: [
            {
              id: "gift-2",
              created_at: date,
              amount: 271_607_226,
              currency: "USD",
              status: "completed",
              donation_type: "one_time",
            },
          ],
          lastYear: {
            giftCount: 1,
            medianGiftCents: 271_607_226,
            priorPartners: 0,
            retainedPartners: 0,
          },
        }),
      );
      await open(page, MISSIONARY_APP, "/analytics");

      const total = page
        .getByRole("region", { name: "Given in the last 12 months" })
        .getByText("$2,716,072.26", { exact: true });

      await expect(total).toBeVisible();
      expect(
        await total.evaluate(
          (node) => node.scrollWidth <= node.clientWidth + 1,
        ),
      ).toBe(true);
    });

    for (const width of [320, 768, 1024]) {
      test(`partner names, locations and monthly badges fit at ${width}px`, async ({
        page,
      }) => {
        await signIn(page, MISSIONARY_APP, VIEWPORTS[1]);
        await page.setViewportSize({ width, height: 844 });
        await page.route(
          (url) => url.pathname === "/api/missionary/donors",
          (route) =>
            json(route, {
              donors: PARTNERS,
              hasMore: false,
              nextOffset: null,
            }),
        );
        await page.route(
          (url) => url.pathname === "/api/missionary/portal",
          (route) =>
            json(route, {
              portal: {
                support: {
                  recurringMonthlyCents: 5000,
                  recurringCurrency: "USD",
                  monthlyPartnerCount: 1,
                },
              },
            }),
        );
        await open(page, MISSIONARY_APP, "/donors");

        const partnerButton = page.getByRole("button", {
          name: /^Avery Brooks/,
        });

        await hydrated(page, partnerButton);
        await page.evaluate(() => document.fonts.ready);

        for (const label of ["Sort partners", "Filter partners"]) {
          await expectTouchTarget(page.getByRole("button", { name: label }));
        }

        await expectTouchTarget(
          page.getByRole("textbox", { name: "Search partners" }),
        );

        const roster = page
          .locator('[data-slot="card"]')
          .filter({ has: partnerButton });

        const bounds = await roster.evaluate(
          (node) => node.getBoundingClientRect().right,
        );

        const locations = roster.getByText("Nashville, TN", { exact: true });
        await expect(locations).toHaveCount(PARTNERS.length);

        for (const location of await locations.all()) {
          await expect.soft(location).toBeVisible();
          expect
            .soft(
              await location.evaluate(
                (node) =>
                  node.scrollHeight <= node.clientHeight + 1 &&
                  node.scrollWidth <= node.clientWidth + 1,
              ),
            )
            .toBe(true);
        }

        await expect(roster.getByText("Active", { exact: true })).toHaveCount(
          0,
        );
        const monthly = roster.getByText("Monthly", { exact: true });
        await expect(monthly).toBeVisible();
        expect
          .soft(
            await monthly.evaluate((el) => el.getBoundingClientRect().right),
          )
          .toBeLessThanOrEqual(bounds);
        expect
          .soft(await page.evaluate(() => document.documentElement.scrollWidth))
          .toBe(width);
        await partnerButton.tap();

        const tabs = page.getByRole("tablist", {
          name: "Avery Brooks details",
        });

        await expect(tabs).toBeVisible();

        const name = page.getByRole("heading", {
          name: "Avery Brooks",
          exact: true,
        });

        await expect(name).toBeAttached();
        await expect.soft(name).toBeVisible();
        expect
          .soft(
            await name.evaluate(
              (node) => node.scrollWidth <= node.clientWidth + 1,
            ),
          )
          .toBe(true);

        const lastGift = page
          .getByText("Last gift", { exact: true })
          .locator("..")
          .getByText(`Mar 1, ${YEAR}`, { exact: true });

        await expect(lastGift).toBeVisible();
        await expect(
          page.getByText("Unavailable", { exact: true }),
        ).toHaveCount(0);
        expect
          .soft(
            await lastGift.evaluate(
              (node) => node.scrollWidth <= node.clientWidth + 1,
            ),
          )
          .toBe(true);
        await expectTouchTarget(
          page.getByRole("button", { name: "Partner actions" }),
        );

        const recurring = tabs.getByRole("tab", {
          name: "Recurring",
          exact: true,
        });

        await recurring.tap();
        await expect(recurring).toHaveAttribute("aria-selected", "true");
        const panel = page.getByRole("tabpanel", { name: "Recurring" });
        await expect(
          panel.getByText("Total Paid", { exact: true }),
        ).toBeVisible();

        const overflow = (view: Locator) =>
          view.evaluate((el) => {
            const region = el.closest('[data-slot="scroll-area-viewport"]');

            return region
              ? region.scrollWidth - region.clientWidth
              : el.scrollWidth - el.clientWidth;
          });

        expect.soft(await overflow(panel)).toBeLessThanOrEqual(1);

        await checkPhonePartnerTabs(page, recurring, width);

        await tabs.getByRole("tab", { name: "Contact", exact: true }).tap();
        const contact = page.getByRole("tabpanel", { name: "Contact" });
        await expect(
          contact.getByText("partner-avery@example.test"),
        ).toBeVisible();
        expect.soft(await overflow(contact)).toBeLessThanOrEqual(1);
        await stubPartnerGifts(page);
        await tabs.getByRole("tab", { name: "Giving", exact: true }).tap();
        const giving = page.getByRole("tabpanel", { name: "Giving" });
        await expect(giving.getByText("$125.50")).toBeVisible();
        expect.soft(await overflow(giving)).toBeLessThanOrEqual(1);
      });
    }
  });

  for (const viewport of VIEWPORTS) {
    test(`Tasks: the view toggle group, the Refine menu and completing a task keep focus in place at ${viewport.label}`, async ({
      page,
    }, testInfo) => {
      await signIn(page, MISSIONARY_APP, viewport);
      const patches = await stubTasks(page);
      await open(page, MISSIONARY_APP, "/tasks");

      const viewGroup = page.getByRole("group", { name: "Task view" });
      const views = viewGroup.getByRole("button");
      const board = viewGroup.getByRole("button", { name: "Board view" });
      const list = viewGroup.getByRole("button", { name: "List view" });
      await hydrated(page, board);

      const checkbox = (title: string) =>
        page.getByRole("checkbox", { name: `Mark ${title} complete` });

      // Wide screens open on the board, phones on the list.
      await verifyInitialTaskView(page, views, board, list, viewport);

      await expect(list).toBeFocused();
      await expect(
        page.getByRole("tablist", { name: "Show tasks" }),
      ).toBeVisible();
      await expect(checkbox("Call Avery Brooks")).toBeVisible();
      await snap(page, testInfo, `missionary-tasks-list-${viewport.label}`);

      // Completing the first open task from the list with Space: the row
      // leaves the Open list and focus lands on the checkbox now in its place.
      await tabTo(page, checkbox("Call Avery Brooks"));
      await page.keyboard.press("Space");
      await expect(checkbox("Call Avery Brooks")).toHaveCount(0);
      await expect(checkbox("Email the Rivera family")).toBeFocused();
      expect(patches).toEqual([
        {
          method: "PATCH",
          url: new URL(
            "/api/missionary/tasks/task-call",
            MISSIONARY_APP.baseURL,
          ).toString(),
          body: { status: "completed" },
        },
      ]);

      // The Refine menu: named radio groups, the current choice checked.
      const refine = page.getByRole("button", { name: "Refine" });
      await tabTo(page, refine, { backwards: true });
      await page.keyboard.press("Enter");
      const menu = page.getByRole("menu");
      await expect(menu).toBeVisible();
      const typeGroup = menu.getByRole("group", { name: "Task type" });
      await expect(typeGroup).toBeVisible();
      await expect(menu.getByRole("group", { name: "Priority" })).toBeVisible();
      const allTypes = menu.getByRole("menuitemradio", { name: "All types" });
      await expect(allTypes).toHaveAttribute("aria-checked", "true");
      await expect(allTypes).toBeFocused();
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowDown");
      const email = menu.getByRole("menuitemradio", { name: "Email" });
      await expect(email).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(email).toHaveAttribute("aria-checked", "true");
      await expect(allTypes).toHaveAttribute("aria-checked", "false");
      await snap(page, testInfo, `missionary-tasks-refine-${viewport.label}`);
      await page.keyboard.press("Escape");
      await expect(menu).toBeHidden();
      await expect(refine).toBeFocused();
      await expect(checkbox("Email the Rivera family")).toBeVisible();
      await expect(checkbox("Thank Grace Community Church")).toHaveCount(0);

      expect(await axeViolations(page, testInfo, "missionary-tasks")).toEqual(
        [],
      );
    });

    test(
      `Partners: stats and search keep the roster in place at ${viewport.label}`,
      { tag: "@layout-stability" },
      async ({ page }) => {
        await signIn(page, MISSIONARY_APP, viewport);
        const profile = deferred();
        const donors = deferred();
        const portal = deferred();
        await page.route(
          (url) => url.pathname === "/rest/v1/profiles",
          async (route) => {
            await profile.released;
            await route.fallback();
          },
        );
        await page.route(
          (url) => url.pathname === "/api/missionary/donors",
          async (route) => {
            await donors.released;
            await json(route, {
              donors: PARTNERS,
              hasMore: false,
              nextOffset: null,
            });
          },
        );
        await page.route(
          (url) => url.pathname === "/api/missionary/portal",
          async (route) => {
            await portal.released;
            await json(route, {
              portal: {
                support: {
                  recurringMonthlyCents: null,
                  recurringCurrency: null,
                  monthlyPartnerCount: 1,
                },
              },
            });
          },
        );

        try {
          await open(page, MISSIONARY_APP, "/donors");
          const heading = page.getByRole("heading", { name: /^All partners/ });

          const header = page.locator('[data-slot="card-header"]').filter({
            has: heading,
          });

          const search = page.getByRole("textbox", { name: "Search partners" });

          const emptyDetail = page.getByText("Choose a partner", {
            exact: true,
          });

          const geometry = () =>
            header.evaluate((element) => {
              const { top, bottom, left } = element.getBoundingClientRect();

              return {
                top: top + window.scrollY,
                bottom: bottom + window.scrollY,
                actions: Array.from(
                  element.querySelectorAll('button[aria-label$=" partners"]'),
                  (button) => button.getBoundingClientRect().left - left,
                ),
              };
            });

          await hydrated(page, search);
          await page.evaluate(async () => {
            await document.fonts.ready;
          });
          await expect(heading).toHaveAccessibleName("All partners");
          const pending = await geometry();
          expect(pending.actions).toHaveLength(2);

          const emptyBefore = await captureDesktopEmptyDetail(
            emptyDetail,
            viewport,
          );

          profile.release();
          await expect(
            page
              .getByRole("button", { name: "Add partner", exact: true })
              .first(),
          ).toBeVisible({ timeout: 30_000 });

          await verifyDesktopEmptyDetailY(emptyDetail, emptyBefore, viewport);

          donors.release();
          await expect(
            page.getByText(String(PARTNERS.length), { exact: true }),
          ).toBeVisible({ timeout: 30_000 });
          expect.soft((await geometry()).top).toBe(pending.top);

          portal.release();
          await expect(
            page
              .getByText(/Committed amount unavailable/)
              .filter({ visible: true }),
          ).toBeVisible({ timeout: 30_000 });
          expect.soft((await geometry()).top).toBe(pending.top);

          const ready = await geometry();
          await search.fill("Avery");

          const clear = page.getByRole("button", {
            name: "Clear all",
            exact: true,
          });

          await expect(clear).toBeVisible();
          await expect(heading).toHaveAccessibleName("All partners (1)");
          expect.soft(await geometry()).toEqual(ready);

          await clear.click();
          await expect(search).toBeFocused();
          await expect(search).toHaveValue("");
          await expect(heading).toHaveAccessibleName("All partners");
          expect(await geometry()).toEqual(ready);
        } finally {
          profile.release();
          donors.release();
          portal.release();
        }
      },
    );

    test(`Partners: Sort and Filter radio menus, filter chip removal focus and the detail tabs at ${viewport.label}`, async ({
      page,
    }, testInfo) => {
      await signIn(page, MISSIONARY_APP, viewport);
      await stubTasks(page);
      await page.route(
        (url) => url.pathname === "/api/missionary/donors",
        (route) =>
          route.request().method() === "GET"
            ? json(route, {
                donors: PARTNERS,
                hasMore: false,
                nextOffset: null,
              })
            : route.continue(),
      );
      await open(page, MISSIONARY_APP, "/donors");

      const sort = page.getByRole("button", { name: "Sort partners" });
      const filter = page.getByRole("button", { name: "Filter partners" });
      const search = page.getByRole("textbox", { name: "Search partners" });

      const partnerButton = (name: string) =>
        page.getByRole("button", { name: new RegExp(`^${name}`) });

      const order = () =>
        page
          .getByRole("button", {
            name: /^(Avery Brooks|Grace Community Church|Morgan Lee)/,
          })
          .evaluateAll((nodes) =>
            nodes.map(
              (node) =>
                ["Avery Brooks", "Grace Community Church", "Morgan Lee"].find(
                  (name) => node.textContent?.includes(name),
                ) ?? "",
            ),
          );

      await hydrated(page, sort);
      await expect(partnerButton("Avery Brooks")).toBeVisible();
      // Newest gift first.
      await expect
        .poll(order)
        .toEqual(["Avery Brooks", "Grace Community Church", "Morgan Lee"]);

      // Sort: a named radio group; arrows and Enter pick Name.
      await page.getByRole("heading", { name: /^All partners/ }).click();
      await tabTo(page, sort);
      await page.keyboard.press("Enter");
      const menu = page.getByRole("menu");
      await expect(menu).toBeVisible();
      await expect(menu.getByRole("group", { name: "Sort by" })).toBeVisible();
      const lastGift = menu.getByRole("menuitemradio", { name: "Last gift" });
      const byName = menu.getByRole("menuitemradio", { name: "Name" });
      await expect(lastGift).toHaveAttribute("aria-checked", "true");
      await expect(lastGift).toBeFocused();
      await page.keyboard.press("ArrowDown");
      await expect(byName).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(byName).toHaveAttribute("aria-checked", "true");
      await expect(lastGift).toHaveAttribute("aria-checked", "false");
      await page.keyboard.press("Escape");
      await expect(menu).toBeHidden();
      await expect(sort).toBeFocused();
      // Descending by default, so Z to A.
      await expect
        .poll(order)
        .toEqual(["Morgan Lee", "Grace Community Church", "Avery Brooks"]);

      await page.keyboard.press("Tab");
      await expect(filter).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(menu).toBeVisible();
      await expect(menu.getByRole("menuitemradio")).toHaveText([
        "All",
        "Gives monthly",
        "Doesn’t give monthly",
      ]);
      await expect(menu.getByRole("menuitemcheckbox")).toHaveCount(0);
      await expect(
        menu.getByRole("group", { name: "Monthly giving" }),
      ).toBeVisible();
      await expect(
        menu.getByRole("menuitemradio", { name: "All" }),
      ).toBeFocused();

      const givesMonthly = menu.getByRole("menuitemradio", {
        name: "Gives monthly",
      });

      await page.keyboard.press("ArrowDown");
      await expect(givesMonthly).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(givesMonthly).toHaveAttribute("aria-checked", "true");
      await snap(
        page,
        testInfo,
        `missionary-partners-filter-${viewport.label}`,
      );
      await page.keyboard.press("Escape");
      await expect(filter).toBeFocused();
      await expect.poll(order).toEqual(["Avery Brooks"]);

      const clearMonthly = page.getByRole("button", {
        name: "Clear recurring filter",
      });

      await search.click();
      await page.keyboard.press("Tab");
      await expect(clearMonthly).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(clearMonthly).toHaveCount(0);
      await expect(search).toBeFocused();
      await expect.poll(order).toHaveLength(3);

      // Detail tabs: one tab stop, arrows move, Enter selects.
      await tabTo(page, partnerButton("Avery Brooks"));
      await page.keyboard.press("Enter");
      const tabs = page.getByRole("tablist", { name: "Avery Brooks details" });
      await expect(tabs).toBeVisible();

      await verifyPhoneDetailBackFocus(page, viewport);

      const tab = (name: string) => tabs.getByRole("tab", { name });
      await expect(tab("Overview")).toHaveAttribute("aria-selected", "true");
      await expectOneTabStop(tabs.getByRole("tab"), "Overview");
      await tabTo(page, tab("Overview"));
      await page.keyboard.press("ArrowRight");
      await expect(tab("Tasks")).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(tab("Tasks")).toHaveAttribute("aria-selected", "true");
      await expect(
        page.getByRole("tabpanel", { name: "Tasks" }).getByRole("checkbox", {
          name: "Mark Call Avery Brooks complete",
        }),
      ).toBeVisible();
      await expectOneTabStop(tabs.getByRole("tab"), "Tasks");
      await page.keyboard.press("End");
      await expect(tab("Giving")).toBeFocused();
      await stubPartnerGifts(page);
      await page.keyboard.press("Enter");
      await expect(tab("Giving")).toHaveAttribute("aria-selected", "true");
      await expect(page.getByText("$125.50")).toBeVisible();
      const partnerTag = page.getByText("Monthly Partner", { exact: true });
      await expect.poll(() => effectiveOpacity(partnerTag)).toBe(1);
      await snap(page, testInfo, `missionary-partner-tabs-${viewport.label}`);
      expect(
        await axeViolations(page, testInfo, "missionary-partners"),
      ).toEqual([]);

      // Recurring shows the active pledge that makes Avery a monthly giver.
      await page.keyboard.press("ArrowLeft");
      await expect(tab("Recurring")).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(tab("Recurring")).toHaveAttribute("aria-selected", "true");
      await expect(
        page
          .getByRole("tabpanel", { name: "Recurring" })
          .getByRole("progressbar", {
            name: "Recurring gift progress, $100.00 monthly",
          }),
      ).toHaveAttribute("aria-valuenow", "50");
      await snap(
        page,
        testInfo,
        `missionary-partner-recurring-${viewport.label}`,
      );
      expect(
        await axeViolations(page, testInfo, "missionary-partner-recurring"),
      ).toEqual([]);
    });

    test(`Updates: the composer's type toggle group, Cancel editing focus and the read-only composer at ${viewport.label}`, async ({
      page,
    }, testInfo) => {
      await signIn(page, MISSIONARY_APP, viewport);
      const posts: Captured[] = [];
      await page.route(
        (url) => url.pathname === "/api/posts",
        (route) => {
          const request = route.request();

          if (request.method() === "GET") {
            const status = new URL(request.url()).searchParams.get("status");

            return json(route, {
              posts: status === "published" ? [PUBLISHED_UPDATE] : [],
            });
          }

          if (request.method() === "POST") {
            posts.push({
              method: "POST",
              url: request.url(),
              body: requestBody(route),
            });

            return json(route, { error: "Forbidden" }, 403);
          }

          return route.continue();
        },
      );
      await page.route(
        (url) => url.pathname === "/api/follower-requests",
        (route) =>
          route.request().method() === "GET"
            ? json(route, { requests: [] })
            : route.continue(),
      );
      await open(page, MISSIONARY_APP, "/feed");

      const composer = page.getByRole("region", { name: "Share an update" });
      const group = page.getByRole("group", { name: "Type of update" });
      const chips = group.getByRole("button");

      const chip = (name: string) =>
        group.getByRole("button", { name, exact: true });

      const title = page.getByRole("textbox", { name: "Title" });

      const editor = page.getByRole("textbox", {
        name: "Update content",
        exact: true,
      });

      await hydrated(page, chip("Update"));
      await expect(composer).toBeVisible();
      await expect(chips).toHaveText([
        "Update",
        "Story",
        "Prayer request",
        "Milestone",
      ]);
      await expect(chip("Update")).toHaveAttribute("aria-pressed", "true");
      await expectOneTabStop(chips, "Update");

      // Arrows move; Enter presses; Tab leaves the group in one step.
      await chip("Update").click();
      await page.keyboard.press("ArrowRight");
      await expect(chip("Story")).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(chip("Story")).toHaveAttribute("aria-pressed", "true");
      await expect(chip("Update")).toHaveAttribute("aria-pressed", "false");
      await expectOneTabStop(chips, "Story");
      await page.keyboard.press("Tab");
      await expect(title).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(chip("Story")).toBeFocused();
      await page.keyboard.press("ArrowLeft");
      await page.keyboard.press("Space");
      await expect(chip("Update")).toHaveAttribute("aria-pressed", "true");

      // Editing a published update, then Cancel editing: the button leaves
      // with the edit and focus lands on the composer heading.
      const actions = page.getByRole("button", {
        name: `Update actions for ${PUBLISHED_UPDATE.title}`,
      });

      await actions.click();
      const menu = page.getByRole("menu");
      await expect(menu).toBeVisible();
      await menu.getByRole("menuitem", { name: "Edit" }).click();
      await expect(
        page.getByRole("heading", { name: "Edit update" }),
      ).toBeVisible();
      await expect(title).toHaveValue(PUBLISHED_UPDATE.title);
      await expect(chip("Story")).toHaveAttribute("aria-pressed", "true");
      const cancel = page.getByRole("button", { name: "Cancel editing" });
      await tabTo(page, cancel, { backwards: true, limit: 80 });
      await page.keyboard.press("Enter");
      await expect(cancel).toHaveCount(0);
      const heading = page.getByRole("heading", { name: "Share an update" });
      await expect(heading).toBeFocused();
      await expect(title).toHaveValue("");
      await expect(chip("Update")).toHaveAttribute("aria-pressed", "true");

      // The writable composer passes axe.
      expect(
        await axeViolations(page, testInfo, "missionary-feed-writable"),
      ).toEqual([]);

      // While writable, the editor's bottom row holds its formatting
      // controls and the composer's actions.
      const editorRoot = composer.locator('[data-slot="rich-text-editor"]');

      const formatting = editorRoot.getByRole("toolbar", {
        name: "Text formatting",
      });

      const publish = editorRoot.getByRole("button", { name: "Publish" });
      const saveDraft = editorRoot.getByRole("button", { name: "Save draft" });

      const audience = editorRoot.getByRole("button", {
        name: "Who can see this: Public",
      });

      await expect(formatting).toBeVisible();
      await expect(
        editorRoot.getByText("0 words", { exact: true }),
      ).toBeVisible();

      for (const action of [audience, saveDraft, publish]) {
        await expect(action).toBeVisible();
      }

      // Writing is refused (403): the composer turns read-only and keeps the
      // words, and says why.
      await chip("Milestone").click();
      await title.click();
      await page.keyboard.type("Water project finished");
      await editor.click();
      await page.keyboard.type("All twelve wells are pumping.");
      await expect(publish).toBeEnabled();
      await publish.click();
      // The refused save says it was not saved because updates are
      // read-only, and offers no Try again: a retry cannot help.
      const toasts = page.locator("[data-sonner-toast]");
      await expect(
        toasts.filter({
          hasText:
            "Your updates are read-only, so this wasn’t saved. Your draft is kept.",
        }),
      ).toHaveCount(1);
      await expect(toasts.filter({ hasText: "Try again" })).toHaveCount(0);
      await expect(
        page.getByText("Couldn’t save your update. Try again."),
      ).toHaveCount(0);
      const content = composer.locator('[data-slot="card-content"]');

      const notice = content.getByRole("status").filter({
        hasText: "Your updates are read-only.",
      });

      await expect(notice).toBeVisible();
      expect(posts).toHaveLength(1);
      expect(posts[0]?.body).toMatchObject({
        title: "Water project finished",
        post_type: "Milestone",
        visibility: "public",
        status: "published",
        media: [],
      });
      expect(JSON.stringify(posts[0]?.body)).toContain(
        "All twelve wells are pumping.",
      );

      const reason =
        "Your updates are read-only. Your readable draft is kept, but cannot be submitted.";

      await expect(notice).toHaveText(reason);
      // The notice opens the card's content, above the type of update; the
      // card's header keeps only its title and description.
      expect(
        await content.evaluate((node) => node.firstElementChild?.textContent),
      ).toBe(reason);
      await expect(
        composer.locator('[data-slot="card-header"]').getByRole("status"),
      ).toHaveCount(0);
      await snap(page, testInfo, `missionary-feed-refused-${viewport.label}`);
      // Publish stays in the editor's bottom row and keeps focus.
      await expect(publish).toBeFocused();

      // The kept draft is read-only at full strength, not dimmed. The editor
      // keeps its bottom row, word count and actions included, and drops
      // only its formatting controls.
      const wordCount = editorRoot.getByText("5 words", { exact: true });
      await expect(formatting).toHaveCount(0);
      await expect(editorRoot).toHaveAttribute("data-readonly", "");
      await expect(editorRoot).not.toHaveAttribute("data-disabled");
      await expect(editor).toHaveAttribute("contenteditable", "false");
      await expect(editor).toHaveAttribute("aria-readonly", "true");
      await expect(editor).not.toHaveAttribute("aria-disabled");
      await expect(editor).toHaveText("All twelve wells are pumping.");
      await expect(editor).toHaveAccessibleDescription(reason);
      await expect(wordCount).toBeVisible();
      expect(await effectiveOpacity(editor)).toBe(1);
      expect(await effectiveOpacity(wordCount)).toBe(1);

      await expect(title).toHaveAttribute("readonly", "");
      await expect(title).toHaveValue("Water project finished");
      await expect(title).toHaveAccessibleDescription(reason);
      await expect(group).toHaveAccessibleDescription(reason);

      for (const name of ["Update", "Story", "Prayer request", "Milestone"]) {
        await expect(chip(name)).toBeDisabled();
      }

      await expect(chip("Milestone")).toHaveAttribute("aria-pressed", "true");

      // The actions stay in the editor and reachable, so the reason is
      // heard, but do nothing.
      for (const action of [audience, saveDraft, publish]) {
        await expect(action).toBeVisible();
        await expect(action).toBeDisabled();
        await expect(action).toHaveAttribute("aria-disabled", "true");
        await expect(action).toHaveAccessibleDescription(reason);
      }

      await page.keyboard.press("Enter");
      await expect(publish).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(saveDraft).toBeFocused();
      await page.keyboard.press("Enter");
      await page.keyboard.press("Space");
      await expect(saveDraft).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(audience).toBeFocused();
      await page.keyboard.press("Enter");
      // An opened menu would take focus.
      await expect(audience).toBeFocused();
      await expect(audience).not.toHaveAttribute("aria-expanded", "true");
      await expect(page.getByRole("menu")).toHaveCount(0);

      // A read-only title and editor keep focus and their words.
      await title.click();
      await page.keyboard.type("!");
      await expect(title).toHaveValue("Water project finished");
      await editor.click();
      await page.keyboard.type(" More");
      await expect(editor).toHaveText("All twelve wells are pumping.");
      // A request sent after the key presses reaches the route only after
      // any they sent.
      await page.evaluate(() =>
        fetch("/api/posts?status=published").then(() => undefined),
      );
      expect(posts).toHaveLength(1);
      await snap(page, testInfo, `missionary-feed-read-only-${viewport.label}`);

      expect(
        await axeViolations(page, testInfo, "missionary-feed-read-only"),
      ).toEqual([]);
    });

    test(`Updates: Try again on a failed Drafts load keeps focus while it retries and lands on the Drafts panel at ${viewport.label}`, async ({
      page,
    }, testInfo) => {
      await signIn(page, MISSIONARY_APP, viewport);
      const draftRequests: string[] = [];
      const publishedQueries = new Set<string>();
      // Drafts fail to load until the test lets them through.
      let draftsLoad = false;
      let hold: ReturnType<typeof deferred> | null = null;
      await page.route(
        (url) => url.pathname === "/api/posts",
        async (route) => {
          const request = route.request();

          if (request.method() !== "GET") {
            await route.continue();

            return;
          }

          const { searchParams } = new URL(request.url());

          if (searchParams.get("status") !== "draft") {
            publishedQueries.add(searchParams.toString());
            await json(route, { posts: [PUBLISHED_UPDATE] });

            return;
          }

          draftRequests.push(request.url());
          const loads = draftsLoad;

          if (hold) {
            await hold.released;
          }

          await (loads
            ? json(route, { posts: DRAFT_UPDATES })
            : json(route, { error: "Unable to load posts" }, 500));
        },
      );
      await page.route(
        (url) => url.pathname === "/api/follower-requests",
        (route) =>
          route.request().method() === "GET"
            ? json(route, { requests: [] })
            : route.continue(),
      );
      await open(page, MISSIONARY_APP, "/feed");

      const tabs = page.getByRole("tablist", { name: "Updates" });
      const publishedTab = tabs.getByRole("tab", { name: "Published" });
      const draftsTab = tabs.getByRole("tab", { name: /^Drafts/ });
      const draftsPanel = page.getByRole("tabpanel", { name: /^Drafts/ });
      const alert = draftsPanel.getByRole("alert");

      const retry = draftsPanel.getByRole("button", {
        name: /^(Try again|Trying again…)$/,
      });

      await hydrated(page, publishedTab);
      await expect(
        page.getByRole("heading", { name: PUBLISHED_UPDATE.title }),
      ).toBeVisible();
      expect([...publishedQueries]).toEqual([
        "status=published&scope=own&limit=100&offset=0",
      ]);

      // To the Drafts tab from the keyboard.
      await publishedTab.click();
      await expect(publishedTab).toBeFocused();
      await page.keyboard.press("ArrowRight");
      await expect(draftsTab).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(draftsTab).toHaveAttribute("aria-selected", "true");
      await expect(alert).toHaveText("We couldn’t load your drafts.");
      await expect(retry).toHaveText("Try again");
      // Development mode runs the loading effect twice.
      const initialLoads = draftRequests.length;
      expect(initialLoads).toBeGreaterThanOrEqual(1);
      await snap(page, testInfo, `missionary-drafts-error-${viewport.label}`);
      expect(
        await axeViolations(page, testInfo, "missionary-feed-drafts-error"),
      ).toEqual([]);

      // A retry that fails again: Try again keeps focus throughout, and the
      // alert is a new element, so it is announced again.
      await tabTo(page, retry);
      const firstAlert = await alert.elementHandle();
      hold = deferred();
      await page.keyboard.press("Enter");
      await expect(retry).toHaveText("Trying again…");
      await expect(retry).toBeFocused();
      await expect(retry).toHaveAttribute("aria-disabled", "true");
      await expect.poll(() => draftRequests.length).toBe(initialLoads + 1);
      // Pressing it again while it retries sends nothing more.
      await page.keyboard.press("Enter");
      hold.release();
      await expect(retry).toHaveText("Try again");
      await expect(retry).toBeFocused();
      await expect(alert).toHaveText("We couldn’t load your drafts.");
      expect(await firstAlert?.evaluate((node) => node.isConnected)).toBe(
        false,
      );
      // A request sent now reaches the route after any the presses sent.
      await page.evaluate(() =>
        fetch("/api/posts?status=published").then(() => undefined),
      );
      expect(draftRequests).toHaveLength(initialLoads + 1);

      // A retry that loads: focus lands on the Drafts panel, not the page.
      draftsLoad = true;
      hold = deferred();
      await page.keyboard.press("Space");
      await expect(retry).toHaveText("Trying again…");
      await expect(retry).toBeFocused();
      await expect.poll(() => draftRequests.length).toBe(initialLoads + 2);
      hold.release();
      await expect(
        draftsPanel.getByRole("heading", {
          name: requireItem(DRAFT_UPDATES[0], "first draft update").title,
        }),
      ).toBeVisible();
      await expect(
        draftsPanel.getByRole("heading", {
          name: requireItem(DRAFT_UPDATES[1], "second draft update").title,
        }),
      ).toBeVisible();
      await expect(retry).toHaveCount(0);
      await expect(draftsPanel).toBeFocused();
      expect(draftRequests).toHaveLength(initialLoads + 2);

      for (const url of draftRequests) {
        expect(new URL(url).searchParams.toString()).toBe(
          "status=draft&scope=own&limit=100&offset=0",
        );
      }

      await attachJson(testInfo, "draft-requests", draftRequests);
      await snap(page, testInfo, `missionary-drafts-loaded-${viewport.label}`);
      expect(
        await axeViolations(page, testInfo, "missionary-feed-drafts"),
      ).toEqual([]);
    });
  }
});
