import { expect as baseExpect, test } from "@playwright/test";
import type { Page, Request, Response, Route } from "@playwright/test";

import { RECEIVING_NOT_SET_UP } from "../fixtures/receiving-status";
import { emptyCareHistory } from "./helpers/member-care";
import {
  documentScope,
  fixturePerson,
  restoreRevokedMemberships,
  revokeMembership,
  signInAs,
  signsInThroughStub,
  softNavigate,
  TENANTS,
  tenantPath,
  trackDocumentLoads,
} from "./helpers/tenant-address";
import {
  E2E_AUTH_COOKIE_NAMES,
  parseE2EAuthCookieValue,
} from "../../packages/auth/e2e-auth";

/**
 * The tenant and the assignment on every request a Mission Control page makes
 * (plan 5.2; WP2b, AL-2675). Runs in the admin surface project
 * (`-c playwright.admin.config.ts`), as the tenant-address suite does.
 *
 * Member care's API answers at the network boundary as the resolver would for
 * these fixture people: with the rows of the organization and assignment the
 * request's `x-asym-tenant` and `x-asym-assignment` headers name, and with a
 * refusal when they name no assignment of the person's, which is how the
 * resolver treats a person in two organizations, or with two staff rows in
 * one, who names none. A finance assignment holds no `care.access`, so the
 * care API refuses it. A refusal of the tenant or assignment a request named
 * carries the `x-asym-scope-refused` header, as the resolver's own refusal
 * does (council on the joined release, JB1); a refusal of a request that
 * named none, or a 403, does not.
 */
declare global {
  interface Window {
    reportRequestScopeView?: (view: {
      people: boolean;
      notice: boolean;
    }) => void;
  }
}

const { demo: DEMO, second: SECOND } = TENANTS;
const expect = baseExpect.configure({ timeout: 90_000 });

test.beforeEach(() => {
  test.skip(
    test.info().project.name !== "admin-boneyard",
    "Mission Control surface project only",
  );
});

function requireValue<T>(value: T | undefined, label: string): T {
  if (value === undefined) {
    throw new Error(`Expected ${label}.`);
  }

  return value;
}

function baseURL(): string {
  return requireValue(test.info().project.use.baseURL, "project baseURL");
}

function personnel(prefix: string) {
  return Array.from({ length: 3 }, (_, index) => {
    const n = String(index + 1).padStart(2, "0");

    return {
      id: `${prefix.toLowerCase()}-${n}`,
      name: `${prefix} Person ${n}`,
      nameMissing: false,
      location: "Nairobi",
      timezone: "Africa/Nairobi",
      status: "Healthy",
      lastCheckIn: "2026-11-01T10:00:00.000Z",
      initials: `${prefix[0]}${n}`,
      role: "Field worker",
      region: "Africa",
      healthSignals: { emotional: 4, spiritual: 4, physical: 4, financial: 4 },
      careGaps: [],
    };
  });
}

type CareScope = { tenant: string; rows: ReturnType<typeof personnel> | null };

/**
 * Serves member care by the request's scope. `scopes` maps an assignment id
 * to its tenant and its rows (`null`: the assignment may not read care).
 * Returns every request's scope headers, in order; with `hold`, `heldSettled`
 * resolves once the held request's answer has been delivered or has failed
 * because its document is gone.
 */
