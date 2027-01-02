import { newPublicForm } from "@asym/lib/cms/public-form";
import { AxeBuilder } from "@axe-core/playwright";
import { expect as baseExpect, test } from "@playwright/test";
import type {
  APIResponse,
  BrowserContext,
  Dialog,
  Locator,
  Page,
  Request,
  Response as PlaywrightResponse,
  Route,
} from "@playwright/test";
import { Client } from "pg";
import { z } from "zod";

import { adminBaseURL } from "./base-urls";
import {
  bodyFromPageCopy,
  copyFetchBodies,
  pairAnswers,
  takeCopies,
  trackOpenDocument,
} from "./helpers/received-bodies";
import { organizationLabel, TENANTS } from "./helpers/tenant-address";
import {
  addExpiredStubSession,
  chooseNamedOrganization,
  chooseSecondWebsite,
  chooseWebsite,
  chooseOrganization,
  createDraftPage,
  deleteDocument,
  fixturePerson,
  holdFooterPlace,
  labelSeededMedia,
  NO_IDLE_CONNECTION,
  restoreMediaAlt,
  restTitles,
  signInAs,
  signsInThroughStub,
  siteOf,
  stubControl,
  switchOrganization,
  WEB_STUDIO_COOKIE,
  webStudioScope,
  writeHeaders,
} from "./helpers/web-studio";
import {
  CLIPBOARD,
  clipboardOf,
  openLayoutClipboard,
} from "./helpers/web-studio-clipboard";
import {
  comeBackTo,
  editingAnswer,
  editingNotice,
  isAboutEditing,
  reloadWithoutMyWords,
  takeOverEditing,
} from "./helpers/web-studio-editing";
import {
  DB_LIMITS,
  documentLocks,
  firstPageVersion,
  newestPageTitle,
  preferencesContaining,
  storedNavigation,
} from "./helpers/web-studio-records";
import {
  createE2EAuthCookieValue,
  E2E_AUTH_COOKIE_NAMES,
} from "../../packages/auth/e2e-auth";

import type { ReceivedBody } from "./helpers/received-bodies";

/**
 * Web Studio under its tenant cookie (plan 5.2, "One stated exception: Web
 * Studio"; WP2b first release, slice C; AL-2675). Payload's REST routes answer
 * under `/web-studio/api`; the organization travels in a signed cookie scoped
 * to `/web-studio`, which only narrows; the admin proxy only refreshes the
 * session on those routes.
 *
 * In development fixture people sign in through signed E2E bypass cookies;
 * on a production build (`E2E_SUPABASE_STUB_URL`) through the Supabase stub,
 * which also runs the real session refresh.
 *
 * What CI proves (council C9): CI's CMS job runs this file on a development
 * server under the bypass, so each title says what holds there. There a
 * person's live rows are the signed test identity's memberships, so "no
 * longer holds a membership" means the identity is re-signed without it, and
 * "no session" means the bypass cookie is gone. Each case stands alone.
 *
 * Manual evidence, not run in CI: the same file against a production build
 * with `E2E_SUPABASE_STUB_URL` set to a running Supabase stub. There a
 * revocation goes through the stub's membership rows, an ended session is an
 * expired token the stub will not refresh, and the case marked "stub only"
 * runs the proxy's real session refresh. The handoff of each slice that
 * changes this file records those runs.
 */

declare global {
  interface Window {
    __asymDocumentMark?: true;
  }
}

const payloadIdSchema = z.union([z.string(), z.number()]);
const createdDocSchema = z.object({ doc: z.object({ id: payloadIdSchema }) });

const docsWithIdSchema = z.object({
  docs: z.array(z.object({ id: payloadIdSchema })),
});

const messageBodySchema = z.object({ message: z.string().optional() });

const titleDocSchema = z.object({ title: z.string() });

const meResponseSchema = z.object({
  user: z
    .object({
      id: payloadIdSchema.optional(),
      canPublish: z.boolean().optional(),
    })
    .nullable()
    .optional(),
});

const dialogType = (dialog: Dialog) => dialog.type();
const clearRequestSet = (requests: Set<Request>) => requests.clear();

const { demo: DEMO, second: SECOND } = TENANTS;
const expect = baseExpect.configure({ timeout: 90_000 });
const base = adminBaseURL;
const person = fixturePerson("twoTenants");

const rowIn = (tenant: string) => {
  const membership = person.memberships.find((m) => m.tenantId === tenant);

  if (!membership) {
    throw new Error(`Missing membership for tenant ${tenant}.`);
  }

  return membership.id;
};

const CLOSE_LIMIT = { timeout: 10_000 };

function firstLine(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);

  return message.split("\n")[0] ?? message;
}

async function closeLoaded(target: Page | BrowserContext, name: string) {
  const pages = "newPage" in target ? target.pages() : [target];
  const failures: string[] = [];

  try {
    await test.step(
      `${name} finishes loading`,
      async () => {
        for (const open of pages) {
          await open.waitForLoadState("load");
        }
      },
      CLOSE_LIMIT,
    );
  } catch (error) {
    failures.push(`${name} did not finish loading: ${firstLine(error)}`);
  }

  try {
    await test.step(`Close ${name}`, () => target.close(), CLOSE_LIMIT);
  } catch (error) {
    failures.push(`${name} did not close: ${firstLine(error)}`);
  }

  expect.soft(failures, `closing ${name}`).toEqual([]);
}

const MISSIONARY_IDS = {
  [DEMO]: "4f0d6c1e-2a3b-4c5d-8e6f-7a8b9c0d1e2f",
  [SECOND]: "5a1e7d2f-3b4c-4d6e-9f70-8b9c0d1e2f3a",
} as const;

function pickerMissionaryId(tenant: string) {
  const id = MISSIONARY_IDS[tenant];

  if (!id) {
    throw new Error(`Missing missionary fixture for ${tenant}`);
  }

  return id;
}

const MISSIONARY_IDS_BY_TENANT = new Map<string, string>(
  Object.entries(MISSIONARY_IDS),
);

async function plantMissionary(id: string, missionaryId: string) {
  const client = new Client({
    connectionString: process.env.DATABASE_URL,
    ...DB_LIMITS,
  });

  await client.connect();

  try {
    await client.query(
      "update cms.pages set family = 'missionary', missionary_id = $2 where id = $1",
      [id, missionaryId],
    );
    await client.query(
      "update cms._pages_v set version_family = 'missionary', version_missionary_id = $2 where parent_id = $1",
      [id, missionaryId],
    );
  } finally {
    await client.end();
  }
}

const STALE_MESSAGE =
  "This page was opened for a different organization, so changes here can't be saved. Reload the page to continue. If you just published something, go back to that organization to check it.";

// Each case's own limits (council r2 CR4, r3 CR8). CI retries a failed case
// twice and the whole CMS step has a fixed limit, so a case that hangs must
// stop before it uses the step up; and a first attempt on a development
// server that has not compiled Web Studio's views yet must be able to finish.
// Measured, the whole file on one worker:
// - in CI's order (a replay of CI's own steps, load 23 to 29), after the
//   other CMS specs have compiled the views: the first case 44 s, the slowest
//   of the rest 44 s;
// - alone on a freshly started development server, four runs at load 8 to
//   30: the first case 120 s, 132 s, 168 s, and past 240 s (cut off there);
//   the slowest of the rest 21 s, 72 s, 48.5 s and 114 s;
// - again on the same server, now warm: the first case 39 s, the rest at
//   most 35.5 s.
// So a first attempt allows 180 s, and 360 s for the first case (half again
// over the 240 s at which the slowest run was cut off); a retry runs on a
// server the first attempt has compiled for, and allows 120 s (180 s for the
// first case). The step's own limit and the retry count are set elsewhere.
const FIRST_ATTEMPT_LIMIT = 180_000;
const RETRY_LIMIT = 120_000;
const FIRST_CASE_FIRST_ATTEMPT_LIMIT = 360_000;
const FIRST_CASE_RETRY_LIMIT = 180_000;

test.beforeEach(async () => {
  test.setTimeout(test.info().retry === 0 ? FIRST_ATTEMPT_LIMIT : RETRY_LIMIT);

  if (signsInThroughStub) {
    await stubControl("reset");
  }
});

async function signIn(page: Page) {
  await signInAs(page, "admin", "twoTenants", base);
}

async function enter(page: Page, tenant: string) {
  await page.goto(`${base}/web-studio`);
  await page.waitForURL(/\/web-studio\/organization\?next=%2Fweb-studio$/);
  await chooseOrganization(page, tenant);
  await page.waitForURL((url) => url.pathname === "/web-studio");
  await expect
    .poll(async () => (await webStudioScope(page)).tenant)
    .toBe(tenant);
}

/** Marks the open document, so a later check tells a reload from a client navigation. */
async function markDocument(page: Page) {
  await page.evaluate(() => {
    window.__asymDocumentMark = true;
  });
}

/** Whether the marked document is still open; `null` while a navigation replaces it. */
async function sameDocument(page: Page) {
  try {
    return await page.evaluate(() => window.__asymDocumentMark === true);
  } catch {
    return null;
  }
}

/** Records, and accepts, any browser dialog, such as a second "leave this page?". */
function recordBrowserDialogs(page: Page) {
  const seen: string[] = [];
  page.on("dialog", async (dialog) => {
    seen.push(dialogType(dialog));
    await dialog.accept();
  });

  return seen;
}

/**
 * Deletes test documents from a fresh tab in the demo organization. A
 * failure here is reported, never thrown over the case's own error.
 */
async function deleteDocumentsInDb(
  collection: "pages" | "navigation" | "forms",
  ids: string[],
) {
  if (ids.length === 0) {
    return;
  }

  const table = `cms.${collection}`;

  const client = new Client({
    connectionString: process.env.DATABASE_URL,
    ...DB_LIMITS,
  });

  await client.connect();

  try {
    if (collection === "pages") {
      await client.query(
        "delete from cms._pages_v where parent_id = any($1::uuid[])",
        [ids],
      );
    }

    await client.query(`delete from ${table} where id = any($1::uuid[])`, [
      ids,
    ]);
  } finally {
    await client.end();
  }
}

async function cleanUp(
  page: Page,
  collection: "pages" | "navigation" | "forms",
  ...ids: string[]
) {
  if (!signsInThroughStub) {
    try {
      await deleteDocumentsInDb(collection, ids);
    } catch (error) {
      console.warn(`cleanup of ${collection} ${ids.join(", ")} failed:`, error);
    }

    return;
  }

  const tab = await page.context().newPage();

  try {
    await switchOrganization(tab, base, DEMO);
    const headers = await writeHeaders(tab, base);

    for (const id of ids) {
      await tab.request.delete(`${base}/web-studio/api/${collection}/${id}`, {
        headers: { ...headers, ...NO_IDLE_CONNECTION },
      });
    }
  } catch (error) {
    console.warn(`cleanup of ${collection} ${ids.join(", ")} failed:`, error);
  } finally {
    await closeLoaded(tab, "tab");
  }
}

/** The reload notice a Web Studio document opens when a call is refused. */
function staleNotice(page: Page) {
  return page.getByRole("alertdialog", {
    name: "This page belongs to another organization",
  });
}

/**
 * Acknowledges the reload notice with "Not now" whenever it stands in the
 * way, and records what it said. A stale tab can meet a refusal on its own
 * reads (a list or a relationship field fetching again) before the person
 * acts, and the notice opens once a document, so it may open before the
 * action under test or because of it.
 */
async function acknowledgeStaleNotice(page: Page) {
  const seen: string[] = [];
  const notice = staleNotice(page);
  await page.addLocatorHandler(notice, async () => {
    seen.push((await notice.textContent()) ?? "");
    await notice.getByRole("button", { name: "Not now" }).click();
  });

  return seen;
}

function hydratedSessionRead(page: Page, opened: string) {
  // The opened page's own session read, not the previous page's (JR13).
  return page.waitForResponse((response) => {
    if (
      new URL(response.url()).pathname !== "/web-studio/api/principal-links/me"
    ) {
      return false;
    }

    const from = response.request().headers().referer;

    return from !== undefined && new URL(from).pathname === opened;
  });
}

/**
 * Keeps the stale tab's own calls from reaching the server, so the only
 * refused call is the action under test and the notice can come only from it
 * (council r2 CR5): its reads are held unanswered (a tab that regains focus
 * reads again, a list or a relationship field, and in the app that read is
 * refused first), and its autosaves fail at once (a held autosave would keep
 * the Save button disabled).
 */
/**
 * Opens `url` and waits until Payload has started in the browser: its own
 * session read (`principal-links/me`, made once the page has hydrated) has been
 * answered, and no call to `/web-studio/api` and no server function (the
 * navigation rail asks for its recent documents through one) has been in
 * flight for a second.
 * A stale-tab case holds the page's calls and switches the other tab only
 * after that: on a cold server the page hydrates late, a field's value can
 * be on screen from the server's HTML before then, and start-up calls that
 * are held leave Payload's form half started, while those made after the
 * switch are refused and open the notice before the action under test.
 *
 * Only the opened page's own calls count, by the page they come from: the
 * page before it may still be starting when the navigation begins, and a
 * call it makes then ends with that document without ever being reported
 * finished or failed, which would keep this waiting for good.
 */
async function openStarted(page: Page, url: string) {
  const inFlight = new Set<Request>();
  const opened = new URL(url).pathname;

  const started = (request: Request) => {
    const isServerFunction = Boolean(request.headers()["next-action"]);

    if (
      !isServerFunction &&
      !new URL(request.url()).pathname.startsWith("/web-studio/api/")
    ) {
      return;
    }

    const from = request.headers().referer;

    if (!from || new URL(from).pathname !== opened) {
      return;
    }

    inFlight.add(request);
  };

  const ended = (request: Request) => {
    inFlight.delete(request);
  };

  page.on("request", started);
  page.on("requestfinished", ended);
  page.on("requestfailed", ended);

  try {
    const session = hydratedSessionRead(page, opened);
    await page.goto(url);
    await session;
    await page.waitForLoadState("load");
    await expect.poll(() => inFlight.size, { intervals: [250] }).toBe(0);
  } finally {
    page.off("request", started);
    page.off("requestfinished", ended);
    page.off("requestfailed", ended);
  }
}

function requestSeen(page: Page, pathname: string) {
  let seen = false;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === pathname) {
      seen = true;
    }
  });

  return () => seen;
}

async function openMissionControl(page: Page, organization: string) {
  const started = requestSeen(page, "/api/admin/workers/unreviewed-count");
  await page.goto(`${base}/${organization}`);
  await expect.poll(started).toBe(true);
}

function autosaveOf(collection: string, id: string) {
  return (url: URL) =>
    url.pathname === `/web-studio/api/${collection}/${id}` &&
    url.searchParams.get("autosave") === "true";
}

function refusedAutosaves(page: Page, collection: string, id: string) {
  const isAutosave = autosaveOf(collection, id);
  const failed: Request[] = [];
  page.on("requestfailed", (request) => {
    if (isAutosave(new URL(request.url()))) {
      failed.push(request);
    }
  });

  return failed;
}

async function holdOwnCalls(page: Page) {
  let holdAutosaves = true;

  await page.route(
    (url) => url.pathname.startsWith("/web-studio/api/"),
    async (route) => {
      const request = route.request();

      if (
        holdAutosaves &&
        new URL(request.url()).searchParams.get("autosave") === "true"
      ) {
        await route.abort();

        return;
      }

      if (request.method() === "GET") {
        return;
      } // never answered

      await route.continue();
    },
  );

  return () => {
    holdAutosaves = false;
  };
}

async function saveDraftAgain(page: Page, allowSaveRetry: () => void) {
  const saveDraft = page.getByRole("button", { name: /^Save Draft$/i });
  await expect(saveDraft).toBeEnabled();
  await saveDraft.hover();
  allowSaveRetry();
  await page.mouse.down();
  await page.mouse.up();
}

function excerptAround(text: string, title: string) {
  const at = text.indexOf(title);

  return at === -1
    ? ""
    : text.slice(Math.max(0, at - 80), at + title.length + 80);
}

async function expectAbsent(
  scope: Page | Locator,
  title: string,
  where: string,
) {
  const html =
    "content" in scope
      ? await scope.content()
      : await scope.evaluate((element) => element.outerHTML);

  expect
    .soft(excerptAround(html, title), `${where}: the DOM holds the title`)
    .toBe("");
  await expect
    .soft(
      scope.getByText(title, { exact: true }),
      `${where}: elements whose text is the title`,
    )
    .toHaveCount(0);
}

function recentLink(page: Page, title: string) {
  return page
    .getByRole("list", { name: "Recent", exact: true })
    .getByRole("link", { name: title, exact: true });
}

