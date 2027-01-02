import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { z } from "zod";

import { fixturePerson, organizationLabel, TENANTS } from "./tenant-address";
import { PAYLOAD_DB_FAILURE_NAMES } from "../lib/payload-db-failure";

import type { FixturePerson } from "./tenant-address";
import type {
  APIResponse,
  BrowserContext,
  ConsoleMessage,
  Frame,
  JSHandle,
  Locator,
  Page,
  Request,
  Response,
} from "@playwright/test";

/**
 * Web Studio under its tenant cookie (plan 5.2; AL-2675, WP2b slice C).
 * Suites sign fixture people in as the tenant-address suites do: in
 * development through signed E2E bypass cookies, on a production build
 * through the Supabase stub (`E2E_SUPABASE_STUB_URL`).
 */

const STUB_URL = process.env.E2E_SUPABASE_STUB_URL ?? null;

function requireStubUrl(): string {
  if (!STUB_URL) {
    throw new Error("E2E_SUPABASE_STUB_URL is required for stub sessions.");
  }

  return STUB_URL;
}

interface StubControlBody {
  membershipId?: string;
}

export const WEB_STUDIO_COOKIE = "asym_web_studio_tenant";

export const NO_IDLE_CONNECTION = { connection: "close" };

const STUB_CONTROL_LIMIT_MS = 15_000;
const HYDRATION_LIMIT_MS = 90_000;
const LOOK_AGAIN_MS = 1000;
const DATABASE_CONFIGURATION_CARD = "Web Studio can’t open right now";

function stubAccessToken(userId: string, expiresAt: number) {
  return [
    ...[
      { alg: "HS256", typ: "JWT" },
      {
        sub: userId,
        exp: expiresAt,
        aud: "authenticated",
        role: "authenticated",
        session_id: randomUUID(),
      },
    ].map((part) => Buffer.from(JSON.stringify(part)).toString("base64url")),
    "stub-not-a-real-signature",
  ].join(".");
}

/**
 * A stub session whose access token has already expired. With a refresh
 * token that names the person, the admin proxy refreshes it; with one the
 * stub does not know, the session has ended.
 */
export async function addExpiredStubSession(
  context: Pick<BrowserContext, "addCookies">,
  baseURL: string,
  person: FixturePerson,
  { refreshable }: { refreshable: boolean },
) {
  const { userId } = fixturePerson(person);
  const expiresAt = Math.floor(Date.now() / 1000) - 3600;

  const session = {
    access_token: stubAccessToken(userId, expiresAt),
    refresh_token: refreshable
      ? `stub-refresh:${userId}`
      : "stub-revoked-refresh-token",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: expiresAt,
    user: {
      id: userId,
      aud: "authenticated",
      role: "authenticated",
      email: `${userId}@example.test`,
      app_metadata: { provider: "email", providers: ["email"] },
      user_metadata: {},
      created_at: "2026-11-17T00:00:00.000Z",
    },
  };

  const ref = new URL(requireStubUrl()).hostname.split(".")[0];
  await context.addCookies([
    {
      name: `sb-${ref}-auth-token`,
      value: `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`,
      url: baseURL,
      sameSite: "Lax",
    },
  ]);
}

/** Changes the rows the stub serves, as revoking a membership changes the live rows. */
export async function stubControl(
  route: "reset" | "revoke",
  body: StubControlBody = {},
) {
  const response = await fetch(new URL(`/__stub/${route}`, requireStubUrl()), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(STUB_CONTROL_LIMIT_MS),
  });

  if (!response.ok) {
    throw new Error(`stub ${route}: ${response.status}`);
  }
}

export { fixturePerson, signInAs, signsInThroughStub } from "./tenant-address";

/** The organization a Web Studio page was rendered for: its document scope. */
export async function webStudioScope(page: Page) {
  const marker = page.locator("[data-web-studio-scope]").first();

  return {
    tenant: await marker.getAttribute("data-web-studio-scope"),
    assignment: await marker.getAttribute("data-web-studio-assignment"),
    website: await marker.getAttribute("data-web-studio-site"),
  };
}

/** What a Web Studio document sends on a REST write: same-origin, and its scope. */
export async function writeHeaders(page: Page, origin: string) {
  const scope = await webStudioScope(page);

  return {
    ...NO_IDLE_CONNECTION,
    origin: new URL(origin).origin,
    "x-asym-tenant": scope.tenant ?? "",
    "x-asym-assignment": scope.assignment ?? "",
    ...(scope.website
      ? { "x-asym-web-studio-site": scope.website }
      : undefined),
  };
}

export interface OrganizationChoiceOptions {
  whileChoosing?: () => Promise<void>;
}