async function serveScopedMemberCare(
  page: Page,
  scopes: Map<string, CareScope>,
  hold?: { path: RegExp; until: Promise<void> },
) {
  const seen: {
    path: string;
    tenant?: string;
    assignment?: string;
    refused?: boolean;
  }[] & {
    heldSettled?: Promise<"delivered" | "failed">;
  } = [];

  const answer = async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const headers = request.headers();
    const tenant = headers["x-asym-tenant"];
    const assignment = headers["x-asym-assignment"];

    const call: (typeof seen)[number] = {
      path: url.pathname,
      tenant,
      assignment,
    };

    seen.push(call);

    if (hold && hold.path.test(url.pathname)) {
      await hold.until;
    }

    // Read when the request is answered: a row revoked meanwhile is refused.
    const scope = assignment ? scopes.get(assignment) : undefined;

    if (!scope || scope.tenant !== tenant) {
      call.refused = Boolean(tenant || assignment);

      await route.fulfill({
        status: 401,
        json: { error: "Unauthorized" },
        headers: call.refused
          ? { "x-asym-scope-refused": "not_owned_or_inactive" }
          : {},
      });

      return;
    }

    if (!scope.rows) {
      await route.fulfill({ status: 403, json: { error: "Forbidden" } });

      return;
    }

    if (url.pathname.endsWith("/dashboard")) {
      await route.fulfill({
        json: {
          lastContacts: {},
          personnelTotal: scope.rows.length,
          personnel: scope.rows,
          activities: [],
          goals: [],
          requirements: [],
        },
      });

      return;
    }

    const id = url.pathname.split("/").pop();
    const person = scope.rows.find((row) => row.id === id) ?? null;

    await route.fulfill({
      status: person ? 200 : 404,
      json: {
        personnel: person,
        ...emptyCareHistory,
      },
    });
  };

  await page.route("**/api/admin/member-care/**", (route) => {
    const settle = async (): Promise<"delivered" | "failed"> => {
      try {
        await answer(route);

        return "delivered";
      } catch {
        return "failed";
      }
    };

    const handled = settle();

    if (hold && hold.path.test(new URL(route.request().url()).pathname)) {
      seen.heldSettled = handled;
    }

    return handled;
  });

  return seen;
}

function trackAssignmentRequests(page: Page, assignmentId: string) {
  const staleRequests: string[] = [];
  const origin = new URL(baseURL()).origin;

  page.on("request", (request) => {
    const url = new URL(request.url());

    if (
      url.origin === origin &&
      url.pathname.startsWith("/api/") &&
      request.headers()["x-asym-assignment"] === assignmentId
    ) {
      staleRequests.push(url.pathname);
    }
  });

  return staleRequests;
}

function trackAssignmentAnswers(page: Page) {
  const answers: { assignment: string | undefined; status: number }[] = [];

  page.on("response", (response) => {
    if (new URL(response.url()).pathname !== "/api/assignment") {
      return;
    }

    answers.push({
      assignment: response.request().headers()["x-asym-assignment"],
      status: response.status(),
    });
  });

  return answers;
}

async function triggerSecondTabNavigation(
  page: Page,
  documents: readonly string[],
  destination: string,
) {
  if (signsInThroughStub || documents.length > 0) {
    return;
  }

  try {
    await softNavigate(page, destination);
  } catch (error) {
    if (
      documents.length === 0 ||
      !(error instanceof Error) ||
      !error.message.includes(
        "Execution context was destroyed, most likely because of a navigation",
      )
    ) {
      throw error;
    }
  }
}