async function pinOpenDocument(page: Page) {
  const pin = page.getByRole("button", { name: "Pin to Studio home" });
  await expect(pin).toBeEnabled();
  await expect(pin).toHaveAttribute("aria-pressed", "false");
  await pin.click();
  await expect(pin).toHaveAttribute("aria-pressed", "true");
}

async function expectNoStoredTitle(stamp: string, where: string) {
  const matches = await preferencesContaining(stamp);

  const holding = matches.flatMap((row) => {
    const value = JSON.stringify(row.value) ?? "";

    return [`Alpha ${stamp}`, `Bravo ${stamp}`].flatMap((title) =>
      value.includes(title)
        ? [
            {
              key: row.key,
              title,
              value: excerptAround(value, title),
            },
          ]
        : [],
    );
  });

  expect.soft(holding, `${where}: rows that hold a title`).toEqual([]);
}

const BODY_READ_LIMIT = 30_000;
const COPY_READ_LIMIT = 5000;

async function readBody(
  response: PlaywrightResponse,
): Promise<{ text: string } | { unread: string }> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  const limit = new Promise<{ unread: string }>((resolve) => {
    timer = setTimeout(
      () => resolve({ unread: `not read within ${BODY_READ_LIMIT} ms` }),
      BODY_READ_LIMIT,
    );
  });

  const readText = async (): Promise<{ text: string } | { unread: string }> => {
    try {
      return { text: await response.text() };
    } catch (error: unknown) {
      return { unread: firstLine(error) };
    }
  };

  try {
    return await Promise.race([readText(), limit]);
  } finally {
    clearTimeout(timer);
  }
}

async function switchRecordingResponses(
  page: Page,
  tenant: string,
  scope: "all" | "studio",
) {
  await page.addInitScript(copyFetchBodies);
  await page.goto(`${base}/web-studio/organization?next=%2Fweb-studio`);
  const origin = new URL(base).origin;

  const recorded = (address: string) => {
    const url = new URL(address);

    return (
      url.origin === origin &&
      (scope === "all" || url.pathname.startsWith("/web-studio")) &&
      !url.pathname.startsWith("/_next/") &&
      !url.pathname.startsWith("/__nextjs_font/") &&
      !url.pathname.startsWith("/web-studio/organization")
    );
  };

  const isFetch = (request: Request) =>
    ["fetch", "xhr"].includes(request.resourceType());

  const icon = (url: URL) =>
    url.origin === origin && url.pathname === "/icon.svg";

  const icons = new WeakMap<Request, string>();

  const captureIcon = async (route: Route) => {
    const response = await route.fetch({ maxRedirects: 0 });

    try {
      icons.set(route.request(), await response.text());
      await route.fulfill({ response });
    } finally {
      await response.dispose();
    }
  };

  if (scope === "all") {
    await page.route(icon, captureIcon);
  }

  const inFlight = new Set<Request>();
  const documents = trackOpenDocument<Request>();
  const reads: Promise<ReceivedBody>[] = [];
  const fetched: { key: string; url: string; status: number }[] = [];
  const bodies: ReceivedBody[] = [];
  let lastStart = Date.now();

  const onRequest = (request: Request) => {
    if (!recorded(request.url())) {
      return;
    }

    lastStart = Date.now();
    documents.called(request);

    if (!isFetch(request)) {
      inFlight.add(request);
    }
  };

  const onEnded = (request: Request) => {
    inFlight.delete(request);
  };

  const onNavigated = (frame: ReturnType<Page["mainFrame"]>) => {
    if (frame !== page.mainFrame()) {
      return;
    }

    clearRequestSet(inFlight);
    documents.opened();
  };

  const onResponse = (response: PlaywrightResponse) => {
    if (!recorded(response.url())) {
      return;
    }

    const status = response.status();

    if (status >= 300 && status < 400) {
      return;
    }

    const request = response.request();
    const url = new URL(response.url());
    const label = `${request.method()} ${url.pathname}${url.search}`;

    const iconBody = icons.get(request);

    if (iconBody !== undefined) {
      bodies.push({ url: label, status, text: iconBody });

      return;
    }

    if (isFetch(request) && !documents.isFromOpenDocument(request)) {
      reads.push(
        readBody(response).then((body) =>
          "text" in body
            ? { url: label, status, ...body }
            : { url: label, status, leftWithItsDocument: true as const },
        ),
      );

      return;
    }

    if (isFetch(request)) {
      fetched.push({
        key: `${request.method()} ${response.url()}`,
        url: label,
        status,
      });

      return;
    }

    reads.push(
      readBody(response).then((body) => ({ url: label, status, ...body })),
    );
  };

  page.on("request", onRequest);
  page.on("requestfinished", onEnded);
  page.on("requestfailed", onEnded);
  page.on("response", onResponse);
  page.on("framenavigated", onNavigated);
  await chooseOrganization(page, tenant);
  await page.waitForURL((url) => url.pathname === "/web-studio");

  const settle = async () => {
    await test.step("Wait for the open page's own session read", () =>
      page.waitForFunction(
        () =>
          (window.__asymReceived ?? []).some((copy) =>
            new URL(copy.url).pathname.endsWith(
              "/web-studio/api/principal-links/me",
            ),
          ),
        undefined,
        { polling: 100, timeout: 90_000 },
      ));

    await expect
      .poll(
        async () => [
          ...[...inFlight].map((request) => new URL(request.url()).pathname),
          ...(Date.now() - lastStart < 1500 ? ["(a call just began)"] : []),
          ...((await page.evaluate(() => window.__asymAwaiting ?? 0)) > 0
            ? ["(a fetch awaits its response)"]
            : []),
        ],
        { message: "calls of the open page still loading", intervals: [100] },
      )
      .toEqual([]);
    bodies.push(...(await Promise.all(reads.splice(0))));

    const paired = await pairAnswers({
      answered: () => fetched.splice(0),
      copies: () => page.evaluate(takeCopies, COPY_READ_LIMIT),
      limit: COPY_READ_LIMIT,
    });

    bodies.push(...paired.bodies);

    for (const copy of paired.unclaimed) {
      if (recorded(copy.url)) {
        bodies.push(
          bodyFromPageCopy(
            { url: `${copy.method} ${copy.url}`, status: copy.status },
            copy,
          ),
        );
      }
    }
  };

  return {
    goto: async (url: string) => {
      await settle();
      documents.leaving();
      await page.goto(url);
    },
    stop: async () => {
      await settle();
      page.off("request", onRequest);
      page.off("requestfinished", onEnded);
      page.off("requestfailed", onEnded);
      page.off("response", onResponse);
      page.off("framenavigated", onNavigated);

      if (scope === "all") {
        await page.unroute(icon, captureIcon);
      }

      bodies.push(...(await Promise.all(reads.splice(0))));

      return bodies;
    },
  };
}

function auditReceived(
  bodies: ReceivedBody[],
  title: string,
  where: (place: string) => string,
) {
  test.info().annotations.push({
    type: "answered after its document was left",
    description: `${where("responses")}: ${
      bodies
        .flatMap((body) =>
          "leftWithItsDocument" in body ? [`${body.url} (${body.status})`] : [],
        )
        .join(", ") || "none"
    }`,
  });
  expect
    .soft(
      bodies.flatMap((body) =>
        "unread" in body
          ? [`${body.url} (${body.status}): ${body.unread}`]
          : [],
      ),
      where("responses since the switch whose body could not be read"),
    )
    .toEqual([]);
  expect
    .soft(
      bodies.flatMap((body) =>
        "text" in body && body.text.includes(title)
          ? [{ url: body.url, excerpt: excerptAround(body.text, title) }]
          : [],
      ),
      where("responses received since the switch"),
    )
    .toEqual([]);
}

async function waitForRecentDocumentLink(
  page: Page,
  received: { goto: (url: string) => Promise<void> },
  ownPage: string,
  ownTitle: string,
  titleField: Locator,
) {
  let attempt = 0;
  await expect(async () => {
    if (attempt > 0) {
      await received.goto(`${base}/web-studio/collections/pages/${ownPage}`);
      await expect(titleField).toHaveValue(ownTitle, { timeout: 30_000 });
    }

    attempt += 1;
    await received.goto(`${base}/web-studio/collections/pages`);
    await expect(recentLink(page, ownTitle)).toBeVisible({
      timeout: 5000,
    });
  }).toPass({ timeout: 90_000 });
}

async function cleanUpTenantIsolationFixtures(
  page: Page,
  created: [string, "pages", string][],
  relabelled: [string, string, string][],
  failures: unknown[],
) {
  async function finishCleanup(request: Promise<APIResponse>) {
    try {
      const response = await request;

      if (!response.ok()) {
        throw new Error(
          `Fixture cleanup returned HTTP ${response.status()} for ${new URL(response.url()).pathname}`,
        );
      }
    } catch (error) {
      failures.push(error);
    }
  }

  if (!signsInThroughStub) {
    try {
      await deleteDocumentsInDb(
        "pages",
        created.map((entry) => entry[2]),
      );
    } catch (error) {
      failures.push(error);
    }
  }

  for (const tenant of [DEMO, SECOND]) {
    try {
      await switchOrganization(page, base, tenant);
    } catch (error) {
      failures.push(error);
      continue;
    }

    if (signsInThroughStub) {
      for (const [owner, collection, id] of created) {
        if (owner === tenant) {
          await finishCleanup(
            deleteDocument(page, base, collection, id, { maxRetries: 1 }),
          );
        }
      }
    }

    for (const [owner, id, alt] of relabelled) {
      if (owner === tenant) {
        await finishCleanup(restoreMediaAlt(page, base, id, alt));
      }
    }
  }

  if (failures.length === 1) {
    throw failures[0];
  }

  if (failures.length > 1) {
    throw new AggregateError(
      failures,
      "Web Studio tenant isolation or fixture cleanup failed",
    );
  }
}