const WEB_STUDIO_PAGE =
  /(?:^|\/)web-studio(?:$|\/(?!(?:organization|api)(?:\/|$)))/;

function escape(value: string) {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const DATABASE_FAILURE_TEXT = new RegExp(
  PAYLOAD_DB_FAILURE_NAMES.map(escape).join("|"),
  "i",
);

type LandingFrame = Pick<Frame, "url">;

type LandingRequest = Pick<Request, "url" | "isNavigationRequest"> & {
  frame: () => LandingFrame;
};

type LandingResponse = Pick<Response, "ok" | "status"> & {
  request: () => LandingRequest;
};

export interface LandingEvents {
  request: LandingRequest;
  framenavigated: LandingFrame;
  response: LandingResponse;
  load: undefined;
  console: Pick<ConsoleMessage, "text">;
  pageerror: Error;
}

interface LandingSubscription {
  (event: "request", listener: (request: LandingRequest) => void): void;
  (event: "framenavigated", listener: (frame: LandingFrame) => void): void;
  (event: "response", listener: (response: LandingResponse) => void): void;
  (event: "load", listener: () => void): void;
  (
    event: "console",
    listener: (message: LandingEvents["console"]) => void,
  ): void;
  (event: "pageerror", listener: (error: Error) => void): void;
}

interface ChooserPage<Text extends Pick<Locator, "isVisible">> {
  on: LandingSubscription;
  off: LandingSubscription;
  mainFrame: () => LandingFrame;
  getByText: (pattern: RegExp) => Text;
  getByRole: (
    role: "heading" | "button",
    options: { name: string | RegExp },
  ) => {
    click: () => Promise<void>;
    or: (other: Text) => { first: () => Pick<Locator, "isVisible"> };
  };
  waitForFunction: (
    predicate: () => boolean,
  ) => Promise<Pick<JSHandle<unknown>, "dispose">> | Promise<void>;
}

function watchLanding<Text extends Pick<Locator, "isVisible">>(
  page: ChooserPage<Text>,
) {
  const seen = {
    document: false,
    committed: false,
    load: false,
    sessionRead: false,
    failure: false,
  };

  let origin = "";
  let refusal: number | undefined;
  const sessionReads = new Set<LandingRequest>();
  let check: () => void = () => undefined;

  const onRequest = (request: LandingRequest) => {
    const url = new URL(request.url());

    if (!seen.document) {
      seen.document =
        request.isNavigationRequest() &&
        request.frame() === page.mainFrame() &&
        WEB_STUDIO_PAGE.test(url.pathname);
      origin = url.origin;

      return;
    }

    if (
      seen.committed &&
      url.origin === origin &&
      url.pathname.endsWith("/web-studio/api/principal-links/me") &&
      request.frame() === page.mainFrame()
    ) {
      sessionReads.add(request);
    }
  };

  const onNavigated = (frame: LandingFrame) => {
    if (
      seen.document &&
      frame === page.mainFrame() &&
      WEB_STUDIO_PAGE.test(new URL(frame.url()).pathname)
    ) {
      seen.committed = true;
    }
  };

  const onResponse = (response: LandingResponse) => {
    if (!sessionReads.has(response.request())) {
      return;
    }

    if (response.ok()) {
      seen.sessionRead = true;
    } else {
      refusal = response.status();
    }

    check();
  };

  const onLoad = () => {
    if (!seen.document) {
      return;
    }

    seen.load = true;
    check();
  };

  const onFailure = (text: string) => {
    if (!seen.document || !DATABASE_FAILURE_TEXT.test(text)) {
      return;
    }

    seen.failure = true;
    check();
  };

  const onConsole = (message: LandingEvents["console"]) =>
    onFailure(message.text());

  const onPageError = (error: Error) => onFailure(String(error));
  page.on("request", onRequest);
  page.on("framenavigated", onNavigated);
  page.on("response", onResponse);
  page.on("load", onLoad);
  page.on("console", onConsole);
  page.on("pageerror", onPageError);

  const missing = () =>
    [
      seen.document
        ? "its document was requested"
        : "no Web Studio page was requested",
      ...(seen.load ? [] : ["no load"]),
      ...(seen.sessionRead
        ? []
        : [
            refusal === undefined
              ? "no session read"
              : `its session read answered ${refusal}`,
          ]),
    ].join(", ");

  const reach = (done: () => boolean, within?: number) =>
    new Promise<void>((resolve) => {
      const pause =
        within === undefined ? undefined : setTimeout(resolve, within);

      check = () => {
        if (!done()) {
          return;
        }

        clearTimeout(pause);
        resolve();
      };

      check();
    });

  return {
    landed: async () => {
      const state = { late: false };

      const limit = setTimeout(() => {
        state.late = true;
        check();
      }, HYDRATION_LIMIT_MS);

      try {
        const isLate = () => state.late;
        await reach(() => seen.load || isLate());

        const failureCard = page
          .getByRole("heading", { name: DATABASE_CONFIGURATION_CARD })
          .or(page.getByText(DATABASE_FAILURE_TEXT))
          .first();

        const started = () => seen.sessionRead || seen.failure;
        const settled = () => started() || isLate();

        while (seen.load && !isLate() && !started()) {
          if (await failureCard.isVisible()) {
            return;
          }

          await reach(settled, LOOK_AGAIN_MS);
        }

        if (!seen.load || !started()) {
          throw new Error(
            `After the organization choice the page did not load again and start within ${HYDRATION_LIMIT_MS} ms: ${missing()}.`,
          );
        }
      } finally {
        clearTimeout(limit);
      }
    },
    stop: () => {
      page.off("request", onRequest);
      page.off("framenavigated", onNavigated);
      page.off("response", onResponse);
      page.off("load", onLoad);
      page.off("console", onConsole);
      page.off("pageerror", onPageError);
    },
  };
}

/**
 * Picks an organization on the Web Studio chooser and returns once the page
 * it lands on has loaded again and started: its own document answered its
 * session read, or showed or reported the Payload database failure. With
 * `CORE_SERVE_UNDER_PATHS` off the app pushes that page, then loads the
 * document again, and a navigation sent while that load commits can be
 * lost. `whileChoosing` holds what a case does between the click and that
 * load. It leaves nothing of its own waiting on the page when it returns:
 * every pending Playwright action or retrying locator wait checks the case's
 * locator handlers, and two checks at once can run a handler twice.
 */
export async function chooseNamedOrganization<
  Text extends Pick<Locator, "isVisible">,
>(
  page: ChooserPage<Text>,
  name: string | RegExp,
  { whileChoosing }: OrganizationChoiceOptions = {},
) {
  const landing = watchLanding(page);

  try {
    await page
      .getByRole("button", {
        // Named once, as every chooser option is (slice A, council A13).
        name: new RegExp(
          `^Open (?:${name instanceof RegExp ? name.source : escape(name)})$`,
        ),
      })
      .click();
    await whileChoosing?.();
    await landing.landed();
  } finally {
    landing.stop();
  }

  await page.waitForFunction(() => document.readyState === "complete");
}

export async function chooseOrganization<
  Text extends Pick<Locator, "isVisible">,
>(
  page: ChooserPage<Text>,
  tenantId: string,
  options: OrganizationChoiceOptions = {},
) {
  if (tenantId !== TENANTS.second) {
    await chooseNamedOrganization(page, organizationLabel(tenantId), options);

    return;
  }

  await chooseNamedOrganization(page, organizationLabel(tenantId), {
    whileChoosing: async () => {
      await options.whileChoosing?.();
      await page
        .getByRole("button", {
          name: /^Open (?:Site 1|harbor-light-mission\.localhost)$/,
        })
        .click();
    },
  });
}

export async function chooseWebsite(
  page: Page,
  baseURL: string,
  name: string | RegExp,
) {
  await page.goto(
    `${baseURL}/web-studio/organization?next=%2Fweb-studio&website=1`,
  );
  await chooseNamedOrganization(page, name);
}

export async function chooseSecondWebsite(page: Page, baseURL: string) {
  await chooseWebsite(page, baseURL, "Site 2");
  await page
    .locator("[data-web-studio-shell] > header")
    .getByText("Site 2", { exact: true })
    .waitFor();
}

/** Goes to the Web Studio chooser and picks an organization; lands on `next`. */
export async function switchOrganization(
  page: Page,
  baseURL: string,
  tenantId: string,
  next = "/web-studio",
) {
  await page.goto(
    `${baseURL}/web-studio/organization?next=${encodeURIComponent(next)}`,
  );
  await chooseOrganization(page, tenantId);
  await page.waitForURL((url) => url.pathname === next);
}

const EMPTY_RICH_TEXT = {
  root: {
    type: "root",
    children: [],
    direction: null,
    format: "",
    indent: 0,
    version: 1,
  },
};

const payloadIdSchema = z.union([z.string(), z.number()]);

const siteDocsSchema = z.object({
  sites: z.array(z.object({ id: z.string().min(1) })).length(1),
});

const createdDocSchema = z.object({
  doc: z.object({ id: payloadIdSchema }),
});

const mediaDocsSchema = z.object({
  docs: z.array(z.object({ id: payloadIdSchema, alt: z.string() })),
});

const pageTitleDocsSchema = z.object({
  docs: z.array(z.object({ title: z.string() })),
});

const mediaAltDocsSchema = z.object({
  docs: z.array(z.object({ alt: z.string() })),
});

async function requireOk(response: APIResponse) {
  if (!response.ok()) {
    throw new Error(`${response.status()} ${await response.text()}`);
  }
}

async function parseJson<T>(
  response: APIResponse,
  schema: z.ZodType<T>,
): Promise<T> {
  await requireOk(response);

  return schema.parse(await response.json());
}

export async function siteOf(
  page: Pick<Page, "request">,
  baseURL: string,
  headers?: Record<string, string>,
) {
  const body = await parseJson(
    await page.request.get(`${baseURL}/web-studio/api/web-studio/sites`, {
      headers: { ...headers, ...NO_IDLE_CONNECTION },
      maxRetries: 1,
    }),
    siteDocsSchema,
  );

  return z.string().min(1).parse(body.sites[0]?.id);
}

export async function takeFooterPlace(client: Client) {
  await client.query("select pg_catalog.pg_advisory_lock(1356)");
}

export async function holdFooterPlace() {
  const connectionString =
    process.env.PAYLOAD_DATABASE_URI || process.env.DATABASE_URL;

  const client = connectionString
    ? new Client({ connectionString })
    : undefined;

  if (client) {
    await client.connect();
    await takeFooterPlace(client);
  }

  return client;
}

/** Creates a draft page through Payload's REST routes, as the page's own document would. */
export async function createDraftPage(
  page: Page,
  baseURL: string,
  title: string,
  fields: {
    layout?: {
      blockType: "cards";
      items: { title: string; text: string }[];
    }[];
  } = {},
) {
  const created = await parseJson(
    await page.request.post(`${baseURL}/web-studio/api/pages?draft=true`, {
      headers: {
        ...(await writeHeaders(page, baseURL)),
        ...NO_IDLE_CONNECTION,
      },
      data: {
        title,
        slug: title.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-"),
        site: await siteOf(page, baseURL),
        family: "standard",
        _status: "draft",
        content: EMPTY_RICH_TEXT,
        ...fields,
      },
    }),
    createdDocSchema,
  );

  return String(created.doc.id);
}

export async function labelSeededMedia(
  page: Page,
  baseURL: string,
  alt: string,
) {
  const body = await parseJson(
    await page.request.get(
      `${baseURL}/web-studio/api/media?limit=1&depth=0&sort=createdAt`,
      { headers: NO_IDLE_CONNECTION },
    ),
    mediaDocsSchema,
  );

  const record = body.docs[0];

  if (!record) {
    throw new Error("The selected organization has no media record.");
  }

  await requireOk(
    await page.request.patch(`${baseURL}/web-studio/api/media/${record.id}`, {
      headers: {
        ...(await writeHeaders(page, baseURL)),
        ...NO_IDLE_CONNECTION,
      },
      data: { alt },
    }),
  );

  return { id: String(record.id), previousAlt: record.alt };
}

export async function restoreMediaAlt(
  page: Page,
  baseURL: string,
  id: string,
  alt: string,
) {
  return await page.request.patch(`${baseURL}/web-studio/api/media/${id}`, {
    headers: { ...(await writeHeaders(page, baseURL)), ...NO_IDLE_CONNECTION },
    data: { alt },
  });
}

/** What a REST read returns now, for the documents whose field contains `stamp`. */
export async function restTitles(
  page: Page,
  baseURL: string,
  collection: "pages" | "media",
  stamp: string,
) {
  const field = collection === "pages" ? "title" : "alt";

  const response = await page.request.get(
    `${baseURL}/web-studio/api/${collection}?draft=true&depth=0&limit=50&where[${field}][like]=${encodeURIComponent(stamp)}`,
    { headers: NO_IDLE_CONNECTION },
  );

  if (collection === "pages") {
    const body = await parseJson(response, pageTitleDocsSchema);

    return body.docs.map((doc) => doc.title).sort((a, b) => a.localeCompare(b));
  }

  const body = await parseJson(response, mediaAltDocsSchema);

  return body.docs.map((doc) => doc.alt).sort((a, b) => a.localeCompare(b));
}

export async function deleteDocument(
  page: Page,
  baseURL: string,
  collection: "pages" | "navigation" | "forms",
  id: string,
  { maxRetries = 0 }: { maxRetries?: number } = {},
) {
  return await page.request.delete(
    `${baseURL}/web-studio/api/${collection}/${id}`,
    {
      headers: {
        ...(await writeHeaders(page, baseURL)),
        ...NO_IDLE_CONNECTION,
      },
      maxRetries,
    },
  );
}