async function verifySecondSignIn(
  page: Page,
  after: readonly { tenant?: string; assignment?: string; refused?: boolean }[],
  assignmentId: string,
  staleRequests: readonly string[],
) {
  if (signsInThroughStub) {
    expect(after).toEqual([]);
    expect(staleRequests).toEqual([]);
    await expect(page).toHaveURL(/\/no-access$/);
    await expect(
      page.getByRole("heading", { name: "No access", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText(/You need permission to view this page/),
    ).toBeVisible();

    return;
  }

  for (const call of after) {
    expect(call).toMatchObject({
      tenant: DEMO,
      assignment: assignmentId,
      refused: true,
    });
  }
}

function createDocumentHolder(onHold: () => void, documentHeld: Promise<void>) {
  return async (route: Route) => {
    if (!route.request().isNavigationRequest()) {
      await route.fallback();

      return;
    }

    onHold();
    await documentHeld;
    await route.fallback();
  };
}

function careRegion(page: Page) {
  return page.getByRole("region", { name: "Care directory", exact: true });
}

test("a person in two organizations calls the app's own API in each, under that page's scope (D-18: Member Care requires care.access)", async ({
  page,
}) => {
  const [inDemoRaw, inSecondRaw] = fixturePerson("twoTenantsCare").memberships;
  const inDemo = requireValue(inDemoRaw, "demo membership");
  const inSecond = requireValue(inSecondRaw, "second membership");

  const seen = await serveScopedMemberCare(
    page,
    new Map([
      [inDemo.id, { tenant: DEMO, rows: personnel("Demo") }],
      [inSecond.id, { tenant: SECOND, rows: personnel("Second") }],
    ]),
  );

  await signInAs(page, "admin", "twoTenantsCare", baseURL());

  await page.goto(tenantPath(DEMO, "/care/directory"));
  await expect(careRegion(page).getByText("Demo Person 01")).toBeVisible();
  expect(seen.at(-1)).toMatchObject({ tenant: DEMO, assignment: inDemo.id });

  await page.goto(tenantPath(SECOND, "/care/directory"));
  await expect(careRegion(page).getByText("Second Person 01")).toBeVisible();
  expect(seen.at(-1)).toMatchObject({
    tenant: SECOND,
    assignment: inSecond.id,
  });

  // Every call carried the scope of the document that made it.
  for (const call of seen) {
    expect([inDemo.id, inSecond.id]).toContain(call.assignment);
  }
});

test("switching organization shows no row cached from the previous one (D-18: Member Care requires care.access)", async ({
  page,
}) => {
  const [inDemoRaw, inSecondRaw] = fixturePerson("twoTenantsCare").memberships;
  const inDemo = requireValue(inDemoRaw, "demo membership");
  const inSecond = requireValue(inSecondRaw, "second membership");

  await serveScopedMemberCare(
    page,
    new Map([
      [inDemo.id, { tenant: DEMO, rows: personnel("Demo") }],
      [inSecond.id, { tenant: SECOND, rows: personnel("Second") }],
    ]),
  );
  await signInAs(page, "admin", "twoTenantsCare", baseURL());

  await page.goto(tenantPath(DEMO, "/care/directory"));
  await expect(careRegion(page).getByText("Demo Person 01")).toBeVisible();

  // Through the chooser: a new document for the second organization.
  await page.goto("/care/directory");
  await expect(
    page.getByRole("heading", { name: "Choose an organization" }),
  ).toBeVisible();
  await page.getByRole("main").getByRole("link").nth(1).click();
  await page.waitForURL(`**/${SECOND}/care/directory`);
  await expect(careRegion(page).getByText("Second Person 01")).toBeVisible();
  await expect(page.getByText(/Demo Person/)).toHaveCount(0);

  // And by a soft move back, which the tenant guard turns into a document load.
  await softNavigate(page, tenantPath(DEMO, "/care/directory"));
  await page.waitForURL(`**/${DEMO}/care/directory`);
  await expect(careRegion(page).getByText("Demo Person 01")).toBeVisible();
  await expect(page.getByText(/Second Person/)).toHaveCount(0);
});

/*
 * What carries this line is the document load: switching assignment loads a
 * new document, so the care document's late answer has no page to land in,
 * and every cache and client of the care scope is gone with it. The case
 * asserts that load, lets the held answer settle before it looks for care
 * rows, and reads the finance document's own requests (council round 1 on
 * slice B, SB6). It fails if the switch is made soft, and if the page keeps
 * the scope it read first.
 */
test("care data loaded, a switch to the finance assignment, then a late care response: neither shows", async ({
  page,
}) => {
  const [financeRaw, careRaw] = fixturePerson("twoRows").memberships;
  const finance = requireValue(financeRaw, "finance membership");
  const care = requireValue(careRaw, "care membership");
  const documents = trackDocumentLoads(page);

  const { promise: late, resolve: release }: PromiseWithResolvers<void> =
    Promise.withResolvers();

  const seen = await serveScopedMemberCare(
    page,
    new Map([
      [care.id, { tenant: DEMO, rows: personnel("Care") }],
      [finance.id, { tenant: DEMO, rows: null }],
    ]),
    // Held: the care document's request for one person's record.
    { path: /\/api\/admin\/member-care\/directory\/care-02$/, until: late },
  );

  await signInAs(page, "admin", "twoRows", baseURL());

  await page.goto(tenantPath(DEMO, "/care/directory", "member_care"));
  await expect(careRegion(page).getByText("Care Person 01")).toBeVisible();
  expect(seen.at(-1)).toMatchObject({ tenant: DEMO, assignment: care.id });

  // The care document asks for a record; its answer is held.
  const held = page.waitForRequest(/\/member-care\/directory\/care-02$/);
  await softNavigate(
    page,
    tenantPath(DEMO, "/care/directory/care-02", "member_care"),
  );
  await held;
  await expect(
    page.getByRole("heading", { level: 1, name: "Care profile" }),
  ).toBeVisible();

  // The switch to the finance assignment loads a new document.
  const loadsBeforeSwitch = documents.length;
  await softNavigate(page, tenantPath(DEMO, "/care/directory", "finance"));
  await page.waitForURL(`**/${DEMO}~finance/care/directory`);
  await expect
    .poll(() => documents.slice(loadsBeforeSwitch))
    .toContain(`/${DEMO}~finance/care/directory`);
  await expect
    .poll(async () => (await documentScope(page)).assignment)
    .toBe(finance.id);

  // Now the late care response arrives, for a document that is gone, and is
  // given time to land before anything is checked.
  release();
  expect(seen.heldSettled, "the care record request was held").toBeDefined();
  await seen.heldSettled;

  await expect(page.getByRole("note")).toBeVisible();
  await expect(page.getByRole("note")).toContainText(
    /No access to Member Care/i,
  );
  await expect(page.getByText(/Care Person/)).toHaveCount(0);
  expect(seen.filter((call) => call.assignment === finance.id)).toEqual([]);
});

test("two tabs: the second signs in as a person of the other organization, and no request of the first tab's document reaches the server without its scope, and the tab reloads (D-18: Member Care requires care.access)", async ({
  page,
}) => {
  const [firstRaw] = fixturePerson("demoCare").memberships;
  const [secondRaw] = fixturePerson("secondAdmin").memberships;
  const first = requireValue(firstRaw, "first membership");
  const second = requireValue(secondRaw, "second membership");
  expect(first.tenantId).toBe(DEMO);
  expect(second.tenantId).toBe(SECOND);

  const scopes = new Map<string, CareScope>([
    [first.id, { tenant: DEMO, rows: personnel("Demo") }],
  ]);

  const seen = await serveScopedMemberCare(page, scopes);
  await signInAs(page, "admin", "demoCare", baseURL());
  await page.goto(tenantPath(DEMO, "/care/directory"));
  await expect(careRegion(page).getByText("Demo Person 01")).toBeVisible();
  expect(seen.at(-1)).toMatchObject({ tenant: DEMO, assignment: first.id });

  // A refused background request can reload this document before the other tab closes.
  const documents = trackDocumentLoads(page);
  const other = await page.context().newPage();
  await signInAs(other, "admin", "secondAdmin", baseURL());
  scopes.delete(first.id);
  scopes.set(second.id, { tenant: SECOND, rows: personnel("Harbor") });
  const callsBefore = seen.length;
  const staleRequests = trackAssignmentRequests(page, first.id);
  await other.close();

  await triggerSecondTabNavigation(
    page,
    documents,
    tenantPath(DEMO, "/care/directory/demo-02"),
  );

  await expect.poll(() => documents.length).toBeGreaterThan(0);
  await expect
    .poll(() => new URL(page.url()).pathname)
    .not.toMatch(new RegExp(`^/${DEMO}`));
  await expect(page.getByText(/Demo Person|Harbor Person/)).toHaveCount(0);

  // Include requests made while the other tab's sign-in was in progress.
  for (const call of seen.slice(0, callsBefore)) {
    expect(call).toMatchObject({ tenant: DEMO, assignment: first.id });
  }

  const after = seen.slice(callsBefore);
  await verifySecondSignIn(page, after, first.id, staleRequests);
});

async function signedInUser(route: Route): Promise<string | null> {
  const cookies = (await route.request().allHeaders()).cookie ?? "";
  const name = `${E2E_AUTH_COOKIE_NAMES.admin}=`;

  const value = cookies
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(name))
    ?.slice(name.length);

  return (await parseE2EAuthCookieValue(value))?.userId ?? null;
}

async function serveCareBySession(
  page: Page,
  people: {
    userId: string;
    memberships: { id: string; tenantId: string }[];
  }[],
  rows: Record<string, ReturnType<typeof personnel> | null>,
) {
  const calls: {
    request: Request;
    signedIn: string | null;
    tenant?: string;
    assignment?: string;
  }[] = [];

  await page.route("**/api/admin/member-care/**", async (route) => {
    const headers = route.request().headers();

    const call = {
      request: route.request(),
      signedIn: await signedInUser(route),
      tenant: headers["x-asym-tenant"],
      assignment: headers["x-asym-assignment"],
    };

    calls.push(call);

    const own =
      people.find((person) => person.userId === call.signedIn)?.memberships ??
      [];

    const named = call.tenant !== undefined || call.assignment !== undefined;

    let row: { id: string; tenantId: string } | undefined;

    if (named) {
      row = own.find(
        (membership) =>
          membership.id === call.assignment &&
          membership.tenantId === call.tenant,
      );
    } else if (own.length === 1) {
      row = own[0];
    }

    if (!row) {
      await route.fulfill({
        status: 401,
        json: { error: "Unauthorized" },
        headers: named
          ? { "x-asym-scope-refused": "not_owned_or_inactive" }
          : {},
      });

      return;
    }

    const care = rows[row.id];

    if (!care) {
      await route.fulfill({ status: 403, json: { error: "Forbidden" } });

      return;
    }

    await route.fulfill({
      json: {
        lastContacts: {},
        personnelTotal: care.length,
        personnel: care,
        activities: [],
        goals: [],
        requirements: [],
      },
    });
  });

  return calls;
}

test("two tabs, every run: after a second-tab sign-in, the first tab sends its original organization and assignment under the second person's session; after a simulated, marked refusal it gives way to the reload notice, shows nobody, and leaves the organization's pages once (D-18: Member Care requires care.access)", async ({
  page,
}) => {
  test.skip(
    signsInThroughStub,
    "With stub sign-in the first tab reads the new session before it sends; the case above checks that no request leaves.",
  );
  const firstPerson = fixturePerson("demoCare");
  const secondPerson = fixturePerson("secondAdmin");
  const [firstRaw] = firstPerson.memberships;
  const [secondRaw] = secondPerson.memberships;
  const first = requireValue(firstRaw, "first membership");
  const second = requireValue(secondRaw, "second membership");
  expect(first.tenantId).toBe(DEMO);
  expect(second.tenantId).toBe(SECOND);

  const calls = await serveCareBySession(page, [firstPerson, secondPerson], {
    [first.id]: personnel("Demo"),
    [second.id]: personnel("Harbor"),
  });

  const {
    promise: sessionReadsHeld,
    resolve: releaseSessionReads,
  }: PromiseWithResolvers<void> = Promise.withResolvers();

  let heldSessionReads = 0;
  const sessionRead = /\/api\/auth\/session(?:\?|$)/;

  const holdSessionRead = async (route: Route) => {
    heldSessionReads += 1;
    await sessionReadsHeld;
    await route.fallback();
  };

  await page.route(sessionRead, holdSessionRead);

  await signInAs(page, "admin", "demoCare", baseURL());
  await page.goto(tenantPath(DEMO, "/care/directory"));
  await expect(careRegion(page).getByText("Demo Person 01")).toBeVisible();
  const directory = new URL(page.url()).pathname;
  await expect
    .poll(() => heldSessionReads, "the first tab's session read is held")
    .toBeGreaterThan(0);

  const other = await page.context().newPage();
  await signInAs(other, "admin", "secondAdmin", baseURL());
  await other.close();
  const callsBefore = calls.length;
  expect(
    calls.map((call) => call.signedIn),
    "every request before the second sign-in carried the first person's session",
  ).toEqual(Array.from({ length: callsBefore }, () => firstPerson.userId));

  const loads: string[] = [];
  const answers = new Map<Request, Response>();
  page.on("request", (request) => {
    if (
      request.isNavigationRequest() &&
      request.frame() === page.mainFrame() &&
      !request.redirectedFrom()
    ) {
      loads.push(new URL(request.url()).pathname);
    }
  });
  page.on("response", (response) => {
    answers.set(response.request(), response);
  });
  const later = () => calls.slice(callsBefore);

  const {
    promise: documentHeld,
    resolve: releaseDocument,
  }: PromiseWithResolvers<void> = Promise.withResolvers();

  let heldDocuments = 0;
  const viewsWhileHeld: { people: boolean; notice: boolean }[] = [];
  await page.exposeBinding(
    "reportRequestScopeView",
    (_source, view: { people: boolean; notice: boolean }) => {
      if (heldDocuments > 0) {
        viewsWhileHeld.push(view);
      }
    },
  );
  await page.evaluate(() => {
    const report = window.reportRequestScopeView;

    if (!report) {
      throw new Error("Expected reportRequestScopeView binding.");
    }

    window.setInterval(
      () =>
        report({
          people: /Demo Person|Harbor Person/.test(
            document.body.textContent ?? "",
          ),
          notice: document.querySelector("[data-scope-reload-notice]") !== null,
        }),
      100,
    );
  });
  const replacement = (url: URL) => url.pathname === directory;

  const holdDocument = createDocumentHolder(() => {
    heldDocuments += 1;
  }, documentHeld);

  await page.route(replacement, holdDocument);
  await page.unroute(sessionRead, holdSessionRead);
  releaseSessionReads();
  await expect
    .poll(
      () => later().length,
      "the first tab sends a member-care request after the second sign-in",
    )
    .toBeGreaterThan(0);

  const [sentRaw] = later();
  const sent = requireValue(sentRaw, "first request after second sign-in");
  expect(sent.signedIn, "it was sent under the second person's session").toBe(
    secondPerson.userId,
  );
  expect(
    { tenant: sent.tenant, assignment: sent.assignment },
    "it carries the first tab's organization and assignment",
  ).toEqual({ tenant: DEMO, assignment: first.id });
  await expect
    .poll(() => answers.has(sent.request), "the browser receives its answer")
    .toBe(true);
  const answer = requireValue(answers.get(sent.request), "refused answer");
  expect(answer.status(), "the session fixture refuses it").toBe(401);
  expect(
    answer.headers()["x-asym-scope-refused"],
    "with the mark the resolver gives a refused assignment",
  ).toBe("not_owned_or_inactive");

  await expect
    .poll(() => heldDocuments, "the tab asks for a new document")
    .toBeGreaterThan(0);
  await expect
    .poll(
      () => viewsWhileHeld.length,
      "the page reports what it shows while the new document is held",
    )
    .toBeGreaterThan(4);
  expect(
    viewsWhileHeld.filter((view) => view.people),
    "while the new document is held, no person of either organization shows",
  ).toEqual([]);
  expect(
    viewsWhileHeld.filter((view) => !view.notice),
    "while the new document is held, the page shows the reload notice in place of its content",
  ).toEqual([]);
  await page.unroute(replacement, holdDocument);
  releaseDocument();

  await expect.poll(() => loads.length, "the tab reloads").toBeGreaterThan(0);
  await expect
    .poll(() => new URL(page.url()).pathname)
    .not.toMatch(new RegExp(`^/(${DEMO}|${SECOND})`));
  await page.waitForLoadState("load");
  await expect(page.getByText(/Demo Person|Harbor Person/)).toHaveCount(0);

  for (const call of later()) {
    expect(
      {
        signedIn: call.signedIn,
        tenant: call.tenant,
        assignment: call.assignment,
      },
      "every request after the second sign-in carried the first tab's scope",
    ).toEqual({
      signedIn: secondPerson.userId,
      tenant: DEMO,
      assignment: first.id,
    });
  }

  expect(loads, "the tab reloads once").toHaveLength(1);
});

/*
 * Council on the joined release, JB1 (c) and JB6: plan WP2 acceptance, "…and
 * the same holds after the care row is revoked". Care data is on screen; the
 * care row is revoked while a request of the page is in flight, and that
 * request reaches the resolver after the revoke. No switch of assignment and
 * no document load comes first: what clears the care data is the refusal. The
 * page shows no care data, cached or late, and the document reloads, where the
 * proxy decides: the person's one row left in the organization is the finance
 * row, so the new document is the finance one, which reads no care.
 */
test("care data on screen, the care row revoked, then the page's delayed request is refused: neither the cached nor the late data shows", async ({
  page,
}) => {
  const [financeRaw, careRaw] = fixturePerson("twoRows").memberships;
  const finance = requireValue(financeRaw, "finance membership");
  const care = requireValue(careRaw, "care membership");

  const { promise: late, resolve: release }: PromiseWithResolvers<void> =
    Promise.withResolvers();

  const scopes = new Map<string, CareScope>([
    [care.id, { tenant: DEMO, rows: personnel("Care") }],
    [finance.id, { tenant: DEMO, rows: null }],
  ]);

  const seen = await serveScopedMemberCare(page, scopes, {
    path: /\/api\/admin\/member-care\/directory\/care-02$/,
    until: late,
  });

  await signInAs(page, "admin", "twoRows", baseURL());

  try {
    await page.goto(tenantPath(DEMO, "/care/directory", "member_care"));
    await expect(careRegion(page).getByText("Care Person 01")).toBeVisible();

    // A request of the care document, for one record, is in flight.
    const held = page.waitForRequest(/\/member-care\/directory\/care-02$/);
    await softNavigate(
      page,
      tenantPath(DEMO, "/care/directory/care-02", "member_care"),
    );
    await held;

    // The care row is revoked; the request reaches the resolver afterwards.
    await revokeMembership(page, "admin", "twoRows", care.id, baseURL());
    scopes.delete(care.id);
    const documents = trackDocumentLoads(page);
    release();
    expect(seen.heldSettled, "the care record request was held").toBeDefined();
    expect(await seen.heldSettled).toBe("delivered");
    const refused = seen.find((call) => call.path.endsWith("/care-02"));
    expect(refused).toMatchObject({ assignment: care.id, refused: true });

    await expect.poll(() => documents.length).toBeGreaterThan(0);
    await expect
      .poll(async () => await documentScope(page))
      .toEqual({ prefix: `/${DEMO}`, assignment: finance.id });
    await expect(page.getByText(/Care Person/)).toHaveCount(0);
  } finally {
    await restoreRevokedMemberships();
  }
});

test("two tabs of one person, one for each role in the organization: each reads under its own role, and when one role is taken away its tab is refused while the other is still served", async ({
  page,
}) => {
  const [financeRaw, careRaw] = fixturePerson("twoRows").memberships;
  const finance = requireValue(financeRaw, "finance membership");
  const care = requireValue(careRaw, "care membership");
  const other = await page.context().newPage();
  const financeTab = trackAssignmentAnswers(page);
  const careTab = trackAssignmentAnswers(other);

  await signInAs(page, "admin", "twoRows", baseURL());

  try {
    await page.goto(tenantPath(DEMO, "/care/directory", "finance"));
    await other.goto(tenantPath(DEMO, "/care/directory", "member_care"));

    for (const [tab, answers, row] of [
      [page, financeTab, finance],
      [other, careTab, care],
    ] as const) {
      const before = answers.length;
      await expect.poll(() => answers.length).toBeGreaterThan(before + 1);
      expect((await documentScope(tab)).assignment).toBe(row.id);
      expect(
        answers.filter(
          (answer) => answer.assignment !== row.id || answer.status !== 200,
        ),
        "the server answers each tab as its own role",
      ).toEqual([]);
    }

    const askAsFinance = async () => {
      const response = await page.request.get(
        "/api/admin/member-care/dashboard",
        {
          headers: { "x-asym-tenant": DEMO, "x-asym-assignment": finance.id },
        },
      );

      return {
        status: response.status(),
        refused: response.headers()["x-asym-scope-refused"],
      };
    };

    expect(await askAsFinance(), "a live role without care access").toEqual({
      status: 403,
      refused: undefined,
    });

    await revokeMembership(page, "admin", "twoRows", finance.id, baseURL());

    expect(await askAsFinance()).toEqual({
      status: 401,
      refused: "not_owned_or_inactive",
    });
    await expect
      .poll(
        () =>
          financeTab.some(
            (answer) =>
              answer.assignment === finance.id && answer.status !== 200,
          ),
        "the open tab's own request is no longer served",
      )
      .toBe(true);

    const beforeCare = careTab.length;
    await expect.poll(() => careTab.length).toBeGreaterThan(beforeCare + 1);
    expect(
      careTab.filter(
        (answer) => answer.assignment !== care.id || answer.status !== 200,
      ),
      "the other role's tab is served before and after",
    ).toEqual([]);
    expect(await documentScope(other)).toEqual({
      prefix: `/${DEMO}~member_care`,
      assignment: care.id,
    });
  } finally {
    await restoreRevokedMemberships();
    await other.close();
  }
});

test("an administrator can see which domain holds replies until it is proved", async ({
  page,
}, testInfo) => {
  const base = requireValue(testInfo.project.use.baseURL, "project baseURL");
  await signInAs(page, "admin", "demoAdmin", base);
  const domain = "receiving.example.org";
  const provedAt = "2026-10-20T09:00:00.000Z";
  let proved = false;
  await page.route("**/api/email/receiving", async (route) => {
    expect(route.request().headers()["x-asym-tenant"]).toBe(DEMO);
    await route.fulfill({ json: RECEIVING_NOT_SET_UP });
  });
  await page.route("**/api/email/connect", async (route) => {
    expect(route.request().headers()["x-asym-tenant"]).toBe(DEMO);
    await route.fulfill({
      json: {
        success: true,
        connected: true,
        sendReady: true,
        persisted: true,
        defaultFromEmail: `help@${domain}`,
        defaultFromName: "Reply team",
        inboundProof: proved
          ? { status: "proved", domain, provedAt }
          : { status: "unproved", domain },
      },
    });
  });
  await page.goto(tenantPath(DEMO, "/settings/integrations/resend"));
  await expect(page.getByText("Connection active")).toBeVisible();
  await expect(
    page.getByText(`Replies to ${domain} are held.`, { exact: false }),
  ).toBeVisible();
  await expect(
    page.getByText(/connect again with a key that can list domains/i),
  ).toBeVisible();
  await page.getByRole("button", { name: "Reconnect", exact: true }).click();
  await expect(
    page.getByLabel("Resend API key", { exact: false }).first(),
  ).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByText("Connection active")).toBeVisible();
  proved = true;
  await page.reload();
  await expect(
    page.getByText(`Replies to ${domain} are enabled.`, { exact: false }),
  ).toBeVisible();
  await expect(page.locator(`time[datetime="${provedAt}"]`)).toBeVisible();
  await expect(page.getByText(/replies to .* are held/i)).toHaveCount(0);
});