async function revokeSecondOrganizationMembership(page: Page) {
  if (signsInThroughStub) {
    await stubControl("revoke", { membershipId: rowIn(SECOND) });

    return;
  }

  await page.context().addCookies([
    {
      name: E2E_AUTH_COOKIE_NAMES.admin,
      value: await createE2EAuthCookieValue({
        userId: person.userId,
        role: person.role,
        tenantId: DEMO,
        memberships: person.memberships.filter((m) => m.tenantId !== SECOND),
      }),
      url: base,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
}

async function endAdminSession(page: Page) {
  if (signsInThroughStub) {
    await addExpiredStubSession(page.context(), base, "twoTenants", {
      refreshable: false,
    });

    return;
  }

  await page.context().clearCookies({ name: E2E_AUTH_COOKIE_NAMES.admin });
}

function trackMainFrameNavigations(page: Page) {
  const navigations: string[] = [];

  const onFrameNavigated = (frame: ReturnType<Page["mainFrame"]>) => {
    if (frame === page.mainFrame()) {
      navigations.push(frame.url());
    }
  };

  page.on("framenavigated", onFrameNavigated);

  return {
    navigations,
    stop: () => {
      page.off("framenavigated", onFrameNavigated);
    },
  };
}

function pauseMs(ms: number) {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function sortPagesByTitle(page: Page, title: Locator) {
  const sortedBy = () => new URL(page.url()).searchParams.get("sort");

  for (let turn = 0; turn < 4; turn += 1) {
    const before = sortedBy();
    await title.click();
    await expect.poll(sortedBy).not.toBe(before);

    if (sortedBy() === "title") {
      break;
    }
  }

  return sortedBy();
}

async function cleanUpCreatedPagesByTenant(
  page: Page,
  created: [string, string][],
) {
  if (signsInThroughStub) {
    const tab = await page.context().newPage();

    for (const [tenant, id] of created) {
      try {
        await switchOrganization(tab, base, tenant);
        await deleteDocument(tab, base, "pages", id);
      } catch (error) {
        console.warn(`cleanup of pages ${id} failed:`, error);
      }
    }

    await closeLoaded(tab, "tab");

    return;
  }

  await deleteDocumentsInDb(
    "pages",
    created.map(([, id]) => id),
  );
}

async function signInFromLoginPage(page: Page) {
  if (signsInThroughStub) {
    const demoAdmin = fixturePerson("demoAdmin");
    await page.getByLabel("Email").fill(`${demoAdmin.userId}@example.test`);
    await page.getByLabel("Password", { exact: true }).fill("stub-password");
    await page.getByRole("button", { name: "Sign in" }).click();

    return;
  }

  await page.getByRole("button", { name: "Demo Access" }).click();
}

const PICKER_ROWS = {
  [DEMO]: { missionary: "Demo Missionary", fund: "Demo Fund" },
  [SECOND]: { missionary: "Second Missionary", fund: "Second Fund" },
} as const;

function pickerRows(tenant: string) {
  const rows = PICKER_ROWS[tenant];

  if (!rows) {
    throw new Error(`Missing picker fixture for ${tenant}`);
  }

  return rows;
}

const PICKER_ROWS_BY_TENANT = new Map<
  string,
  { readonly missionary: string; readonly fund: string }
>(Object.entries(PICKER_ROWS));

function createPickerRouteHandler(
  seen: [string, string | undefined, string | undefined][],
  kind: "missionaries" | "funds",
) {
  return async (route: Route) => {
    const tenant = route.request().headers()["x-asym-tenant"];
    const assignment = route.request().headers()["x-asym-assignment"];
    seen.push([kind, tenant, assignment]);

    const own =
      tenant !== undefined && assignment === rowIn(tenant)
        ? PICKER_ROWS_BY_TENANT.get(tenant)
        : undefined;

    if (!own || tenant === undefined) {
      await route.fulfill({ status: 403, json: { error: "No scope" } });

      return;
    }

    await route.fulfill({
      json:
        kind === "missionaries"
          ? {
              missionaries: [
                {
                  id: MISSIONARY_IDS_BY_TENANT.get(tenant),
                  profile: { full_name: own.missionary },
                },
              ],
            }
          : { funds: [{ id: `f-${tenant}`, name: own.fund }] },
    });
  };
}

async function enterOrSwitchTenant(page: Page, tenant: string) {
  if (tenant === DEMO) {
    await enter(page, DEMO);

    return;
  }

  await switchOrganization(page, base, SECOND);
}

async function cleanUpPlantedPages(page: Page, planted: [string, string][]) {
  if (signsInThroughStub) {
    for (const [tenant, id] of planted) {
      await switchOrganization(page, base, tenant);
      await page.request.delete(`${base}/web-studio/api/pages/${id}`, {
        headers: {
          ...(await writeHeaders(page, base)),
          ...NO_IDLE_CONNECTION,
        },
      });
    }

    return;
  }

  await deleteDocumentsInDb(
    "pages",
    planted.map(([, id]) => id),
  );
}

async function verifyPublishGateByMode(page: Page, siteId: string, id: string) {
  if (signsInThroughStub) {
    await expect(page.getByRole("button", { name: /^Publish$/ })).toBeVisible();

    return;
  }

  const documentState = page.getByRole("region", {
    name: "Document state",
  });

  const publicationRow = documentState.locator("dl > div", {
    has: page.getByRole("term").getByText("Visibility", { exact: true }),
  });

  await expect(
    publicationRow.getByText("Publication state unavailable", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    publicationRow.getByRole("button", { name: "Retry" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /publish/i })).toHaveCount(0);

  const bypassPublish = await page.request.post(
    `${base}/web-studio/api/web-studio/publish`,
    {
      headers: {
        ...(await writeHeaders(page, base)),
        ...NO_IDLE_CONNECTION,
      },
      data: {
        siteId,
        page: { docId: id, versionId: id },
        reach: "listed",
      },
    },
  );

  expect(bypassPublish.status()).toBe(401);
  expect(bypassPublish.headers()["x-asym-web-studio-refusal"]).toBe(
    "no_session",
  );
}

async function verifyAndCleanPasteTarget(page: Page, pasteTarget: string) {
  const deleted = await deleteDocument(page, base, "pages", pasteTarget);

  if (signsInThroughStub) {
    expect(deleted.status()).toBe(200);

    return;
  }

  expect(deleted.status()).toBe(403);
  await deleteDocumentsInDb("pages", [pasteTarget]);
}

function requireDefined<T>(value: T | undefined, label: string): T {
  if (value === undefined) {
    throw new Error(`Missing ${label}.`);
  }

  return value;
}

test("@cms a person in two organizations sees each one's pages, documents and media only while it is selected (D-18: WP6 part 2b, the media are each organization's seeded record, relabelled and put back, since staff neither upload nor delete media before part 2c)", async ({
  page,
}) => {
  // Creates and relabels in two organizations and switches four times. As
  // the first Web Studio case it also pays for compiling the list and
  // document views on a server that has not shown them yet (limits above).
  test.setTimeout(
    test.info().retry === 0
      ? FIRST_CASE_FIRST_ATTEMPT_LIMIT
      : FIRST_CASE_RETRY_LIMIT,
  );
  await signIn(page);
  const stamp = `wsten-${Date.now()}`;
  const created: [string, "pages", string][] = [];
  const relabelled: [string, string, string][] = [];
  const failures: unknown[] = [];

  try {
    // No choice yet: Web Studio asks, and never picks the first.
    await enter(page, DEMO);
    expect(await webStudioScope(page)).toEqual({
      tenant: DEMO,
      assignment: rowIn(DEMO),
      website: await siteOf(page, base),
    });
    const demoPage = await createDraftPage(page, base, `Alpha ${stamp}`);
    created.push([DEMO, "pages", demoPage]);
    const demoMedia = await labelSeededMedia(page, base, `alpha ${stamp}`);
    relabelled.push([DEMO, demoMedia.id, demoMedia.previousAlt]);

    await switchOrganization(page, base, SECOND);
    // The document scope that Web Studio's pickers read follows the cookie.
    expect(await webStudioScope(page)).toEqual({
      tenant: SECOND,
      assignment: rowIn(SECOND),
      website: await siteOf(page, base),
    });
    const secondPage = await createDraftPage(page, base, `Bravo ${stamp}`);
    created.push([SECOND, "pages", secondPage]);
    const secondMedia = await labelSeededMedia(page, base, `bravo ${stamp}`);
    relabelled.push([SECOND, secondMedia.id, secondMedia.previousAlt]);

    for (const [tenant, own, other, ownPage, otherPage] of [
      [SECOND, "Bravo", "Alpha", secondPage, demoPage],
      [DEMO, "Alpha", "Bravo", demoPage, secondPage],
    ] as const) {
      const ownTitle = `${own} ${stamp}`;
      const otherTitle = `${other} ${stamp}`;
      const where = (place: string) => `${place}, ${own}'s organization`;
      const received = await switchRecordingResponses(page, tenant, "all");
      expect(await restTitles(page, base, "pages", stamp)).toEqual([ownTitle]);
      expect(await restTitles(page, base, "media", stamp)).toEqual([
        `${own.toLowerCase()} ${stamp}`,
      ]);
      expect(
        (
          await page.request.get(
            `${base}/web-studio/api/pages/${otherPage}?draft=true`,
            { headers: NO_IDLE_CONNECTION },
          )
        ).status(),
      ).toBe(404);
      await expectNoStoredTitle(stamp, where("stored preferences"));

      const titleField = page.getByRole("textbox", { name: /^Title/ }).first();
      await received.goto(`${base}/web-studio/collections/pages/${ownPage}`);
      await expect(titleField).toHaveValue(ownTitle);
      await pinOpenDocument(page);

      await waitForRecentDocumentLink(
        page,
        received,
        ownPage,
        ownTitle,
        titleField,
      );

      await expect(recentLink(page, ownTitle)).toBeVisible();
      await expect(
        page.getByRole("main").getByText(ownTitle).first(),
      ).toBeVisible();
      await expect
        .soft(
          page.getByText(otherTitle),
          where("the pages list, text containing the other title"),
        )
        .toHaveCount(0);
      await expectAbsent(page, otherTitle, where("the pages list"));

      await received.goto(`${base}/web-studio`);
      await expect(recentLink(page, ownTitle)).toBeVisible();
      const card = page.getByRole("region", { name: "Your documents" });
      await expect(
        card
          .getByRole("list", { name: "Pinned documents" })
          .getByRole("link", { name: ownTitle, exact: true }),
      ).toBeVisible();
      await expectAbsent(card, otherTitle, where("Your documents, Pinned"));
      await expectAbsent(page, otherTitle, where("the Studio home, Pinned"));
      await card.getByRole("tab", { name: "Recently viewed" }).click();
      await expect(
        card
          .getByRole("list", { name: "Recently viewed documents" })
          .getByRole("link", { name: new RegExp(`^${ownTitle}`) }),
      ).toBeVisible();
      await expectAbsent(
        card,
        otherTitle,
        where("Your documents, Recently viewed"),
      );
      await expectAbsent(
        page,
        otherTitle,
        where("the Studio home, Recently viewed"),
      );
      auditReceived(await received.stop(), otherTitle, where);
    }
  } catch (error) {
    failures.push(error);
  }

  await cleanUpTenantIsolationFixtures(page, created, relabelled, failures);
});

test("@cms once the person no longer holds the selected membership, the next page and REST call are denied", async ({
  page,
}) => {
  await signIn(page);
  await enter(page, SECOND);
  expect(
    (
      await page.request.get(`${base}/web-studio/api/pages?limit=1`, {
        headers: NO_IDLE_CONNECTION,
      })
    ).status(),
  ).toBe(200);

  await revokeSecondOrganizationMembership(page);

  const rest = await page.request.get(`${base}/web-studio/api/pages?limit=1`, {
    maxRedirects: 0,
    headers: NO_IDLE_CONNECTION,
  });

  expect(rest.status()).toBe(403);
  expect(rest.headers()["content-type"]).toContain("application/json");
  expect(rest.headers()["x-asym-web-studio-refusal"]).toBe("no_selection");
  // The cookie still names the revoked row; it selects nothing, and nothing
  // falls back to the organization that is left.
  const next = await page.context().newPage();
  await next.goto(`${base}/web-studio/collections/pages`);
  await expect(next).toHaveURL(/\/web-studio\/organization\?next=/);
  // Only the organizations' options, in the chooser's main region: since the
  // join, development tools add their own "Open …" buttons beside it.
  await expect(
    next.getByRole("main").getByRole("button", { name: /^Open / }),
  ).toHaveCount(1);
  await next.close();
});

test("@cms stub only: the admin proxy refreshes an expired session on a Web Studio REST call", async ({
  page,
}) => {
  test.skip(
    !signsInThroughStub,
    "Runs only through the Supabase stub: a development server under the bypass has no session to refresh.",
  );
  await signIn(page);
  await enter(page, DEMO);

  // An expired access token with a good refresh token: the proxy refreshes.
  await addExpiredStubSession(page.context(), base, "twoTenants", {
    refreshable: true,
  });

  const refreshed = await page.request.get(
    `${base}/web-studio/api/pages?limit=1`,
    { maxRedirects: 0, headers: NO_IDLE_CONNECTION },
  );

  expect(refreshed.status()).toBe(200);
  expect(
    refreshed
      .headersArray()
      .some(
        (h) =>
          h.name.toLowerCase() === "set-cookie" &&
          /^sb-[^=]+-auth-token=/.test(h.value),
      ),
  ).toBe(true);
});

test("@cms a Web Studio REST call with no session gets JSON 401 that names the refusal, and no redirect", async ({
  page,
}) => {
  await signIn(page);
  await enter(page, DEMO);
  const headers = await writeHeaders(page, base);

  await endAdminSession(page);

  for (const call of [
    () =>
      page.request.get(`${base}/web-studio/api/pages?limit=1`, {
        maxRedirects: 0,
        headers: NO_IDLE_CONNECTION,
      }),
    () =>
      page.request.patch(
        `${base}/web-studio/api/pages/00000000-0000-4000-8000-000000000001`,
        {
          maxRedirects: 0,
          headers: { ...headers, ...NO_IDLE_CONNECTION },
          data: { title: "x" },
        },
      ),
  ]) {
    const response = await call();
    expect(response.status()).toBe(401);
    expect(response.headers().location).toBeUndefined();
    expect(response.headers()["content-type"]).toContain("application/json");
    expect(response.headers()["x-asym-web-studio-refusal"]).toBe("no_session");
    const message = "Your session has ended. Sign in again to continue.";
    expect(await response.json()).toEqual({
      message,
      errors: [{ message }],
      docs: [],
    });
  }
});

test("@cms the Web Studio cookie never reaches Mission Control's /api, and a forged one selects nothing", async ({
  page,
}) => {
  await signIn(page);
  await enter(page, DEMO);

  // Scoped to /web-studio: the browser holds it for that path and below only.
  expect(
    (await page.context().cookies(`${base}/api/health`)).some(
      (c) => c.name === WEB_STUDIO_COOKIE,
    ),
  ).toBe(false);

  const cookie = requireDefined(
    (await page.context().cookies(`${base}/web-studio`)).find(
      (c) => c.name === WEB_STUDIO_COOKIE,
    ),
    "Web Studio cookie",
  );

  expect(cookie).toMatchObject({
    path: "/web-studio",
    httpOnly: true,
    sameSite: "Strict",
  });

  const sent = async (path: string) => {
    const request = page.waitForRequest(
      (r) => new URL(r.url()).pathname === path,
    );

    await page.evaluate((p) => fetch(p).then(() => undefined), path);

    return (await (await request).allHeaders()).cookie ?? "";
  };

  expect(await sent("/web-studio/api/principal-links/me")).toContain(
    `${WEB_STUDIO_COOKIE}=`,
  );
  expect(await sent("/api/health")).not.toContain(WEB_STUDIO_COOKIE);

  // A cookie the server did not sign, naming a row of another person.
  await page.context().addCookies([
    {
      ...cookie,
      value: `v1.${SECOND}.00000000-0000-4000-8000-0000000e2e11.not-a-signature`,
    },
  ]);

  const rest = await page.request.get(`${base}/web-studio/api/pages?limit=1`, {
    maxRedirects: 0,
    headers: NO_IDLE_CONNECTION,
  });

  expect(rest.status()).toBe(403);
  await page.goto(`${base}/web-studio`);
  await expect(page).toHaveURL(
    /\/web-studio\/organization\?next=%2Fweb-studio$/,
  );
});

test("@cms a write to /web-studio/api from another origin is refused and changes nothing (D-18: WP6 part 2b pages carry a Site and a family)", async ({
  page,
}) => {
  await signIn(page);
  await enter(page, DEMO);
  const stamp = `wsorigin-${Date.now()}`;
  const site = await siteOf(page, base);

  const response = await page.request.post(
    `${base}/web-studio/api/pages?draft=true`,
    {
      headers: {
        ...(await writeHeaders(page, base)),
        origin: "https://evil.example",
        ...NO_IDLE_CONNECTION,
      },
      data: {
        title: `Cross ${stamp}`,
        slug: stamp,
        site,
        family: "standard",
        _status: "draft",
      },
    },
  );

  expect(response.status()).toBe(403);
  expect(await response.json()).toEqual({
    errors: [
      {
        message: "Web Studio only accepts changes made from Web Studio itself.",
      },
    ],
  });
  expect(await restTitles(page, base, "pages", stamp)).toEqual([]);
});

test("@cms Save in a page opened for one organization, after another tab switched to the other, is refused, changes nothing and asks the person to reload (D-18: WP6 part 2b pages carry a Site and a family)", async ({
  page,
}) => {
  await signIn(page);
  await enter(page, DEMO);
  const stamp = `wsstale-${Date.now()}`;
  const id = await createDraftPage(page, base, `Form ${stamp}`);
  const site = await siteOf(page, base);

  try {
    // Tab one keeps the document open for the demo organization.
    await openStarted(page, `${base}/web-studio/collections/pages/${id}`);
    const title = page.getByRole("textbox", { name: /^Title/ }).first();
    await expect(title).toHaveValue(`Form ${stamp}`);
    // Tab two switches Web Studio to the second organization.
    const allowSaveRetry = await holdOwnCalls(page);
    const other = await page.context().newPage();
    await switchOrganization(other, base, SECOND);

    // The editor's own Save is refused, named as a refusal, and it is the
    // Save that opens the one notice (council C2, r2 CR5).
    const autosaves = refusedAutosaves(page, "pages", id);
    await title.fill(`Retargeted ${stamp}`);
    await expect
      .poll(() =>
        autosaves.some((request) =>
          request.postData()?.includes(`Retargeted ${stamp}`),
        ),
      )
      .toBe(true);
    await expect(staleNotice(page)).toHaveCount(0);
    const saveDraft = page.getByRole("button", { name: /^Save Draft$/i });
    await expect(saveDraft).toBeEnabled();

    const key = "x-asym-web-studio-save-key";

    const autosave = autosaves.find((request) =>
      request.postData()?.includes(`Retargeted ${stamp}`),
    );

    const originalKey = z.guid().parse(autosave?.headers()[key]);

    const saved = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === `/web-studio/api/pages/${id}` &&
        r.request().method() === "PATCH",
    );

    await saveDraftAgain(page, allowSaveRetry);
    const save = await saved;
    expect(save.request().headers()[key]).toBe(originalKey);
    expect(save.status()).toBe(409);
    expect(save.headers()["x-asym-web-studio-refusal"]).toBe("scope_mismatch");
    await expect(staleNotice(page)).toBeVisible();
    await expect(staleNotice(page)).toContainText(
      "Switch back to the original organization in another tab.",
    );
    await expect(page.getByRole("alertdialog")).toHaveCount(1);

    // A create from the same document is refused the same way.
    const created = await page.evaluate(
      async ({ s, site: siteId }) => {
        const response = await fetch("/web-studio/api/pages?draft=true", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            title: `New ${s}`,
            slug: `new-${s}`,
            site: siteId,
            family: "standard",
            _status: "draft",
          }),
        });

        const body: unknown = await response.json();

        return { status: response.status, body };
      },
      { s: stamp, site },
    );

    expect(created.status).toBe(409);
    expect(messageBodySchema.parse(created.body).message).toBe(STALE_MESSAGE);

    const fromTemplate = await page.evaluate(
      async ({ s, site: siteId }) => {
        const response = await fetch(
          "/web-studio/api/web-studio/create-from-template",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              starterKey: "standard",
              site: siteId,
              title: `Template ${s}`,
              slug: `template-${s}`,
            }),
          },
        );

        const body: unknown = await response.json();

        return {
          status: response.status,
          refusal: response.headers.get("x-asym-web-studio-refusal"),
          body,
        };
      },
      { s: stamp, site: await siteOf(other, base) },
    );

    expect(fromTemplate).toMatchObject({
      status: 409,
      refusal: "scope_mismatch",
    });
    expect(messageBodySchema.parse(fromTemplate.body).message).toBe(
      STALE_MESSAGE,
    );

    // Nothing changed in either organization.
    expect(await restTitles(other, base, "pages", stamp)).toEqual([]);
    await switchOrganization(other, base, DEMO);
    expect(await restTitles(other, base, "pages", stamp)).toEqual([
      `Form ${stamp}`,
    ]);
    await switchOrganization(other, base, SECOND);
    await closeLoaded(other, "other");

    // Reload, from the notice, opens the organization the cookie now selects.
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await markDocument(page);
    await staleNotice(page)
      .getByRole("button", { name: "Reload without saving" })
      .click();
    await expect.poll(() => sameDocument(page)).toBe(false);
    await expect
      .poll(async () => (await webStudioScope(page)).tenant)
      .toBe(SECOND);
  } finally {
    await cleanUp(page, "pages", id);
  }
});

test("@cms bulk delete in a list opened for one organization, after another tab switched to the other, is refused, deletes nothing and asks the person to reload", async ({
  page,
}) => {
  await signIn(page);
  await enter(page, DEMO);
  const stamp = `wsbulk-${Date.now()}`;
  const id = await createDraftPage(page, base, `Bulk ${stamp}`);

  try {
    await openStarted(
      page,
      `${base}/web-studio/collections/pages?search=${encodeURIComponent(stamp)}`,
    );
    const row = page.getByRole("checkbox", { name: `Select Bulk ${stamp}` });
    await expect(row).toBeVisible();
    await holdOwnCalls(page);
    const other = await page.context().newPage();
    await switchOrganization(other, base, SECOND);

    await row.check();
    await page
      .locator("[data-web-studio-bulk-delete]")
      .getByRole("button", { name: "Delete" })
      .click();
    await expect(page.getByText("Confirm deletion")).toBeVisible();

    // Payload deletes, or moves to trash, with one call for the selection.
    const deleted = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === "/web-studio/api/pages" &&
        ["DELETE", "PATCH"].includes(r.request().method()),
    );

    await expect(staleNotice(page)).toHaveCount(0);
    await markDocument(page);
    const tracker = trackMainFrameNavigations(page);
    await page.getByRole("button", { name: "Confirm", exact: true }).click();
    const response = await deleted;
    expect(response.status()).toBe(409);
    expect(response.headers()["x-asym-web-studio-refusal"]).toBe(
      "scope_mismatch",
    );
    await expect(staleNotice(page)).toBeVisible();
    await expect(staleNotice(page)).toContainText(STALE_MESSAGE);
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await pauseMs(1500);
    expect(tracker.navigations).toEqual([]);
    expect(await sameDocument(page)).toBe(true);
    expect((await webStudioScope(page)).tenant).toBe(DEMO);
    await expect(staleNotice(page)).toBeVisible();
    await expect(staleNotice(page)).toContainText(STALE_MESSAGE);
    tracker.stop();

    await staleNotice(page).getByRole("button", { name: "Reload" }).click();
    await expect.poll(() => sameDocument(page)).toBe(false);
    await expect
      .poll(async () => (await webStudioScope(page)).tenant)
      .toBe(SECOND);

    await switchOrganization(other, base, DEMO);
    expect(await restTitles(other, base, "pages", stamp)).toEqual([
      `Bulk ${stamp}`,
    ]);
    await closeLoaded(other, "other");
  } finally {
    await cleanUp(page, "pages", id);
  }
});

test("@cms a preferences write from a tab opened for one organization, after another tab switched to the other, answers 409 with the refusal header and asks to reload", async ({
  page,
}) => {
  await signIn(page);
  await enter(page, DEMO);
  const key = `wp6-2a-stale-pref-${Date.now()}`;

  await openStarted(page, `${base}/web-studio/collections/pages`);
  await holdOwnCalls(page);
  const other = await page.context().newPage();
  await switchOrganization(other, base, SECOND);

  try {
    await expect(staleNotice(page)).toHaveCount(0);

    const postResult = await page.evaluate(async (prefKey) => {
      const response = await fetch(
        `/web-studio/api/payload-preferences/${prefKey}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ value: { stale: true } }),
        },
      );

      const body: unknown = await response.json();

      return {
        status: response.status,
        refusal: response.headers.get("x-asym-web-studio-refusal"),
        body,
      };
    }, key);

    expect(postResult.status).toBe(409);
    expect(postResult.refusal).toBe("scope_mismatch");
    expect(messageBodySchema.parse(postResult.body).message).toBe(
      STALE_MESSAGE,
    );
    await expect(staleNotice(page)).toBeVisible();
    await expect(staleNotice(page)).toContainText(STALE_MESSAGE);

    const deleteResult = await page.evaluate(async (prefKey) => {
      const response = await fetch(
        `/web-studio/api/payload-preferences?where[key][equals]=${encodeURIComponent(prefKey)}`,
        {
          method: "DELETE",
        },
      );

      const body: unknown = await response.json();

      return {
        status: response.status,
        refusal: response.headers.get("x-asym-web-studio-refusal"),
        body,
      };
    }, key);

    expect(deleteResult.status).toBe(409);
    expect(deleteResult.refusal).toBe("scope_mismatch");
    expect(messageBodySchema.parse(deleteResult.body).message).toBe(
      STALE_MESSAGE,
    );

    await expect
      .poll(async () => (await webStudioScope(other)).tenant)
      .toBe(SECOND);
    await openStarted(other, `${base}/web-studio/collections/pages`);

    const activePost = await other.evaluate(async (prefKey) => {
      const response = await fetch(
        `/web-studio/api/payload-preferences/${prefKey}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ value: { stale: false } }),
        },
      );

      return response.status;
    }, key);

    expect(activePost).toBe(200);

    const activeDelete = await other.evaluate(async (prefKey) => {
      const response = await fetch(
        `/web-studio/api/payload-preferences?where[key][equals]=${encodeURIComponent(prefKey)}`,
        {
          method: "DELETE",
        },
      );

      return response.status;
    }, key);

    expect(activeDelete).toBe(200);
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await closeLoaded(other, "other");
  }
});

test("@cms a link clicked in a page opened before another tab switched organization reloads into the organization now chosen", async ({
  page,
}) => {
  await signIn(page);
  await enter(page, DEMO);
  const stamp = `wsnav-${Date.now()}`;
  const id = await createDraftPage(page, base, `Nav ${stamp}`);

  try {
    await page.goto(`${base}/web-studio/collections/pages/${id}`);
    await expect(
      page.getByRole("textbox", { name: /^Title/ }).first(),
    ).toHaveValue(`Nav ${stamp}`);
    await markDocument(page);
    const other = await page.context().newPage();
    await switchOrganization(other, base, SECOND);
    await closeLoaded(other, "other");
    // The person may first be told the page is stale; they carry on.
    await acknowledgeStaleNotice(page);

    // Inside Web Studio a link is a client navigation; the page it renders
    // belongs to the second organization, so the document reloads (C1).
    const hydrated = hydratedSessionRead(page, "/web-studio");
    await page
      .getByRole("link", { name: "Web Studio", exact: true })
      .first()
      .click();
    await page.waitForURL((url) => url.pathname === "/web-studio");
    await expect.poll(() => sameDocument(page)).toBe(false);
    await hydrated;
    await expect
      .poll(async () => (await webStudioScope(page)).tenant)
      .toBe(SECOND);
    await page.getByRole("button", { name: /account menu/ }).click();
    await expect(
      page.getByRole("menu").getByText(organizationLabel(SECOND)),
    ).toBeVisible();
  } finally {
    await cleanUp(page, "pages", id);
  }
});

test("@cms searching, sorting and paging a list stay in the same document", async ({
  page,
}) => {
  await signIn(page);
  await enter(page, DEMO);
  const stamp = `wslist-${Date.now()}`;
  // Two pages of results at ten rows a page.
  const ids: string[] = [];

  for (let n = 1; n <= 12; n += 1) {
    ids.push(
      await createDraftPage(
        page,
        base,
        `List ${stamp} ${String(n).padStart(2, "0")}`,
      ),
    );
  }

  try {
    await page.goto(`${base}/web-studio/collections/pages`);
    await markDocument(page);

    // Payload's list replaces the query alone; each pause in typing is one
    // replace, and none may reload the page or lose a keystroke (CR1).
    const search = page.getByRole("searchbox", { name: "Search pages" });
    await search.pressSequentially(stamp, { delay: 80 });

    const row = (n: string) =>
      page.getByRole("link", { name: `List ${stamp} ${n}`, exact: true });

    await expect(page).toHaveURL(/[?&]search=/);
    // Ten of the twelve, in whatever order Payload remembers for this person.
    await expect(
      page.getByRole("link", { name: new RegExp(`^List ${stamp} \\d\\d$`) }),
    ).toHaveCount(10);
    await expect(search).toHaveValue(stamp);
    await expect(search).toBeFocused();
    expect(await sameDocument(page)).toBe(true);

    // The column header turns the order on each click. Click at least once
    // (the remembered order may already be ascending), then until it is,
    // waiting for each click to change the address.
    const title = page.getByRole("button", { name: "Title", exact: true });
    expect(await sortPagesByTitle(page, title)).toBe("title");
    await expect(row("01")).toBeVisible();
    expect(await sameDocument(page)).toBe(true);

    // By keyboard: a development-only floating button covers the pager's
    // corner on a dev server.
    await page.getByRole("button", { name: "Go to next page" }).press("Enter");
    await expect(page).toHaveURL(/[?&]page=2/);
    await expect(row("11")).toBeVisible();
    await expect(row("01")).toHaveCount(0);
    expect(await sameDocument(page)).toBe(true);
  } finally {
    await cleanUp(page, "pages", ...ids);
  }
});

async function createMenu(page: Page, label: string) {
  const place = await holdFooterPlace();

  try {
    const created = await page.request.post(
      `${base}/web-studio/api/navigation`,
      {
        headers: { ...(await writeHeaders(page, base)), ...NO_IDLE_CONNECTION },
        data: {
          purpose: "footer",
          site: await siteOf(page, base, NO_IDLE_CONNECTION),
          label,
          items: [{ label: "Home", href: "https://example.org/" }],
        },
      },
    );

    expect(created.status()).toBe(201);
    const id = String(createdDocSchema.parse(await created.json()).doc.id);

    const locks = () => documentLocks("navigation", id);

    const remove = async () => {
      try {
        await cleanUp(page, "navigation", id);
      } finally {
        await place?.end();
      }
    };

    return { id, locks, place, remove };
  } catch (error) {
    await place?.end();
    throw error;
  }
}

test("@cms Switch organization with unsaved changes asks once, then loads the chooser as a new document (D-18: WP6 part 2b menus belong to a Site and link to absolute addresses)", async ({
  page,
}) => {
  await signIn(page);
  await enter(page, DEMO);
  const stamp = `wsleave-${Date.now()}`;

  const { id, remove } = await createMenu(page, `Leave ${stamp}`);
  const browserDialogs = recordBrowserDialogs(page);

  try {
    await page.goto(`${base}/web-studio/collections/navigation/${id}`);
    const label = page.getByRole("textbox", { name: /^Label/ }).first();
    await expect(label).toHaveValue(`Leave ${stamp}`);
    await markDocument(page);
    await label.fill(`Unsaved ${stamp}`);

    await page.getByRole("button", { name: /account menu/ }).click();
    await page.getByRole("menuitem", { name: "Switch organization" }).click();
    // Payload's own question, once; then a document load (C1), with no
    // second question from the browser.
    await page.getByRole("button", { name: "Leave anyway" }).click();
    await page.waitForURL((url) => url.pathname === "/web-studio/organization");
    await expect(
      page.getByRole("heading", { name: "Choose an organization" }),
    ).toBeVisible();
    expect(await sameDocument(page)).toBe(false);
    expect(browserDialogs).toEqual([]);
  } finally {
    await remove();
  }
});

test("@cms Back with unsaved changes asks once, keeps the text on Stay and goes back on Leave (FR-179)", async ({
  page,
}) => {
  await signIn(page);
  await enter(page, DEMO);
  const stamp = `wsback-${Date.now()}`;

  const { id, remove } = await createMenu(page, `Back ${stamp}`);
  const browserDialogs = recordBrowserDialogs(page);
  const question = page.getByRole("alertdialog");

  try {
    await page.goto(`${base}/web-studio/collections/navigation`);
    await expect(page).toHaveURL(/[?&]limit=10/);
    await page
      .getByRole("link", { name: `Back ${stamp}` })
      .first()
      .click();
    const label = page.getByRole("textbox", { name: /^Label/ }).first();
    await expect(label).toHaveValue(`Back ${stamp}`);
    await label.fill(`Unsaved ${stamp}`);

    await page.goBack({ waitUntil: "commit" });
    await expect(question).toHaveCount(1);
    await question.getByRole("button", { name: "Stay on this page" }).click();
    await expect(question).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`/navigation/${id}$`));
    await expect(label).toHaveValue(`Unsaved ${stamp}`);

    await page.goBack({ waitUntil: "commit" });
    await question.getByRole("button", { name: "Leave anyway" }).click();
    await page.waitForURL((url) =>
      url.pathname.endsWith("/web-studio/collections/navigation"),
    );
    await expect(question).toHaveCount(0);
    expect(browserDialogs).toEqual([]);
  } finally {
    await remove();
  }
});

async function typeUnsaved(
  tab: Page,
  name: string,
  locks: () => Promise<number>,
) {
  const label = tab.getByRole("textbox", { name: /^Label/ }).first();
  await expect(label).toHaveValue(name);

  await label.fill(`Unsaved ${name}`);
  await expect.poll(locks).toBe(1);
}

async function requestWebsiteSwitch(page: Page) {
  await page.getByRole("button", { name: /account menu/ }).press("Enter");
  await page.getByRole("menuitem", { name: "Switch website" }).press("Enter");
}

async function expectAccessible(page: Page, region: string) {
  const audit = await new AxeBuilder({ page })
    .include(region)
    .withTags(["wcag2a", "wcag2aa"])
    .analyze();

  expect(
    audit.violations.filter(
      ({ impact }) => impact === "critical" || impact === "serious",
    ),
  ).toEqual([]);
}

const expectToFit = (box: Locator) =>
  expect
    .poll(() => box.evaluate((node) => node.scrollWidth <= node.clientWidth))
    .toBe(true);

const expectWholeName = (name: Locator) =>
  expect
    .poll(() =>
      name.evaluate((node) => {
        const text = document.createRange();
        text.selectNodeContents(node);
        const lines = [...text.getClientRects()];

        const shown = lines.every(({ left, right, top, bottom }) =>
          [left + 1, (left + right) / 2, right - 1].every((x) =>
            node.contains(document.elementFromPoint(x, (top + bottom) / 2)),
          ),
        );

        return (
          lines.length > 0 && shown && node.scrollWidth <= node.clientWidth
        );
      }),
    )
    .toBe(true);

const showNames = (names: Locator, texts: readonly string[]) =>
  names.evaluateAll((nodes, values) => {
    for (const [index, node] of nodes.entries()) {
      node.textContent = values[index] ?? "";
    }
  }, texts);

async function inspectAccountMenu(page: Page) {
  const menu = page.getByRole("menu");

  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 940 });
    await page.getByRole("button", { name: /account menu/ }).press("Enter");
    await expect(menu).toContainText(organizationLabel(SECOND));
    await expect(
      menu.getByRole("menuitem", { name: "Switch website" }),
    ).toBeVisible();
    await expectAccessible(page, '[role="menu"]');
    await page.screenshot({
      path: test.info().outputPath(`account-menu-${width}.png`),
    });
    await expectToFit(page.locator("html"));
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
  }
}

const choiceRegion = {
  header: "[data-web-studio-shell] > header",
  main: "main",
  preview: "main",
};

async function inspectLongNames(page: Page) {
  const preview = page.locator(choiceRegion.preview);
  const names = preview.locator("p [title]");
  const long = "summer-camps.harbor-light-mission-north.example.org";
  await expect(names).toHaveCount(2);
  await showNames(names, [long, long]);

  for (const width of [320, 1440]) {
    await page.setViewportSize({ width, height: 940 });
    await expectWholeName(names.first());
    await expectWholeName(names.last());
    await expectToFit(preview);
    await page.screenshot({
      path: test.info().outputPath(`long-names-${width}.png`),
    });
  }
}

async function inspectCompactNames(page: Page) {
  const names = page.locator(choiceRegion.header).locator("p [title]");
  await expect(names).toHaveCount(2);
  const shown = await names.allTextContents();
  await page.setViewportSize({ width: 1024, height: 940 });

  for (const website of [
    "missioninternational.org",
    "missioninternational.net",
  ]) {
    await showNames(names, ["OM", website]);
    await expectWholeName(names.first());
    await expectWholeName(names.last());
  }

  await showNames(names, [
    "Harbor Light Mission International Fellowship",
    "Site 1",
  ]);
  await expectWholeName(names.last());

  await page.screenshot({
    path: test.info().outputPath("compact-names-1024.png"),
  });
  await showNames(names, shown);
}

async function inspectWebsiteChoice(
  page: Page,
  element: keyof typeof choiceRegion,
) {
  const region = choiceRegion[element];

  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 940 });
    const surface = page.locator(region);
    await expect(surface).toContainText(organizationLabel(SECOND));

    if (element !== "main") {
      await expect(
        surface.getByText("Test system", { exact: true }),
      ).toBeVisible();
      await expect(surface.getByText("English", { exact: true })).toBeVisible();
      const names = surface.locator("p [title]");
      await expect(names.first()).toBeVisible();
      await expectWholeName(names.last());
    }

    await expect(surface).toContainText(
      /Site 1|harbor-light-mission\.localhost/,
    );
    await expectToFit(surface);
    await expectAccessible(page, region);

    await page.screenshot({
      path: test.info().outputPath(`website-${element}-${width}.png`),
    });
  }

  if (element === "header") {
    await inspectCompactNames(page);
  }

  if (element === "preview") {
    await inspectLongNames(page);
  }
}

async function cleanWebsiteDocument(
  page: Page,
  collection: "pages" | "navigation",
  id: string | undefined,
  secondWebsite = false,
) {
  if (!id) {
    return;
  }

  if (!signsInThroughStub) {
    await cleanUp(page, collection, id);

    return;
  }

  const tab = await page.context().newPage();

  try {
    await switchOrganization(tab, base, SECOND);

    if (secondWebsite) {
      await chooseSecondWebsite(tab, base);
    }

    await deleteDocument(tab, base, collection, id);
  } finally {
    await closeLoaded(tab, "tab");
  }
}

test("@cms Switch website keeps unsaved menu text on Stay, then discards it on Leave and opens the linked menu only on request", async ({
  page,
}) => {
  await signIn(page);
  await enter(page, SECOND);
  const first = await siteOf(page, base);
  const name = `Menu ${Date.now()}`;
  const { id, place } = await createMenu(page, name);
  const url = `${base}/web-studio/collections/navigation/${id}`;
  const dialogs = recordBrowserDialogs(page);

  try {
    await openStarted(page, url);
    const label = page.getByRole("textbox", { name: /^Label/ }).first();
    await expect(label).toHaveValue(name);
    await inspectWebsiteChoice(page, "header");
    await inspectAccountMenu(page);
    await markDocument(page);
    await label.fill(`Unsaved ${name}`);
    await requestWebsiteSwitch(page);

    const question = page.getByRole("dialog").filter({
      has: page.getByRole("heading", { name: "Leave without saving" }),
    });

    await question
      .getByRole("button", { name: "Stay on this page" })
      .press("Enter");
    await expect(question).toHaveCount(0);
    await expect(
      page.getByRole("menuitem", { name: "Switch website" }),
    ).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /account menu/ }),
    ).toBeFocused();
    await expect(label).toHaveValue(`Unsaved ${name}`);
    expect(await sameDocument(page)).toBe(true);
    expect(await siteOf(page, base)).toBe(first);
    await requestWebsiteSwitch(page);
    await question.getByRole("button", { name: "Leave anyway" }).press("Enter");
    await expect(
      page.getByRole("heading", { name: "Choose a website" }),
    ).toBeVisible();
    expect(await sameDocument(page)).toBe(false);
    expect(dialogs).toEqual([]);
    await inspectWebsiteChoice(page, "main");
    await page
      .getByRole("button", { name: "Open Site 2", exact: true })
      .press("Enter");
    await expect(page).toHaveURL(`${base}/web-studio`);
    const second = await siteOf(page, base);
    expect(second).not.toBe(first);
    await page.goto(url);
    await expect(
      page.getByRole("heading", {
        name: /This menu belongs to another website/,
      }),
    ).toBeVisible();
    await expect(label).toHaveCount(0);
    expect(await siteOf(page, base)).toBe(second);
    await page.getByRole("button", { name: "Switch to it" }).press("Enter");
    await expect(page).toHaveURL(url);
    await expect(label).toHaveValue(name);
    expect(await siteOf(page, base)).toBe(first);
    await label.fill(`Saved ${name}`);

    const saved = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname ===
          `/web-studio/api/navigation/${id}` &&
        response.request().method() === "PATCH",
    );

    await page
      .getByRole("button", { name: "Save", exact: true })
      .press("Enter");
    expect((await saved).ok()).toBe(true);
    await requestWebsiteSwitch(page);
    await chooseNamedOrganization(page, "Site 2");
    const preview = `${base}/web-studio/preview/navigation/${id}`;
    await page.goto(preview);
    await expect(
      page.getByRole("heading", {
        name: /This menu belongs to another website/,
      }),
    ).toBeVisible();
    await expect(page.getByText("Private preview")).toHaveCount(0);
    await page.getByRole("button", { name: "Switch to it" }).click();
    await expect(page).toHaveURL(preview);
    await expect(page.getByText("Private preview")).toBeVisible();
    await inspectWebsiteChoice(page, "preview");
    await page.goto(url);
    await expect(label).toHaveValue(`Saved ${name}`);
    expect(dialogs).toEqual([]);
  } finally {
    await cleanWebsiteDocument(page, "navigation", id);
    await place?.end();
  }
});

async function verifyWebsiteDeletion(
  page: Page,
  row: Locator,
  id: string,
  title: string,
  response: PlaywrightResponse,
) {
  if (signsInThroughStub) {
    expect(response.status()).toBe(200);
    await expect(row).toHaveCount(0);
    expect(await restTitles(page, base, "pages", title)).toEqual([]);

    return;
  }

  expect(response.status()).toBe(400);
  await expect(
    page.getByText("Unable to delete 1 out of 1 Page."),
  ).toBeVisible();

  const single = await deleteDocument(page, base, "pages", id);

  expect(single.status()).toBe(403);
  await expect(row).toHaveCount(1);
  expect(await restTitles(page, base, "pages", title)).toEqual([title]);
}

test("@cms Switch website keeps same-named pages separate in a filtered list, bulk deletion and a private preview", async ({
  page,
}) => {
  await signIn(page);
  await enter(page, SECOND);
  const first = await siteOf(page, base);
  const title = `Separate ${Date.now()}`;
  const id = await createDraftPage(page, base, title);
  const preview = `${base}/web-studio/preview/pages/${id}`;
  let duplicate: string | undefined;

  try {
    await chooseSecondWebsite(page, base);
    const second = await siteOf(page, base);
    expect(second).not.toBe(first);
    duplicate = await createDraftPage(page, base, title);
    expect(duplicate).not.toBe(id);
    await openStarted(
      page,
      `${base}/web-studio/collections/pages?search=${encodeURIComponent(title)}`,
    );
    const row = page.getByRole("checkbox", { name: `Select ${title}` });
    await expect(row).toHaveCount(1);
    await expect(
      page.getByRole("link", { name: title, exact: true }).first(),
    ).toHaveAttribute("href", new RegExp(`/pages/${duplicate}$`));
    await row.check();
    await page
      .locator("[data-web-studio-bulk-delete]")
      .getByRole("button", { name: "Delete" })
      .click();

    const deleted = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/web-studio/api/pages" &&
        ["DELETE", "PATCH"].includes(response.request().method()),
    );

    await page.getByRole("button", { name: "Confirm", exact: true }).click();
    await verifyWebsiteDeletion(page, row, duplicate, title, await deleted);
    await page.goto(preview);
    await expect(
      page.getByRole("heading", {
        name: /This page belongs to another website/,
      }),
    ).toBeVisible();
    await expect(page.getByText(title, { exact: true })).toHaveCount(0);
    expect(await siteOf(page, base)).toBe(second);
    await page.getByRole("button", { name: "Switch to it" }).press("Enter");
    await expect(page).toHaveURL(preview);
    await expect(
      page.getByRole("heading", { name: title, exact: true }),
    ).toBeVisible();
    await inspectWebsiteChoice(page, "preview");
    expect(await siteOf(page, base)).toBe(first);
    expect(await restTitles(page, base, "pages", title)).toEqual([title]);
  } finally {
    await cleanWebsiteDocument(page, "pages", id);

    await cleanWebsiteDocument(page, "pages", duplicate, true);
  }
});

test("@cms Switch website in a second tab refuses a pending page save, then lets the editor save after switching back", async ({
  page,
}) => {
  await signIn(page);
  await enter(page, SECOND);
  const stamp = `ws-site-${Date.now()}`;
  const title = `Original ${stamp}`;
  const id = await createDraftPage(page, base, title);
  const other = await page.context().newPage();

  try {
    await openStarted(page, `${base}/web-studio/collections/pages/${id}`);
    const field = page.getByRole("textbox", { name: /^Title/ }).first();
    await expect(field).toHaveValue(title);
    const first = await webStudioScope(page);
    const allowSaveRetry = await holdOwnCalls(page);
    const autosaves = refusedAutosaves(page, "pages", id);
    const edited = `Changed ${stamp}`;
    await field.fill(edited);
    await expect
      .poll(() =>
        autosaves.some((request) => request.postData()?.includes(edited)),
      )
      .toBe(true);
    await chooseSecondWebsite(other, base);
    const second = await webStudioScope(other);
    expect(second.tenant).toBe(first.tenant);
    expect(second.assignment).toBe(first.assignment);
    expect(z.guid().parse(second.website)).not.toBe(
      z.guid().parse(first.website),
    );

    const saving = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/web-studio/api/pages/${id}` &&
        response.request().method() === "PATCH",
    );

    await saveDraftAgain(page, allowSaveRetry);
    const saved = await saving;
    expect(saved.status()).toBe(409);
    expect(saved.headers()["x-asym-web-studio-refusal"]).toBe("site_mismatch");
    expect(saved.request().headers()["x-asym-web-studio-site"]).toBe(
      first.website,
    );

    const notice = page.getByRole("alertdialog", {
      name: "This page is for a website that isn't open now",
    });

    await expect(notice).toContainText("Your changes are still here");
    await expect(notice).toContainText("We couldn’t confirm the save.");
    await expect(notice).toContainText("Reloading will discard your changes.");
    await expect(
      notice.getByRole("button", { name: "Reload without saving" }),
    ).toBeVisible();
    await expect(page.locator('input[name="title"]')).toHaveValue(edited);
    expect(await restTitles(other, base, "pages", stamp)).toEqual([]);
    await notice.getByRole("button", { name: "Keep form open" }).click();

    const warning = page
      .getByRole("status")
      .filter({ hasText: "original website in another tab" });

    await expect(warning).toContainText("Then save again here");
    await chooseWebsite(other, base, /Site 1|harbor-light-mission\.localhost/);
    expect((await webStudioScope(other)).website).toBe(first.website);
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await expect(field).toHaveValue(edited);

    const retry = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/web-studio/api/pages/${id}` &&
        response.request().method() === "PATCH" &&
        new URL(response.url()).searchParams.get("autosave") !== "true",
    );

    await page.getByRole("button", { name: /^Save Draft$/i }).click();
    expect((await retry).status()).toBe(200);
    await expect(warning).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Reload/ })).toHaveCount(0);
    expect(await webStudioScope(page)).toEqual(first);
    expect(await restTitles(page, base, "pages", stamp)).toEqual([edited]);
  } finally {
    await closeLoaded(other, "other website");
    await cleanWebsiteDocument(page, "pages", id);
  }
});

async function renameSelected(
  page: Page,
  collection: "navigation" | "forms",
  name: string,
) {
  const field = collection === "forms" ? "Form title" : "Label";
  await page
    .locator("[data-web-studio-bulk-actions]")
    .getByRole("button", { name: "Edit", exact: true })
    .click();
  await page.getByRole("combobox", { name: /fields to edit/i }).click();
  await page.getByRole("option", { name: field, exact: true }).click();
  const edit = page.locator(".edit-many__form");
  await edit.getByRole("textbox", { name: new RegExp(`^${field}`) }).fill(name);

  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      response.url().startsWith(`${base}/web-studio/api/${collection}?`),
  );

  await edit.getByRole("button", { name: "Save", exact: true }).click();

  return await saved;
}

test("@cms the list renames a selected menu without updating the other menu", async ({
  page,
}) => {
  await signIn(page);
  await enter(page, DEMO);
  const tag = `menu-list-${Date.now()}`;
  const { remove } = await createMenu(page, `First ${tag}`);
  const other = page.getByRole("checkbox", { name: "Select Main Navigation" });

  try {
    await page.goto(`${base}/web-studio/collections/navigation`);
    await expect(other).toHaveCount(1);
    await page.getByRole("checkbox", { name: `Select First ${tag}` }).check();
    const result = await renameSelected(page, "navigation", `Changed ${tag}`);
    expect(result.status()).toBe(200);
    await expect(
      page.getByRole("checkbox", { name: `Select Changed ${tag}` }),
    ).toHaveCount(1);
    await expect(other).toHaveCount(1);
  } finally {
    await remove();
  }
});

test("@cms the list renames two selected forms without updating the third", async ({
  page,
}) => {
  await signIn(page);
  await enter(page, DEMO);
  const tag = `form-list-${Date.now()}`;
  const site = await siteOf(page, base, NO_IDLE_CONNECTION);
  const ids: string[] = [];

  try {
    for (const title of [`First ${tag}`, `Second ${tag}`, `Third ${tag}`]) {
      const created = await page.request.post(`${base}/web-studio/api/forms`, {
        headers: { ...(await writeHeaders(page, base)), ...NO_IDLE_CONNECTION },
        data: { title, site, definition: newPublicForm("general_inquiry") },
      });

      expect(created.status()).toBe(201);
      ids.push(String(createdDocSchema.parse(await created.json()).doc.id));
    }

    await page.goto(
      `${base}/web-studio/collections/forms?where[title][like]=${tag}`,
    );

    for (const name of ["First", "Second"]) {
      await page
        .getByRole("checkbox", { name: `Select ${name} ${tag}` })
        .check();
    }

    const result = await renameSelected(page, "forms", `Changed ${tag}`);
    expect(result.status()).toBe(200);
    await expect(
      page.getByRole("checkbox", { name: `Select Changed ${tag}` }),
    ).toHaveCount(2);
    await expect(
      page.getByRole("checkbox", { name: `Select Third ${tag}` }),
    ).toBeVisible();
  } finally {
    await cleanUp(page, "forms", ...ids);
  }
});

test("@cms two editors of one organization on a document with no versions: the second meets the lock instead of overwriting, and leaving releases it (D-18: WP6 part 2b menus belong to a Site and link to absolute addresses)", async ({
  page,
  browser,
}) => {
  await signIn(page);
  await enter(page, DEMO);
  const stamp = `wslock-${Date.now()}`;

  // Navigation keeps no versions: an overwrite there could not be undone.
  const { id, locks, remove } = await createMenu(page, `Lock ${stamp}`);
  const second = await browser.newContext();

  try {
    // The first editor changes the document; Payload locks it for them.
    await page.goto(`${base}/web-studio/collections/navigation/${id}`);
    const label = page.getByRole("textbox", { name: /^Label/ }).first();
    await expect(label).toHaveValue(`Lock ${stamp}`);
    await label.fill(`First editor ${stamp}`);
    await expect.poll(locks).toBe(1);

    // The second editor, in the same organization, meets the lock.
    const other = await second.newPage();
    await signInAs(other, "admin", "demoAdmin", base);
    await other.goto(`${base}/web-studio/collections/navigation/${id}`);
    await expect(editingNotice(other, "menu")).toContainText(
      "You can read it here. If you take over, they can no longer save.",
    );
    await expect(
      other.getByRole("button", { name: "Take over editing" }),
    ).toBeVisible();
    const held = other.getByRole("textbox", { name: /^Label/ }).first();
    await expect(held).toHaveValue(`Lock ${stamp}`);
    await expect(held).toHaveJSProperty("readOnly", true);

    const save = await other.request.patch(
      `${base}/web-studio/api/navigation/${id}`,
      {
        headers: {
          ...(await writeHeaders(other, base)),
          ...NO_IDLE_CONNECTION,
        },
        data: { label: "Second editor" },
      },
    );

    expect(save.status()).toBe(423);
    expect(save.headers()).not.toHaveProperty("x-asym-web-studio-refusal");
    expect(await save.json()).toEqual({
      errors: [
        {
          message:
            "Someone else is editing this menu. Wait until they finish, then try again.",
        },
      ],
    });

    const stored = await storedNavigation(id);

    expect(stored.label).toBe(`Lock ${stamp}`);

    // The first editor leaves (Payload asks about the unsaved change); the
    // edit view releases the lock, and the second editor can open it freely.
    await page
      .getByRole("navigation", { name: "breadcrumb" })
      .getByRole("link", { name: "Navigation" })
      .click();
    await page.getByRole("button", { name: "Leave anyway" }).click();
    await page.waitForURL((url) =>
      url.pathname.endsWith("/web-studio/collections/navigation"),
    );
    await expect.poll(locks).toBe(0);
    await comeBackTo(other);
    await expect(editingNotice(other, "menu")).toContainText(
      "Nobody else is editing this menu now.",
    );
    await other
      .getByRole("button", { name: "Continue editing" })
      .press("Enter");
    await expect(held).toBeEditable();
    await expect(held).toBeFocused();
    await expect(held).toHaveValue(`Lock ${stamp}`);
  } finally {
    await closeLoaded(second, "second");
    await remove();
  }
});

test("@cms Back with unsaved text gives the edit lock back, from a menu opened in the list or by its address (FR-183)", async ({
  page,
}) => {
  await signIn(page);
  await enter(page, DEMO);
  const name = `Lock back ${Date.now()}`;
  const { id, locks, remove } = await createMenu(page, name);
  const list = `${base}/web-studio/collections/navigation`;
  const inList = page.getByRole("link", { name }).first();

  recordBrowserDialogs(page);

  const answerWebStudio = () =>
    page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Leave anyway" })
      .click();

  const answeredByBrowser = () =>
    expect(page.getByRole("alertdialog")).toHaveCount(0);

  const ways = [
    { open: () => inList.click(), leave: answerWebStudio },
    { open: () => page.goto(`${list}/${id}`), leave: answeredByBrowser },
  ] as const;

  try {
    for (const { leave, open } of ways) {
      await page.goto(list);
      await expect(page).toHaveURL(/[?&]limit=10/);
      await expect(inList).toBeVisible();
      await open();
      await typeUnsaved(page, name, locks);
      await page.goBack({ waitUntil: "commit" });
      await leave();
      await page.waitForURL((url) =>
        url.pathname.endsWith("/web-studio/collections/navigation"),
      );
      await expect.poll(locks).toBe(0);
    }
  } finally {
    await remove();
  }
});

test("@cms closing the tab gives the edit lock back, also one that was taken over (FR-183)", async ({
  page,
  browser,
}) => {
  await signIn(page);
  await enter(page, DEMO);
  const name = `Lock close ${Date.now()}`;
  const { id, locks, remove } = await createMenu(page, name);
  const address = `${base}/web-studio/collections/navigation/${id}`;
  const second = await browser.newContext();

  const closeTab = async (tab: Page) => {
    recordBrowserDialogs(tab);
    await tab.close({ runBeforeUnload: true });
    await expect.poll(() => tab.isClosed()).toBe(true);
  };

  try {
    const tab = await page.context().newPage();
    await tab.goto(address);
    await typeUnsaved(tab, name, locks);
    await closeTab(tab);
    await expect.poll(locks).toBe(0);

    await page.goto(address);
    await typeUnsaved(page, name, locks);

    const other = await second.newPage();
    await signInAs(other, "admin", "demoAdmin", base);
    await second.newPage();
    await other.goto(address);
    await takeOverEditing(other, "menu");
    await typeUnsaved(other, name, locks);
    await expect(editingNotice(other, "menu")).toHaveCount(0);
    await closeTab(other);
    await expect.poll(locks).toBe(0);
  } finally {
    await second.close();
    await remove();
  }
});

test("@cms a lock check that a closing tab still sends takes no edit lock (FR-183)", async ({
  page,
}) => {
  await signIn(page);
  await enter(page, DEMO);
  const name = `Lock late ${Date.now()}`;
  const { id, locks, remove } = await createMenu(page, name);

  try {
    await page.goto(`${base}/web-studio/collections/navigation/${id}`);

    const checked = page.waitForRequest(
      (request) =>
        request.method() === "POST" &&
        (request.postData() ?? "").includes('"returnLockStatus":true'),
    );

    await typeUnsaved(page, name, locks);
    const check = await checked;

    const released = page.waitForResponse(
      (response) =>
        response.request().method() === "DELETE" &&
        new URL(response.url()).pathname.endsWith("/payload-locked-documents"),
    );

    await page.evaluate(() =>
      window.dispatchEvent(
        new PageTransitionEvent("pagehide", { persisted: false }),
      ),
    );
    expect((await released).status()).toBe(200);
    await expect(locks()).resolves.toBe(0);

    const answer = await page.evaluate(
      async ({ body, headers }) => {
        const response = await fetch(window.location.href, {
          method: "POST",
          body,
          headers,
        });

        return response.status;
      },
      { body: check.postData(), headers: check.headers() },
    );

    expect(answer).toBe(200);
    await expect(locks()).resolves.toBe(0);
  } finally {
    await remove();
  }
});

test('@cms the overview\'s "Your documents" card lists what the person viewed, in the organization selected only', async ({
  page,
}) => {
  // The card reads the person's recently viewed documents through one of
  // Payload's server functions. The name it was written with, beta.3's, is
  // not one Payload 4.0.0-beta.9 registers: every call answered 500, and the
  // card showed only "Couldn't load documents" (AL-2675).
  await signIn(page);
  await enter(page, DEMO);
  const stamp = `wsdash-${Date.now()}`;
  const created: [string, string][] = [];
  const title = page.getByRole("textbox", { name: /^Title/ }).first();

  try {
    // Viewing a document records it in the person's recently viewed list.
    const alpha = await createDraftPage(page, base, `Alpha ${stamp}`);
    created.push([DEMO, alpha]);
    await page.goto(`${base}/web-studio/collections/pages/${alpha}`);
    await expect(title).toHaveValue(`Alpha ${stamp}`);
    await switchOrganization(page, base, SECOND);
    const bravo = await createDraftPage(page, base, `Bravo ${stamp}`);
    created.push([SECOND, bravo]);
    await page.goto(`${base}/web-studio/collections/pages/${bravo}`);
    await expect(title).toHaveValue(`Bravo ${stamp}`);

    for (const [tenant, own, other] of [
      [SECOND, "Bravo", "Alpha"],
      [DEMO, "Alpha", "Bravo"],
    ] as const) {
      // The chooser lands on the overview, as it does for the person.
      const received = await switchRecordingResponses(page, tenant, "studio");
      const card = page.getByRole("region", { name: "Your documents" });
      await expect(
        card
          .getByRole("list", { name: "Pinned documents" })
          .or(card.getByText("No pinned documents")),
      ).toBeVisible();
      await card.getByRole("tab", { name: "Recently viewed" }).click();

      const viewed = card.getByRole("list", {
        name: "Recently viewed documents",
      });

      await expect(
        viewed.getByRole("link", { name: new RegExp(`^${own} ${stamp}`) }),
      ).toBeVisible();
      await expect(
        viewed.getByRole("link", { name: new RegExp(`^${other} ${stamp}`) }),
      ).toHaveCount(0);
      await expect(card.getByRole("alert")).toHaveCount(0);

      const titles = await page.evaluate(async (marker) => {
        const response = await fetch(
          `/web-studio/api/pages?draft=true&depth=0&where[title][like]=${encodeURIComponent(marker)}`,
        );

        return { status: response.status, body: await response.text() };
      }, stamp);

      expect(titles.status).toBe(200);
      expect(titles.body).toContain(`${own} ${stamp}`);
      const bodies = await received.stop();

      expect(
        bodies.some(
          (body) =>
            body.url.startsWith("GET /web-studio/api/pages?") &&
            "text" in body &&
            body.text.includes(`${own} ${stamp}`),
        ),
      ).toBe(true);
      auditReceived(
        bodies,
        `${other} ${stamp}`,
        (place) =>
          `${place}, ${own}'s organization with the HTTP cache enabled`,
      );
    }
  } finally {
    await cleanUpCreatedPagesByTenant(page, created);
  }
});

test("@cms nothing of Payload's answers under /api, old media links are no longer sent to the new route, and Mission Control's /api answers as before (D-18: WP6 part 2b signs in as principal-links, and a media file address finds nothing until part 2c)", async ({
  page,
  request,
}) => {
  await signIn(page);
  await enter(page, DEMO);

  // A media link that still holds the old address is no longer sent on,
  // signed out, as the donor's image optimizer asked for one release.
  // Playwright's own request context carries no cookie.
  const media = await request.fetch(
    `${base}/api/media/file/anything.png?width=640`,
    { maxRedirects: 0, headers: NO_IDLE_CONNECTION },
  );

  expect(media.status()).toBe(404);
  expect(media.headers().location).toBeUndefined();
  expect(
    (
      await page.request.get(
        `${base}/web-studio/api/media/file/anything.png?width=640`,
        { maxRedirects: 0, headers: NO_IDLE_CONNECTION },
      )
    ).status(),
  ).toBe(404);

  for (const [method, path, data] of [
    ["GET", "/api/pages?limit=1", undefined],
    ["GET", "/api/principal-links/me", undefined],
    ["POST", "/api/graphql", { query: "{ __typename }" }],
  ] as const) {
    const response = await page.request.fetch(`${base}${path}`, {
      method,
      maxRedirects: 0,
      headers: {
        origin: base,
        "content-type": "application/json",
        ...NO_IDLE_CONNECTION,
      },
      data,
    });

    expect(response.status(), path).toBe(404);
  }

  expect(
    (
      await page.request.get(`${base}/web-studio/api/principal-links/me`, {
        headers: NO_IDLE_CONNECTION,
      })
    ).status(),
  ).toBe(200);
  expect(
    (
      await page.request.get(`${base}/api/health`, {
        headers: NO_IDLE_CONNECTION,
      })
    ).status(),
  ).toBe(200);
});

// Council on the joined release, JC1: Web Studio's pages are a segment of
// their own. Sign-in with Web Studio as its next page used to replace softly
// into it; the scope provider then rendered nothing and reloaded, so every
// signed-out visit paid two renders of Payload's layout and a blank page.
test("@cms signing in with a Web Studio page next renders that page once, as one document load", async ({
  page,
}) => {
  const target = "/web-studio/collections/pages";
  const documents: string[] = [];
  const flightsBeforeDocument: string[] = [];
  page.on("request", (request) => {
    if (request.frame() !== page.mainFrame()) {
      return;
    }

    const url = new URL(request.url());

    if (url.pathname !== target) {
      return;
    }

    if (request.resourceType() === "document") {
      documents.push(url.pathname);
    } else if (
      documents.length === 0 &&
      (request.headers().rsc === "1" || url.searchParams.has("_rsc"))
    ) {
      flightsBeforeDocument.push(url.href);
    }
  });

  await page.goto(`${base}/login?next=${encodeURIComponent(target)}`);
  await signInFromLoginPage(page);

  await page.waitForURL((url) => url.pathname === target);
  await expect(
    page
      .getByTestId("web-studio-native-shell")
      .or(page.getByText("ask your administrator to check your access"))
      .first(),
  ).toBeVisible();

  expect(flightsBeforeDocument).toEqual([]);
  expect(documents).toEqual([target]);
});

// Council on the joined release, JC1: the chooser is under /web-studio but
// is not a Web Studio page. When the gate sends a Web Studio page there
// during a client navigation, it lands on a new document, and nothing of
// the old organization's scope is left in it.
test("@cms a Web Studio page whose choice is gone sends the person to the chooser as a new document, with no organization's scope", async ({
  page,
}) => {
  await signIn(page);
  await enter(page, DEMO);
  await page.goto(`${base}/web-studio/collections/pages`);
  await expect(
    page.locator(`[data-web-studio-scope="${DEMO}"]`).first(),
  ).toBeAttached();
  await markDocument(page);

  // The choice is gone (the cookie expired or was cleared); the person holds
  // two staff rows, so the next Web Studio page asks again. The page's own
  // calls are refused meanwhile, and the notice that says so may open first;
  // the person carries on with "Not now".
  const notice = page.getByRole("alertdialog", {
    name: "Choose an organization first",
  });

  await page.addLocatorHandler(notice, async () => {
    await notice.getByRole("button", { name: "Not now" }).click();
  });
  await page.context().clearCookies({ name: WEB_STUDIO_COOKIE });
  await page
    .getByRole("link", { name: "Web Studio", exact: true })
    .first()
    .click();
  await page.waitForURL((url) => url.pathname === "/web-studio/organization");
  await expect(
    page.getByRole("heading", { name: "Choose an organization" }),
  ).toBeVisible();
  await expect.poll(() => sameDocument(page)).toBe(false);
  await expect(page.locator("[data-web-studio-scope]")).toHaveCount(0);
});

// Council on the joined release, JC2: Payload's server functions are server
// actions posted to the page's own address; they used to run in whatever
// organization the cookie selected, so a page opened for one organization,
// after another tab switched, listed the other's documents in its own.
test("@cms a server function from a page opened for one organization, after another tab switched to the other, is refused and asks the person to reload", async ({
  page,
}) => {
  await signIn(page);
  await enter(page, DEMO);
  const stamp = `wsfn-${Date.now()}`;
  const created: [string, string][] = [];
  const title = page.getByRole("textbox", { name: /^Title/ }).first();

  try {
    // Fill the first page of recents so the next page makes a fresh read.
    for (let index = 1; index <= 5; index++) {
      const recentTitle = `Recent ${index} ${stamp}`;
      const id = await createDraftPage(page, base, recentTitle);
      created.push([DEMO, id]);
      await page.goto(`${base}/web-studio/collections/pages/${id}`);
      await expect(title).toHaveValue(recentTitle);
    }

    const alpha = await createDraftPage(page, base, `Alpha ${stamp}`);
    created.push([DEMO, alpha]);
    await page.goto(`${base}/web-studio/collections/pages/${alpha}`);
    await expect(title).toHaveValue(`Alpha ${stamp}`);
    await switchOrganization(page, base, SECOND);
    const bravo = await createDraftPage(page, base, `Bravo ${stamp}`);
    created.push([SECOND, bravo]);
    await page.goto(`${base}/web-studio/collections/pages/${bravo}`);
    await expect(title).toHaveValue(`Bravo ${stamp}`);

    // Tab one: the overview, opened for the demo organization.
    await switchOrganization(page, base, DEMO);
    const card = page.getByRole("region", { name: "Your documents" });
    await expect(card.getByRole("tabpanel")).toBeVisible();
    await expect(
      card
        .getByRole("list", { name: "Pinned documents" })
        .or(card.getByText("No pinned documents")),
    ).toBeVisible();
    await expect(recentLink(page, `Alpha ${stamp}`)).toBeVisible();
    await card.getByRole("tab", { name: "Recently viewed" }).click();

    const nextPageButton = card.getByRole("button", {
      name: "Next page",
      exact: true,
    });

    await expect(nextPageButton).toBeEnabled();
    // Tab two switches Web Studio to the second organization.
    const other = await page.context().newPage();
    await switchOrganization(other, base, SECOND);

    const call = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === "/web-studio" &&
        Boolean(response.request().headers()["next-action"]),
    );

    await nextPageButton.click();
    const response = await call;

    await expect(staleNotice(page)).toBeVisible();
    await expect(staleNotice(page)).toContainText(STALE_MESSAGE);
    expect(response.request().headers()["x-asym-web-studio-tenant"]).toBe(DEMO);
    expect(response.status()).toBe(500);
    await expect(
      card.getByRole("link", { name: new RegExp(`^Bravo ${stamp}`) }),
    ).toHaveCount(0);
    await closeLoaded(other, "other");
  } finally {
    await cleanUpCreatedPagesByTenant(page, created);
  }
});

// Council on the joined release, JC3: Web Studio's cookie lasts thirty days,
// so a link from one organization's Mission Control used to open Web Studio
// in whichever organization the person last chose there.
test("@cms a link from Mission Control into Web Studio asks before working in another organization, never switches by itself, and leads back to that organization", async ({
  page,
}) => {
  await signIn(page);
  await enter(page, SECOND);

  // Mission Control, in the demo organization, at its own address.
  await openMissionControl(page, DEMO);
  const link = page.locator('a[href^="/web-studio"]').first();
  await expect(link).toHaveAttribute(
    "href",
    new RegExp(`[?&]organization=${DEMO}&assignment=${rowIn(DEMO)}(&|#|$)`),
  );
  await link.click();
  await page.waitForURL((url) => url.pathname === "/web-studio/organization");
  // The chooser's own notice; Next's route announcer is an alert too.
  await expect(
    page.getByRole("alert").filter({ hasText: "You came from" }),
  ).toHaveText(
    `You came from ${organizationLabel(DEMO)} in Mission Control. Web Studio asks before it changes the organization or the role it works in.`,
  );
  await expect(page.getByRole("heading", { level: 2 }).first()).toHaveText(
    organizationLabel(DEMO),
  );

  // The link switched nothing: Web Studio still works in the second.
  const check = await page.context().newPage();
  await check.goto(`${base}/web-studio`);
  await expect
    .poll(async () => (await webStudioScope(check)).tenant)
    .toBe(SECOND);
  await closeLoaded(check, "check");

  // The person chooses the demo organization; its name shows in the bar,
  // and the way back is that organization's Mission Control.
  await chooseOrganization(page, DEMO);
  // A Web Studio page, which the chooser's own address is not (JR13).
  await page.waitForURL(
    (url) =>
      url.pathname.startsWith("/web-studio") &&
      !url.pathname.startsWith("/web-studio/organization"),
  );
  await expect.poll(async () => (await webStudioScope(page)).tenant).toBe(DEMO);
  const bar = page.getByRole("banner");
  await expect(bar.getByText(organizationLabel(DEMO))).toBeVisible();
  await bar.getByRole("link", { name: "Mission Control" }).click();
  await page.waitForURL((url) => url.pathname.startsWith(`/${DEMO}`));
});

// Council on the joined release, JC6: "Inside Web Studio a person in two
// organizations sees only the selected organization's missionaries and funds
// in pickers and labels." The pickers read Mission Control's own API through
// slice B's wrapper, which names the document's organization. CI's Supabase
// is a placeholder, so this case answers that API itself, by the organization
// each request names; the server's own filter is slice B's, proven by its
// request-scope specs.
test("@cms Web Studio's missionary and fund pickers, and a saved document's missionary label, name only the selected organization's (D-18: WP6 part 2b offers both pickers in New page, by starter; JC6)", async ({
  page,
}) => {
  const seen: [string, string | undefined, string | undefined][] = [];

  await page.route(
    "**/api/admin/missionaries?**",
    createPickerRouteHandler(seen, "missionaries"),
  );
  await page.route(
    "**/api/admin/funds?**",
    createPickerRouteHandler(seen, "funds"),
  );
  await signIn(page);

  for (const [tenant, other] of [
    [DEMO, SECOND],
    [SECOND, DEMO],
  ] as const) {
    seen.length = 0;
    await enterOrSwitchTenant(page, tenant);

    await page.goto(
      `${base}/web-studio/pages/new-from-template?template=missionary-giving`,
    );
    const missionary = page.getByRole("combobox", { name: /^Missionary/ });
    await expect(missionary).toBeEnabled();
    await missionary.click();
    await expect(
      page.getByRole("option", { name: pickerRows(tenant).missionary }),
    ).toBeVisible();
    await expect(
      page.getByRole("option", { name: pickerRows(other).missionary }),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");

    await page.goto(
      `${base}/web-studio/pages/new-from-template?template=project`,
    );
    const fund = page.getByRole("combobox", { name: /^Fund/ });
    await expect(fund).toBeEnabled();
    await fund.click();
    await expect(
      page.getByRole("option", { name: pickerRows(tenant).fund }),
    ).toBeVisible();
    await expect(
      page.getByRole("option", { name: pickerRows(other).fund }),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");

    expect(seen.length).toBeGreaterThan(0);
    expect(
      seen.every(([, named, row]) => named === tenant && row === rowIn(tenant)),
    ).toBe(true);
  }

  const planted: [string, string][] = [];

  try {
    for (const [tenant, other] of [
      [DEMO, SECOND],
      [SECOND, DEMO],
    ] as const) {
      await switchOrganization(page, base, tenant);

      const id = await createDraftPage(
        page,
        base,
        `Saved for ${tenant.slice(0, 8)} ${Date.now()}`,
      );

      planted.push([tenant, id]);
      await plantMissionary(id, pickerMissionaryId(tenant));
      seen.length = 0;
      await page.goto(`${base}/web-studio/collections/pages/${id}`);
      await expect(
        page.getByText(pickerRows(tenant).missionary).first(),
      ).toBeVisible();
      await expect(page.getByText(pickerRows(other).missionary)).toHaveCount(0);
      expect(seen.length).toBeGreaterThan(0);
      expect(
        seen.every(
          ([, named, row]) => named === tenant && row === rowIn(tenant),
        ),
      ).toBe(true);
    }
  } finally {
    await cleanUpPlantedPages(page, planted);
  }
});

// Coordinator's ruling on the joined release: Payload's own logout, with
// its local strategy off, only runs the collection's afterLogout hook and
// leaves the Supabase session signed in, which a shared computer keeps.
// Web Studio's "Log out" is Mission Control's own sign-out.
test("@cms Log out in Web Studio ends the session as Mission Control's sign-out does, lands on the login page, and a Web Studio page then asks to sign in", async ({
  page,
}) => {
  await signIn(page);
  await enter(page, DEMO);
  await openStarted(page, `${base}/web-studio/collections/pages`);

  const signOut = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/auth/signout" &&
      response.request().method() === "POST",
  );

  await page.getByRole("button", { name: /account menu/ }).click();
  await page.getByRole("menuitem", { name: "Log out" }).click();
  expect((await signOut).status()).toBe(200);

  // The login page, as a new document, and it stays there: a signed-in
  // person who opens /login is sent on.
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/login(?:\?|$)/, {
    timeout: 60_000,
  });
  await page.waitForLoadState("load");
  expect(new URL(page.url()).pathname).toBe("/login");

  // Nothing signs this browser in to the admin app any more: no Supabase
  // session cookie, no bypass cookie, and no Web Studio organization.
  const left = (await page.context().cookies(base))
    .filter((cookie) => cookie.value !== "")
    .map((cookie) => cookie.name);

  expect(
    left.filter((name) => /^sb-.+-auth-token(\.\d+)?$/.test(name)),
  ).toEqual([]);
  expect(left).not.toContain(E2E_AUTH_COOKIE_NAMES.admin);
  expect(left).not.toContain(WEB_STUDIO_COOKIE);

  const target = "/web-studio/collections/pages";
  await page.goto(`${base}${target}`);
  await page.waitForURL((url) => url.pathname === "/login");
  expect(new URL(page.url()).searchParams.get("next")).toBe(target);
});

// Check of the fix lists, JR5: an address under the chooser passed the gate
// as a Web Studio page, and its document, outside its own segment, reloaded
// without end. The proxy now sends it to the chooser before the gate.
test("@cms an address under the chooser lands on the chooser in one document load, and stays there", async ({
  page,
}) => {
  await signIn(page);
  await enter(page, DEMO);

  const loads: string[] = [];
  page.on("response", (response) => {
    const request = response.request();

    if (
      request.resourceType() === "document" &&
      request.frame() === page.mainFrame() &&
      response.status() < 300
    ) {
      loads.push(new URL(response.url()).pathname);
    }
  });
  await page.goto(`${base}/web-studio/organization/anything`);
  await page.waitForURL((url) => url.pathname === "/web-studio/organization");
  await expect(
    page.getByRole("button", { name: /^Open / }).first(),
  ).toBeVisible();

  // The same document after one of its own round trips: no reload began.
  await markDocument(page);
  await page.evaluate(() => fetch("/api/health").then((r) => r.status));
  expect(await sameDocument(page)).toBe(true);
  expect(loads).toEqual(["/web-studio/organization"]);
});

async function draftPreviewPage(page: Page) {
  const listed = docsWithIdSchema.parse(
    await (
      await page.request.get(
        `${base}/web-studio/api/pages?draft=true&depth=0&limit=1&where[slug][equals]=local-cms-draft-preview`,
        { headers: NO_IDLE_CONNECTION },
      )
    ).json(),
  );

  const id = listed.docs[0]?.id;

  if (id === undefined || id === "") {
    throw new Error("The organization has no draft preview page.");
  }

  return String(id);
}

async function restoreFrom(page: Page, version: string) {
  return await page.evaluate(async (versionId) => {
    const response = await fetch(
      `/web-studio/api/pages/versions/${versionId}?draft=true`,
      { method: "POST", headers: { "content-type": "application/json" } },
    );

    return response.status;
  }, version);
}

test("@cms publishing capability and Core session gate who is offered publishing: Payload draft save works, Payload _status publish and bulk publish stay refused, and non-publishers are refused while publishers need a Core session (WP7 pull request 3)", async ({
  page,
  browser,
}) => {
  await signIn(page);
  await enter(page, DEMO);
  const stamp = `publishgate-${Date.now()}`;
  const id = await createDraftPage(page, base, `Publish gate ${stamp}`);
  const siteId = await siteOf(page, base);
  const nonPublisherContext = await browser.newContext();

  try {
    await page.goto(`${base}/web-studio/collections/pages/${id}`);
    const title = page.getByRole("textbox", { name: /^Title/ }).first();
    await expect(title).toHaveValue(`Publish gate ${stamp}`);
    await expect(page.getByRole("button", { name: /schedule/i })).toHaveCount(
      0,
    );

    const publisherMe = await page.request.get(
      `${base}/web-studio/api/principal-links/me`,
      { headers: NO_IDLE_CONNECTION },
    );

    expect(publisherMe.status()).toBe(200);
    expect(
      meResponseSchema.parse(await publisherMe.json()).user?.canPublish,
    ).toBe(true);

    await verifyPublishGateByMode(page, siteId, id);

    await title.fill(`Saved draft ${stamp}`);

    const saved = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/web-studio/api/pages/${id}` &&
        response.request().method() === "PATCH" &&
        !response.url().includes("autosave=true"),
    );

    await page.getByRole("button", { name: /^Save Draft$/i }).click();
    expect((await saved).status()).toBe(200);

    const publish = await page.request.patch(
      `${base}/web-studio/api/pages/${id}`,
      {
        headers: { ...(await writeHeaders(page, base)), ...NO_IDLE_CONNECTION },
        data: { _status: "published" },
      },
    );

    expect(publish.status()).toBe(400);
    expect(await publish.json()).toMatchObject({
      errors: [
        {
          name: "ValidationError",
          data: {
            errors: [
              {
                path: "_status",
                message:
                  "Web Studio saves changes to a page as a draft. Use Publish to make them public.",
              },
            ],
          },
        },
      ],
    });

    await page.goto(`${base}/web-studio/collections/pages`);
    await page
      .getByRole("checkbox", { name: `Select Saved draft ${stamp}` })
      .first()
      .check();
    const bar = page.getByRole("group", { name: /selected/ });
    await expect(bar.getByRole("button", { name: /^Delete/ })).toBeVisible();
    await expect(bar.getByRole("button", { name: /^Edit/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /publish/i })).toHaveCount(0);

    const nonPublisher = await nonPublisherContext.newPage();
    await signInAs(nonPublisher, "admin", "twoTenantsCare", base);
    await enter(nonPublisher, DEMO);

    const nonPublisherMe = await nonPublisher.request.get(
      `${base}/web-studio/api/principal-links/me`,
      { headers: NO_IDLE_CONNECTION },
    );

    expect(nonPublisherMe.status()).toBe(200);
    const actor = meResponseSchema.parse(await nonPublisherMe.json()).user;
    expect(actor?.canPublish).toBe(false);

    await nonPublisher.addLocatorHandler(
      nonPublisher.getByRole("button", { name: "Take over editing" }),
      async (button) => {
        const transferred = editingAnswer(nonPublisher, "POST");
        await button.click();
        const response = await transferred;
        expect(response.status()).toBe(200);
        expect(await response.json()).toMatchObject({
          state: "mine",
          holder: actor?.id,
        });
      },
      { times: 1 },
    );
    await nonPublisher.goto(`${base}/web-studio/collections/pages/${id}`);

    const savedTitle = nonPublisher
      .getByRole("textbox", { name: /^Title/ })
      .first();

    await expect(savedTitle).toHaveValue(`Saved draft ${stamp}`);
    await expect(savedTitle).toBeEditable();
    await savedTitle.click();
    await expect(savedTitle).toBeFocused();
    await expect(
      nonPublisher.getByRole("button", { name: /publish/i }),
    ).toHaveCount(0);

    const nonPublisherAttempt = await nonPublisher.request.post(
      `${base}/web-studio/api/web-studio/publish`,
      {
        headers: {
          ...(await writeHeaders(nonPublisher, base)),
          ...NO_IDLE_CONNECTION,
        },
        data: {
          siteId,
          page: { docId: id, versionId: id },
          reach: "listed",
        },
      },
    );

    expect(nonPublisherAttempt.status()).toBe(403);
  } finally {
    await closeLoaded(nonPublisherContext, "nonPublisherContext");
    await cleanUp(page, "pages", id);
  }
});

test("@cms an editor's own lock never says another editor is active; a restore over another person's lock is refused and the holder's restore passes (WP6 rest, pull request 2; #2809 F4)", async ({
  page,
  browser,
}) => {
  await signIn(page);
  await enter(page, DEMO);
  const stamp = `wsrestore-${Date.now()}`;
  const id = await createDraftPage(page, base, `Restore ${stamp}`);
  const second = await browser.newContext();

  try {
    for (const title of [`Second ${stamp}`, `Third ${stamp}`]) {
      const patched = await page.request.patch(
        `${base}/web-studio/api/pages/${id}?draft=true`,
        {
          headers: {
            ...(await writeHeaders(page, base)),
            ...NO_IDLE_CONNECTION,
          },
          data: { title },
        },
      );

      expect(patched.status()).toBe(200);
    }

    const version = await firstPageVersion(id);

    const autosave = autosaveOf("pages", id);
    await page.route(autosave, (route) => route.abort());
    await page.goto(`${base}/web-studio/collections/pages/${id}`);
    const title = page.getByRole("textbox", { name: /^Title/ }).first();
    await expect(title).toHaveValue(`Third ${stamp}`);

    await title.fill(`Holder ${stamp}`);
    await expect.poll(() => documentLocks("pages", id)).toBe(1);
    await expect(page.getByText("Locked", { exact: true })).toHaveCount(0);

    const sameTab = await page.context().newPage();
    await sameTab.goto(`${base}/web-studio/collections/pages/${id}`);
    await expect(
      sameTab.getByRole("textbox", { name: /^Title/ }).first(),
    ).toBeVisible();
    await expect(sameTab.getByText("Locked", { exact: true })).toHaveCount(0);
    await expect(editingNotice(sameTab, "page")).toContainText(
      "You’re editing this page in another tab.",
    );
    await closeLoaded(sameTab, "sameTab");
    await expect.poll(() => documentLocks("pages", id)).toBe(1);

    const other = await second.newPage();
    await signInAs(other, "admin", "demoAdmin", base);
    await other.goto(`${base}/web-studio/collections/pages/${id}`);
    await expect(editingNotice(other, "page")).toBeVisible();

    const refused = await other.request.post(
      `${base}/web-studio/api/pages/versions/${version}?draft=true`,
      {
        headers: {
          ...(await writeHeaders(other, base)),
          ...NO_IDLE_CONNECTION,
        },
      },
    );

    expect(refused.status()).toBe(423);

    const stored = titleDocSchema.parse(
      await (
        await page.request.get(
          `${base}/web-studio/api/pages/${id}?draft=true`,
          {
            headers: NO_IDLE_CONNECTION,
          },
        )
      ).json(),
    );

    expect(stored.title).toBe(`Third ${stamp}`);

    await page.unroute(autosave);
    expect(await restoreFrom(page, version)).toBe(200);
  } finally {
    await closeLoaded(second, "second");
    await cleanUp(page, "pages", id);
  }
});

test("@cms a second person reads the page somebody is editing and takes over, and the first person keeps their own words (FR-183)", async ({
  page,
  browser,
}) => {
  await signIn(page);
  await enter(page, DEMO);
  const stamp = `wstake-${Date.now()}`;
  const id = await createDraftPage(page, base, `Shared ${stamp}`);
  const address = `${base}/web-studio/collections/pages/${id}`;
  const second = await browser.newContext();

  const titleIn = (tab: Page) =>
    tab.getByRole("textbox", { name: /^Title/ }).first();

  const writes = async (tab: Page, title: string) => {
    await titleIn(tab).fill(title);
    await expect.poll(() => newestPageTitle(id)).toBe(title);
  };

  try {
    await page.goto(address);
    await writes(page, `First person ${stamp}`);

    const other = await second.newPage();
    await signInAs(other, "admin", "demoAdmin", base);
    await other.route(isAboutEditing, (route) => route.abort());
    await other.goto(address);
    await expect(editingNotice(other, "page")).toContainText(
      /@\S+ is editing this page\. Last activity: .+\. You can read it here\. If you take over, they can no longer save\./,
    );
    await expect(other.getByRole("dialog")).toHaveCount(0);
    await expect(titleIn(other)).toHaveValue(`First person ${stamp}`);
    await expect(titleIn(other)).toHaveJSProperty("readOnly", true);
    await other.unroute(isAboutEditing);
    await takeOverEditing(other, "page");
    await expect(titleIn(other)).toBeFocused();
    await writes(other, `Second person ${stamp}`);

    await titleIn(page).fill(`My own words ${stamp}`);
    await expect(editingNotice(page, "page")).toContainText(
      "A newer version was saved. Compare or copy your changes, then reload.",
    );
    await expect(titleIn(page)).toHaveJSProperty("readOnly", true);
    await expect(titleIn(page)).toHaveValue(`My own words ${stamp}`);
    await expect(
      page.getByRole("button", { name: "Compare changes" }),
    ).toBeVisible();
    expect(await newestPageTitle(id)).toBe(`Second person ${stamp}`);

    await reloadWithoutMyWords(page);
    await expect(titleIn(page)).toHaveValue(`Second person ${stamp}`);
    await takeOverEditing(page, "page");
    await writes(page, `First person again ${stamp}`);
  } finally {
    await closeLoaded(second, "second");
    await cleanUp(page, "pages", id);
  }
});

test("@cms Switch website clears a copied block, selection and open confirmation even when a save reply arrives late", async ({
  page,
}) => {
  await signIn(page);
  await enter(page, SECOND);
  const first = await webStudioScope(page);
  const title = `Same name ${Date.now()}`;
  const privateText = `First website only ${title}`;
  const list = `${base}/web-studio/collections/pages?search=${encodeURIComponent(title)}`;

  const source = await createDraftPage(page, base, title, {
    layout: [
      { blockType: "cards", items: [{ title: "News", text: privateText }] },
    ],
  });

  const editor = await page.context().newPage();
  const releaseReply = Promise.withResolvers<undefined>();
  let target: string | undefined;

  try {
    await chooseSecondWebsite(page, base);
    target = await createDraftPage(page, base, title);
    await chooseWebsite(page, base, /Site 1|harbor-light-mission\.localhost/);
    await openStarted(page, list);
    expect(await webStudioScope(page)).toEqual(first);
    await openStarted(editor, `${base}/web-studio/collections/pages/${source}`);
    await openLayoutClipboard(editor);
    await editor.getByRole("menuitem", { name: "Copy Field" }).click();
    await expect.poll(() => clipboardOf(page)).toContain(privateText);

    const row = page.getByRole("checkbox", { name: `Select ${title}` });
    const confirm = page.getByRole("button", { name: "Confirm", exact: true });

    const bulk = page
      .locator("[data-web-studio-bulk-delete]")
      .getByRole("button", { name: "Delete" });

    await row.check();
    await expect(row).toBeChecked();
    await bulk.click();
    await expect(confirm).toBeVisible();

    const isSave = autosaveOf("pages", source);
    let savedStatus: number | undefined;

    await editor.route(
      (url) => url.pathname.startsWith("/web-studio/api/"),
      async (route) => {
        const request = route.request();

        if (
          request.method() === "GET" ||
          !isSave(new URL(request.url())) ||
          !request.postData()?.includes(privateText)
        ) {
          await route.continue();

          return;
        }

        const response = await route.fetch({ maxRedirects: 0 });

        try {
          savedStatus = response.status();
          await releaseReply.promise;
          await route.fulfill({ response });
        } finally {
          await response.dispose();
        }
      },
    );

    await editor
      .getByRole("textbox", { name: /^Summary/ })
      .first()
      .fill(privateText);
    await expect.poll(() => savedStatus).toBe(200);
    await expect(confirm).toBeVisible();
    await expect.poll(() => clipboardOf(page)).toContain(privateText);
    await chooseSecondWebsite(page, base);
    await openStarted(page, list);
    const second = await webStudioScope(page);
    expect(second.tenant).toBe(first.tenant);
    expect(second.assignment).toBe(first.assignment);
    expect(z.guid().parse(second.website)).not.toBe(
      z.guid().parse(first.website),
    );

    const expectCleanList = async () => {
      await expect(
        page.getByRole("link", { name: title, exact: true }).first(),
      ).toHaveAttribute("href", new RegExp(`/pages/${target}$`));
      await expect(row).not.toBeChecked();
      await expect(confirm).toHaveCount(0);
      await expect(bulk).toBeHidden();
      await expect.poll(() => clipboardOf(page)).toBeNull();
      await expect(page.getByText(privateText, { exact: true })).toHaveCount(0);
    };

    await expectCleanList();

    const reply = editor.waitForResponse(
      (response) =>
        isSave(new URL(response.url())) &&
        response.request().postData()?.includes(privateText) === true,
    );

    releaseReply.resolve(undefined);
    const late = await reply;
    expect(late.status()).toBe(200);
    expect(late.request().headers()["x-asym-web-studio-site"]).toBe(
      first.website,
    );
    await expectCleanList();
    await openStarted(page, `${base}/web-studio/collections/pages/${target}`);
    await expect(
      page.getByRole("textbox", { name: /^Title/ }).first(),
    ).toHaveValue(title);
    await expect(
      page.getByRole("textbox", { name: /^Summary/ }).first(),
    ).not.toHaveValue(privateText);
    await openLayoutClipboard(page);
    await expect(
      page.getByRole("menuitem", { name: "Paste Field" }),
    ).toBeDisabled();
  } finally {
    releaseReply.resolve(undefined);
    await editor.unrouteAll({ behavior: "ignoreErrors" });
    await closeLoaded(editor, "first website");
    await cleanWebsiteDocument(page, "pages", source);
    await cleanWebsiteDocument(page, "pages", target, true);
  }
});

test("@cms Payload's copy-and-paste store is empty after a change of organization, after sign-out from Web Studio and from Mission Control, and on the sign-in page; inside one organization it still pastes (WP6 rest, pull request 2; #2817)", async ({
  page,
}) => {
  await signIn(page);
  await enter(page, SECOND);

  const pasteTarget = await createDraftPage(
    page,
    base,
    `Paste target ${Date.now()}`,
  );

  try {
    await page.goto(
      `${base}/web-studio/collections/pages/${await draftPreviewPage(page)}`,
    );
    await openLayoutClipboard(page);
    await page.getByRole("menuitem", { name: "Copy Field" }).click();
    await expect.poll(() => clipboardOf(page)).toEqual(expect.any(String));

    await page.goto(`${base}/web-studio/collections/pages/${pasteTarget}`);
    await openLayoutClipboard(page);
    await expect(
      page.getByRole("menuitem", { name: "Paste Field" }),
    ).toBeEnabled();
    await page.keyboard.press("Escape");

    await switchOrganization(page, base, DEMO);
    await expect
      .poll(async () => (await webStudioScope(page)).tenant)
      .toBe(DEMO);
    await expect.poll(() => clipboardOf(page)).toBeNull();
    await page.goto(
      `${base}/web-studio/collections/pages/${await draftPreviewPage(page)}`,
    );
    await openLayoutClipboard(page);
    await expect(
      page.getByRole("menuitem", { name: "Paste Field" }),
    ).toBeDisabled();
    await page.getByRole("menuitem", { name: "Copy Field" }).click();
    await expect.poll(() => clipboardOf(page)).toEqual(expect.any(String));

    await page.getByRole("button", { name: /account menu/ }).click();
    await page.getByRole("menuitem", { name: "Log out" }).click();
    await expect(page).toHaveURL(/^https?:\/\/[^/]+\/login(?:\?|$)/, {
      timeout: 60_000,
    });
    await expect.poll(() => clipboardOf(page)).toBeNull();

    await page.evaluate((key) => localStorage.setItem(key, "{}"), CLIPBOARD);
    await page.goto(`${base}/login`);
    await page.waitForLoadState("load");
    await expect.poll(() => clipboardOf(page)).toBeNull();

    await signIn(page);
    await openMissionControl(page, DEMO);
    await page.evaluate((key) => localStorage.setItem(key, "{}"), CLIPBOARD);
    await page.getByRole("button", { name: "Open profile menu" }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/^https?:\/\/[^/]+\/login(?:\?|$)/, {
      timeout: 60_000,
    });
    await expect.poll(() => clipboardOf(page)).toBeNull();
  } finally {
    await signIn(page);
    await switchOrganization(page, base, SECOND);
    await verifyAndCleanPasteTarget(page, pasteTarget);
  }

  expect(
    (
      await page.request.get(
        `${base}/web-studio/api/pages/${pasteTarget}?draft=true`,
        { headers: NO_IDLE_CONNECTION },
      )
    ).status(),
  ).toBe(404);
});

async function storedIn(tab: Page) {
  return await tab.evaluate((key) => localStorage.getItem(key), CLIPBOARD);
}

const signInPage = (url: URL) => url.pathname === "/login";
const browserErrorDocument = /^chrome-error:\/\//;

async function holdPageLoads(page: Page, matches: (url: URL) => boolean) {
  const { promise: released, resolve: release }: PromiseWithResolvers<void> =
    Promise.withResolvers();

  await page.route(matches, async (route) => {
    if (route.request().isNavigationRequest()) {
      await released;
    }

    await route.fallback();
  });

  return release;
}

test("@cms what one person copied is gone at a sign-out in Mission Control that never reaches the sign-in page, and when the next person arrives through the sign-in callback or the reset path and opens a page (WP6 rest, pull request 2, fix round F1)", async ({
  page,
}) => {
  const copyInDemo = async () => {
    await signIn(page);
    await enter(page, DEMO);
    await page.goto(
      `${base}/web-studio/collections/pages/${await draftPreviewPage(page)}`,
    );
    await openLayoutClipboard(page);
    await page.getByRole("menuitem", { name: "Copy Field" }).click();
    await expect.poll(() => clipboardOf(page)).toEqual(expect.any(String));
  };

  await copyInDemo();
  const watcher = await page.context().newPage();
  let stoppedSignInPageLoads = 0;
  let releaseSignInPageLoad: () => void = () => undefined;

  try {
    await watcher.goto(`${base}/icon.svg`);
    expect(await storedIn(watcher)).not.toBeNull();
    await openMissionControl(page, DEMO);
    await page.route(signInPage, (route) => {
      if (route.request().isNavigationRequest()) {
        stoppedSignInPageLoads += 1;
      }

      return route.abort();
    });
    releaseSignInPageLoad = await holdPageLoads(page, signInPage);
    await page.getByRole("button", { name: "Open profile menu" }).click();
    const signingOut = page.getByRole("menuitem", { name: "Sign out" }).click();
    await expect.poll(() => storedIn(watcher)).toBeNull();
    releaseSignInPageLoad();
    await expect.poll(() => page.url()).toMatch(browserErrorDocument);
    await signingOut;
  } finally {
    await page.unroute(signInPage);
    releaseSignInPageLoad();
    await closeLoaded(watcher, "watcher");
  }

  expect(stoppedSignInPageLoads).toBe(1);

  for (const arrival of ["/auth/callback", "/forgot-password/callback"]) {
    await copyInDemo();
    await page.context().clearCookies();

    const answer = await page.request.get(
      `${base}${arrival}?code=e2e-not-a-code`,
      { maxRedirects: 0, headers: NO_IDLE_CONNECTION },
    );

    expect(answer.status()).toBe(307);
    const leftByArrival = await page.context().cookies(base);
    await signInAs(page, "admin", "demoAdmin", base);
    await page.context().addCookies(leftByArrival);
    await page.goto(`${base}/web-studio/collections/pages`);
    await page.goto(
      `${base}/web-studio/collections/pages/${await draftPreviewPage(page)}`,
    );
    await openLayoutClipboard(page);
    await expect(
      page.getByRole("menuitem", { name: "Paste Field" }),
    ).toBeDisabled();
    expect(await clipboardOf(page)).toBeNull();
    await page.keyboard.press("Escape");
  }
});

const isAuthService = (url: URL) => url.pathname.startsWith("/auth/v1/");
const isDataService = (url: URL) => url.pathname.startsWith("/rest/v1/");
const isAdminServer = (url: URL) => url.origin === new URL(base).origin;

async function copyLayoutIn(tab: Page) {
  await tab.goto(
    `${base}/web-studio/collections/pages/${await draftPreviewPage(tab)}`,
  );
  await openLayoutClipboard(tab);
  await tab.getByRole("menuitem", { name: "Copy Field" }).click();
  await expect.poll(() => storedIn(tab)).not.toBeNull();
}

test("@cms what was copied after the sign-in page opened is gone once the next person signs in there with a password, and that person has nothing to paste (WP6 rest, pull request 2, round 2, G1)", async ({
  page,
}) => {
  const watcher = await page.context().newPage();
  await watcher.goto(`${base}/icon.svg`);
  await page.goto(`${base}/login`);
  await expect.poll(() => clipboardOf(page)).toBeNull();

  await signInAs(page, "admin", "twoTenants", base);
  const stale = await page.context().newPage();
  await enter(stale, SECOND);
  await copyLayoutIn(stale);
  await expect.poll(() => storedIn(watcher)).not.toBeNull();
  await closeLoaded(stale, "stale");

  const next = fixturePerson("demoAdmin");
  let stoppedAppPageLoads = 0;
  let releaseAppPageLoad: () => void = () => undefined;

  try {
    await page.route(isAuthService, (route) => route.abort());
    await page.route(isDataService, (route) => route.abort());
    await page.route(isAdminServer, (route) => {
      if (route.request().isNavigationRequest()) {
        stoppedAppPageLoads += 1;
      }

      return route.request().method() === "POST" &&
        new URL(route.request().url()).pathname.endsWith("/api/auth/sign-in")
        ? route.fulfill({ json: { ok: true } })
        : route.abort();
    });
    releaseAppPageLoad = await holdPageLoads(page, isAdminServer);
    await page.getByLabel("Email").fill(`${next.userId}@example.test`);
    await page.getByLabel("Password", { exact: true }).fill("e2e-password");
    const signingIn = page.getByRole("button", { name: "Sign in" }).click();
    await expect.poll(() => storedIn(watcher)).toBeNull();
    releaseAppPageLoad();
    await expect.poll(() => page.url()).toMatch(browserErrorDocument);
    await signingIn;
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    releaseAppPageLoad();
    await closeLoaded(watcher, "watcher");
  }

  expect(stoppedAppPageLoads).toBe(1);

  await signInAs(page, "admin", "demoAdmin", base);
  await page.goto(
    `${base}/web-studio/collections/pages/${await draftPreviewPage(page)}`,
  );
  await openLayoutClipboard(page);
  await expect(
    page.getByRole("menuitem", { name: "Paste Field" }),
  ).toBeDisabled();
});

test("@cms what was copied after the organization chooser opened is gone once an organization is chosen there (WP6 rest, pull request 2, round 2, G1)", async ({
  page,
}) => {
  await signIn(page);
  await enter(page, DEMO);
  await page.goto(
    `${base}/web-studio/organization?next=${encodeURIComponent("/web-studio")}`,
  );
  await expect.poll(() => clipboardOf(page)).toBeNull();

  const stale = await page.context().newPage();
  await copyLayoutIn(stale);
  await expect.poll(() => clipboardOf(page)).toEqual(expect.any(String));
  await closeLoaded(stale, "stale");

  await chooseOrganization(page, SECOND);
  await page.waitForURL((url) => url.pathname === "/web-studio");
  await expect
    .poll(async () => (await webStudioScope(page)).tenant)
    .toBe(SECOND);
  await expect.poll(() => clipboardOf(page)).toBeNull();
  await page.goto(
    `${base}/web-studio/collections/pages/${await draftPreviewPage(page)}`,
  );
  await openLayoutClipboard(page);
  await expect(
    page.getByRole("menuitem", { name: "Paste Field" }),
  ).toBeDisabled();
});

test("@cms the upload dialog fits a short viewport and 200% zoom: each field and button is reached inside it, none cut off (WP6 rest, pull request 2, round 2, G4)", async ({
  page,
}) => {
  await signIn(page);
  await enter(page, DEMO);
  await page.goto(`${base}/web-studio/collections/media`);
  await page.getByRole("button", { name: "Upload image" }).click();
  const dialog = page.getByRole("dialog", { name: "Upload image" });
  await expect(dialog).toBeVisible();

  for (const size of [
    { width: 1280, height: 360 },
    { width: 640, height: 360 },
  ]) {
    await page.setViewportSize(size);

    for (const control of [
      dialog.getByLabel("Image file"),
      dialog.getByLabel("Alt text"),
      dialog.getByLabel("Credit"),
      dialog.getByLabel("Folder"),
      dialog.getByRole("button", { name: "Cancel" }),
      dialog.getByRole("button", { name: "Upload", exact: true }),
    ]) {
      await expect(async () => {
        await control.evaluate((element) =>
          element.scrollIntoView({ block: "center" }),
        );
        await expect(control).toBeInViewport({ ratio: 1, timeout: 1000 });
      }).toPass({ timeout: 30_000 });
    }
  }
});

test("@cms what was copied in another tab while the organization choice was on its way is gone once the choice completes (WP7 item zero, #2839)", async ({
  page,
}) => {
  await signIn(page);
  await enter(page, DEMO);
  const stale = await page.context().newPage();
  await stale.goto(
    `${base}/web-studio/collections/pages/${await draftPreviewPage(stale)}`,
  );
  await openLayoutClipboard(stale);
  await page.goto(
    `${base}/web-studio/organization?next=${encodeURIComponent("/web-studio")}`,
  );

  const { promise: held, resolve: release }: PromiseWithResolvers<void> =
    Promise.withResolvers();

  const { promise: choicePosted, resolve: posted }: PromiseWithResolvers<void> =
    Promise.withResolvers();

  await page.route(
    (url) => url.pathname === "/web-studio/organization",
    async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();

        return;
      }

      posted();
      await held;
      await route.continue();
    },
  );

  try {
    await chooseOrganization(page, SECOND, {
      whileChoosing: async () => {
        await choicePosted;
        await stale.getByRole("menuitem", { name: "Copy Field" }).click();
        await expect.poll(() => clipboardOf(page)).toEqual(expect.any(String));
        release();
      },
    });
    await page.waitForURL((url) => url.pathname === "/web-studio");
    await expect
      .poll(async () => (await webStudioScope(page)).tenant)
      .toBe(SECOND);
  } finally {
    release();
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await closeLoaded(stale, "stale");
  }

  await expect.poll(() => clipboardOf(page)).toBeNull();
  await page.goto(
    `${base}/web-studio/collections/pages/${await draftPreviewPage(page)}`,
  );
  await openLayoutClipboard(page);
  await expect(
    page.getByRole("menuitem", { name: "Paste Field" }),
  ).toBeDisabled();
});
