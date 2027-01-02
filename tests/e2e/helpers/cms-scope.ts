import { randomUUID } from "node:crypto";

import { errors, expect, test } from "@playwright/test";
import type {
  APIResponse,
  ConsoleMessage,
  Page,
  Request,
  Response,
} from "@playwright/test";
import { z } from "zod";

import { CMS_SCOPE } from "../../../scripts/cms/lib/local-data.mjs";
import { executeSql, queryJson } from "../../../scripts/cms/lib/postgres.mjs";
import { readScopeSites } from "../../../scripts/cms/lib/scope-sites.mjs";
import { isLoopbackDatabaseUrl } from "../../../packages/env/src/database-url.mjs";
import { requireDisposableDatabase } from "../../../scripts/lib/environment-marker.mjs";
import { adminBaseURL, donorBaseURL } from "../base-urls";
import { waitForEditableField } from "./auth-mail";
import { classifyEditorStall } from "./cms-editor-stall";
import { localLogin } from "./cms-local-login";
import { expectScopeList } from "./cms-scope-read";
import { lateInPlace } from "./late-parts";
import { rawGet } from "./public-release";
import {
  chooseNamedOrganization,
  chooseWebsite,
  NO_IDLE_CONNECTION,
  webStudioScope,
  writeHeaders,
} from "./web-studio";
import {
  comeBackTo,
  editingNotice,
  takeOverEditing,
} from "./web-studio-editing";
import { documentLocks } from "./web-studio-records";

export { writeHeaders } from "./web-studio";

const api = `${adminBaseURL}/web-studio/api`;
const publish = `${api}/web-studio/publish`;
const { people, locale, slug } = CMS_SCOPE;
const path = `/${slug}`;
const ABSENT_SAVED_AT = "2026-01-01T00:00:00.000Z";

function safePathname(url: string) {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

export function scopeSites() {
  const databaseUrl = process.env.PAYLOAD_DATABASE_URI;

  if (
    process.env.CMS_LOCAL_STRICT !== "1" ||
    process.env.E2E_AUTH_BYPASS !== "false" ||
    !databaseUrl ||
    !isLoopbackDatabaseUrl(databaseUrl) ||
    databaseUrl !== process.env.SUPABASE_DB_URL
  ) {
    throw new Error(
      "Run the strict CMS journey with one local database and real sign-in.",
    );
  }

  requireDisposableDatabase({
    databaseUrl,
    action: "run the CMS scope journey on",
  });

  return readScopeSites(databaseUrl);
}

type Site = ReturnType<typeof scopeSites>["A1"];

type Person = keyof typeof people;

function websiteName({ host, siteId }: { host: string; siteId: string }) {
  const position = siteId === CMS_SCOPE.sites.A2.siteId ? 2 : 1;

  return new RegExp(`Site ${position}|${host.replaceAll(".", String.raw`\.`)}`);
}

export async function chooseStudio(page: Page, name: string) {
  await page.goto(`${adminBaseURL}/web-studio/organization?next=%2Fweb-studio`);

  if (name === "Harbor Light Mission") {
    const { A1 } = CMS_SCOPE.sites;

    await chooseNamedOrganization(page, name, {
      whileChoosing: () =>
        page
          .getByRole("button", {
            name: new RegExp(`^Open (?:${websiteName(A1).source})$`),
          })
          .click(),
    });
  } else {
    await chooseNamedOrganization(page, name);
  }

  await page.waitForURL((url) => url.pathname === "/web-studio");
}

export async function openWebsite(page: Page, site: Site) {
  await chooseWebsite(page, adminBaseURL, websiteName(site));
  expect(await webStudioScope(page)).toMatchObject({
    tenant: site.tenantId,
    website: site.siteId,
  });
}

export async function signInToStudio(page: Page, person: Person) {
  const { email, id } = people[person];
  const origin = person === "donor" ? donorBaseURL : adminBaseURL;
  await page.goto(`${origin}/login?next=%2Fweb-studio`);
  const field = page.getByRole("textbox", { name: "Email" });
  await waitForEditableField(field);
  await field.fill(email);
  await page
    .getByLabel("Password", { exact: true })
    .fill(localLogin().password);

  const response = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === "/api/auth/sign-in" &&
      r.request().method() === "POST",
  );

  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  expect((await response).status()).toBe(200);

  const session = await page.request.get(`${adminBaseURL}/api/auth/session`, {
    headers: NO_IDLE_CONNECTION,
    maxRedirects: 0,
  });

  expect(session.status()).toBe(200);
  expect(await session.json()).toMatchObject({ user: { id } });

  if (person === "donor") {
    return;
  }

  if (person === "both") {
    await page.waitForURL((url) => url.pathname !== "/login");
    await chooseStudio(page, "Harbor Light Mission");
  }

  if (person === "staffA") {
    await page.waitForURL((url) => url.pathname !== "/login");
    await openWebsite(page, scopeSites().A1);
  }

  await expect(
    page.getByTestId("web-studio-native-shell").filter({ visible: true }),
  ).toBeVisible();
}

const placements = z.object({ menus: z.array(z.object({ id: z.guid() })) });

function readPlacements(
  page: Page,
  { siteId, pageId }: { siteId: string; pageId: string },
  menuId?: string,
) {
  const query = new URLSearchParams({ siteId, pageId });

  if (menuId) {
    query.set("menuId", menuId);
  }

  return page.request.get(`${api}/web-studio/menu-placements?${query}`, {
    headers: NO_IDLE_CONNECTION,
    maxRedirects: 0,
  });
}

export async function expectOnlyScope(
  page: Page,
  selected: Site,
  organization: Site[],
) {
  const { tenantId } = selected;
  const allSites = Object.values(scopeSites());
  expect(await webStudioScope(page)).toMatchObject({
    tenant: tenantId,
    website: selected.siteId,
  });

  for (const [collection, key] of [
    ["pages", "pageId"],
    ["media", "mediaId"],
    ["site-presentations", "siteId"],
  ] as const) {
    const sites = collection === "pages" ? [selected] : organization;

    const params = new URLSearchParams({
      depth: "0",
      draft: "true",
      limit: "20",
    });

    params.set("where[id][in]", allSites.map((site) => site[key]).join(","));

    await expectScopeList(
      page.request,
      collection,
      params,
      sites.map((site) => ({
        id: site[key],
        tenant: tenantId,
        site: key === "pageId" ? site.siteId : undefined,
      })),
    );
  }

  const menus = await readPlacements(page, selected);
  expect(menus.status()).toBe(200);

  const visible = new Set(
    placements.parse(await menus.json()).menus.map((menu) => menu.id),
  );

  expect(
    allSites.map((site) => site.menuId).filter((id) => visible.has(id)),
  ).toEqual([selected.menuId]);

  for (const site of organization) {
    const inside = site.siteId === selected.siteId;

    const params = new URLSearchParams({
      depth: "0",
      draft: "true",
      "where[slug][equals]": slug,
      "where[site][equals]": site.siteId,
    });

    await expectScopeList(
      page.request,
      "pages",
      params,
      inside ? [{ id: site.pageId, site: site.siteId, tenant: tenantId }] : [],
    );
  }
}

async function openDraft(page: Page, site: Site) {
  const url = `${adminBaseURL}/web-studio/collections/pages/${site.pageId}`;
  const title = page.getByRole("textbox", { name: /^Title/ });
  const failedRequests: string[] = [];
  const networkLog: string[] = [];
  const consoleErrors: string[] = [];
  const consoleLog: string[] = [];

  const onRequestFailed = (request: Request) => {
    const entry = `${request.method()} ${safePathname(request.url())} [${request.resourceType()}] (${request.failure()?.errorText ?? "failed"})`;
    failedRequests.push(entry);
    networkLog.push(`FAILED ${entry}`);
  };

  const onResponse = (response: Response) => {
    const request = response.request();
    const entry = `${request.method()} ${safePathname(response.url())} [${request.resourceType()}] -> ${response.status()}`;
    networkLog.push(entry);

    if (response.status() >= 400) {
      failedRequests.push(entry);
    }
  };

  const onConsole = (message: ConsoleMessage) => {
    const entry = `[${message.type()}] ${message.text()}`;
    consoleLog.push(entry);

    if (message.type() === "error") {
      consoleErrors.push(message.text());
    }
  };

  const onPageError = (error: Error) => {
    const entry = String(error);
    consoleErrors.push(entry);
    consoleLog.push(`[pageerror] ${entry}`);
  };

  page.on("requestfailed", onRequestFailed);
  page.on("response", onResponse);
  page.on("console", onConsole);
  page.on("pageerror", onPageError);

  try {
    expect((await page.goto(url))?.status()).toBe(200);
    await expect(title).toHaveValue(new RegExp(site.marker));

    try {
      await title.and(page.locator(":enabled")).waitFor({ timeout: 30_000 });
    } catch (error) {
      if (!(error instanceof errors.TimeoutError)) {
        throw error;
      }

      const hydrated = await title.evaluate((element) =>
        Object.keys(element).some((key) => key.startsWith("__reactFiber$")),
      );

      const disabled = await title.isDisabled();

      const loadingVisible = await page
        .getByText("Loading...", { exact: true })
        .first()
        .isVisible();

      const lockNoticeVisible = await editingNotice(page, "page").isVisible();

      const { diagnostic } = classifyEditorStall({
        url: page.url(),
        marker: site.marker,
        hydrated,
        disabled,
        loadingVisible,
        lockNoticeVisible,
        failedRequests,
        consoleErrors,
        networkLog,
        consoleLog,
      });

      test.info().annotations.push({
        type: "reload",
        description: diagnostic,
      });
      process.stderr.write(`[strict-reload] ${diagnostic}\n`);

      expect((await page.reload())?.status()).toBe(200);
      await expect(title).toHaveValue(new RegExp(site.marker));
    }

    await expect(page).toHaveURL(url);
    expect(await webStudioScope(page)).toMatchObject({
      tenant: site.tenantId,
      website: site.siteId,
    });
  } finally {
    page.off("requestfailed", onRequestFailed);
    page.off("response", onResponse);
    page.off("console", onConsole);
    page.off("pageerror", onPageError);
  }
}

export async function openEditor(page: Page, site: Site) {
  await openDraft(page, site);
  await expect(page.getByRole("textbox", { name: /^Title/ })).toBeEditable();
}

export async function editTitle(page: Page, site: Site, title: string) {
  const saved = page.waitForResponse(
    (r) =>
      r.request().method() === "PATCH" &&
      new URL(r.url()).pathname === `/web-studio/api/pages/${site.pageId}`,
  );

  await page.getByRole("textbox", { name: /^Title/ }).fill(title);

  return await saved;
}

export async function saveTitle(page: Page, site: Site, title: string) {
  const saved = await editTitle(page, site, title);
  expect(saved.status(), await saved.text()).toBe(200);

  await expect(
    page.locator("header h1 + span").filter({ visible: true }),
  ).toHaveText("Autosaved draft");
}

const receipt = z.object({
  pageReleaseId: z.guid(),
  pageHeadRevision: z.number(),
  intentId: z.guid(),
});

type Receipt = z.infer<typeof receipt>;

const latestVersionSchema = z.object({
  id: z.guid(),
  title: z.string(),
  savedAt: z.string(),
});

function readLatestVersion(site: Site) {
  const [latest] = z
    .array(latestVersionSchema)
    .length(1)
    .parse(
      queryJson(`
    select json_agg(json_build_object('id',id,'title',version_title,'savedAt',version_updated_at))
    from cms._pages_v where parent_id='${site.pageId}' and latest
      and version_site_id='${site.siteId}' and version_tenant='${site.tenantId}'
      and version_slug='${slug}'`),
    );

  if (!latest) {
    throw new Error("No acknowledged draft");
  }

  return latest;
}

export function expectReceipt(
  site: Site,
  title: string,
  published?: Receipt | "live",
) {
  const latest = readLatestVersion(site);
  expect(latest.title).toBe(title);

  if (published !== undefined) {
    const actor =
      site.tenantId === CMS_SCOPE.sites.A1.tenantId
        ? people.staffA
        : people.staffB;

    const stored: unknown = queryJson(`
      select json_agg(json_build_object('pageReleaseId',r.id,'pageHeadRevision',h.head_revision,'intentId',i.id,
        'title',r.body->>'title','version',r.doc_version_id,'author',a.user_id,'sameSave',r.doc_updated_at=v.version_updated_at))
      from public.site_release_heads h
      join public.site_releases r on r.id=h.release_id and r.tenant_id=h.tenant_id and r.site_id=h.site_id
        and r.doc_id=h.doc_id and r.locale=h.locale and r.path=h.path
      join public.publish_intents i on i.id=r.intent_id and i.status='fulfilled' and i.page_version_id=r.doc_version_id
        and i.assignment_id=r.published_by_assignment_id and i.requested_by=r.published_by
      join authz.memberships m on m.id=i.assignment_id and m.tenant_id=h.tenant_id and m.user_id=r.published_by
      join cms._pages_v v on v.id=r.doc_version_id and v.parent_id=h.doc_id
      join public.audit_logs a on a.tenant_id=h.tenant_id and a.action='site_release.published'
        and a.resource_type='site' and a.resource_id=h.site_id::text
        and a.details->>'page_release_id'=r.id::text
        and a.details->>'intent_id'=i.id::text and a.details->>'assignment_id'=i.assignment_id::text and a.user_id=r.published_by
      where h.doc_kind='page' and h.doc_id='${site.pageId}' and h.status='live' and h.tenant_id='${site.tenantId}'
        and h.site_id='${site.siteId}' and h.locale='${locale}' and h.path='${path}'`);

    const [linked] = z.array(receipt).length(1).parse(stored);

    if (published !== "live") {
      expect(linked).toEqual(published);
    }

    expect(stored).toEqual([
      {
        ...linked,
        title,
        version: latest.id,
        author: actor.id,
        sameSave: true,
      },
    ]);
  }

  return latest;
}

function requestPublish(
  page: Page,
  site: Site,
  headers: Record<string, string>,
  versionId: string,
  versionUpdatedAt: string,
) {
  return page.request.post(publish, {
    headers: { ...headers, ...NO_IDLE_CONNECTION },
    maxRedirects: 0,
    data: {
      siteId: site.siteId,
      locale,
      reach: "listed",
      page: { docId: site.pageId, versionId, versionUpdatedAt },
    },
  });
}

export async function publishInitial(page: Page, site: Site) {
  const confirmed = await page.request.post(`${api}/web-studio/media/answers`, {
    headers: {
      ...(await writeHeaders(page, adminBaseURL)),
      ...NO_IDLE_CONNECTION,
    },
    maxRedirects: 0,
    data: {
      action: "confirm",
      siteId: site.siteId,
      assetId: site.mediaId,
      revision: 0,
      source: "own",
      safety: "no",
      lastDay: null,
    },
  });

  expect(confirmed.status(), await confirmed.text()).toBe(200);
  expect(await confirmed.json()).toMatchObject({
    siteId: site.siteId,
    assetId: site.mediaId,
    state: "allowed",
    reason: "confirmed",
    revision: 1,
  });

  const current = await page.request.get(
    `${api}/pages/${site.pageId}?draft=true&depth=0`,
    { headers: NO_IDLE_CONNECTION, maxRedirects: 0 },
  );

  expect(current.status()).toBe(200);
  const { title } = z.object({ title: z.string() }).parse(await current.json());

  expect(title.startsWith(site.marker)).toBe(true);

  if (title !== site.marker) {
    await openEditor(page, site);
    await saveTitle(page, site, site.marker);
  }

  const latest = expectReceipt(site, site.marker);

  const result = await requestPublish(
    page,
    site,
    await writeHeaders(page, adminBaseURL),
    latest.id,
    latest.savedAt,
  );

  expect(result.status(), await result.text()).toBe(200);
  expectReceipt(site, site.marker, receipt.parse(await result.json()));
}

export async function publishDialog(page: Page) {
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Publish page" });
  await dialog.getByRole("radio", { name: /^Listed/ }).click();

  return dialog;
}

export async function confirmPublish(page: Page) {
  const posted = page.waitForResponse(
    (r) => r.url() === publish && r.request().method() === "POST",
  );

  await page.getByRole("button", { name: "Publish now" }).click();

  return await posted;
}

export async function publishFromEditor(page: Page, site: Site, title: string) {
  const dialog = await publishDialog(page);
  const result = await confirmPublish(page);
  expect(result.status()).toBe(200);
  await expect(dialog).toHaveCount(0);
  const latest = expectReceipt(site, title, "live");

  expect(result.request().postDataJSON()).toMatchObject({
    siteId: site.siteId,
    page: { docId: site.pageId, versionId: latest.id },
    reach: "listed",
  });
}

function expectVisitorArticle(
  answer: Awaited<ReturnType<typeof rawGet>>,
  site: Site,
  title: string,
  absent: string[],
) {
  expect(answer.status, site.host).toBe(200);
  expect(answer.headers.location).toBeUndefined();
  expect(answer.headers["content-type"]).toContain("text/html");
  const article = /<article\b[^>]*>[\s\S]*?<\/article>/.exec(answer.body)?.[0];
  expect(article, `No public article on ${site.host}`).toBeDefined();
  expect(article).toContain(`>${title}</h1>`);
  expect(article).toContain(`alt="${site.marker}"`);
  expect(article).toContain(`src="/api/media/${site.mediaId}?`);
  expect(answer.body).toContain(`<title>${title}`);

  const foreign = Object.values(CMS_SCOPE.sites).filter(
    (other) => other.siteId !== site.siteId,
  );

  for (const marker of [
    ...absent,
    ...foreign.flatMap((other) => [other.marker, other.mediaId]),
  ]) {
    expect(
      answer.body.includes(marker),
      `${site.host} revealed ${marker}`,
    ).toBe(false);
  }

  return article;
}

export async function expectVisitorSees(
  site: Site,
  title: string,
  absent: string[] = [],
) {
  const streamed = await rawGet(site.host, path);
  const article = expectVisitorArticle(streamed, site, title, absent);

  const complete = await rawGet(site.host, path, {
    "User-Agent": "Twitterbot/1.0",
  });

  expect(expectVisitorArticle(complete, site, title, absent)).toBe(article);
  const nextFlightChunks = /<script>self\.__next_f\.push\([\s\S]*?<\/script>/g;

  return lateInPlace(complete.body.replaceAll(nextFlightChunks, ""));
}

const headRows = z.array(z.json());

export function siteHeads(site: Site) {
  return headRows.parse(
    queryJson(
      `select coalesce(json_agg(h order by h.id),'[]') from public.site_release_heads h where h.site_id='${site.siteId}'`,
    ),
  );
}

const storedDocument = z.object({
  drafts: z.array(z.json()).nonempty(),
  intents: z.array(z.guid()).nullable(),
  releases: z.array(z.guid()).nullable(),
  heads: z.array(z.json()).nullable(),
});

export function storedState(site: Site) {
  return storedDocument.parse(
    queryJson(`select json_build_object(
    'drafts',(select json_agg(v order by v.id) from cms._pages_v v where parent_id='${site.pageId}'),
    'intents',(select json_agg(i.id order by i.id) from public.publish_intents i where page_doc_id='${site.pageId}'),
    'releases',(select json_agg(r.id order by r.id) from public.site_releases r where doc_id='${site.pageId}'),
    'heads',(select json_agg(h order by h.id) from public.site_release_heads h where doc_id='${site.pageId}')
  )`),
  );
}

async function refusal(response: APIResponse, site: Site, status: number) {
  expect(response.status()).toBe(status);
  const headers = response.headers();
  expect(headers.location).toBeUndefined();
  expect(headers["content-type"]).toContain("application/json");
  const body = await response.text();

  for (const forbidden of [
    site.marker,
    site.tenantId,
    site.siteId,
    site.pageId,
    site.menuId,
    site.mediaId,
  ]) {
    expect(body).not.toContain(forbidden);
  }

  const values = Object.entries(headers).filter(
    ([name]) => !["date", "x-request-id"].includes(name),
  );

  return {
    status: response.status(),
    headers: Object.fromEntries(values),
    body,
  };
}

function publishRefusal(
  headers: Record<string, string>,
  attemptSiteId: string,
) {
  const selected = headers["x-asym-web-studio-site"];

  if (!selected) {
    return { status: 403, absentSiteId: randomUUID() };
  }

  return selected === attemptSiteId
    ? { status: 404, absentSiteId: attemptSiteId }
    : { status: 409, absentSiteId: randomUUID() };
}

async function expectPublishMatchesAbsent(
  other: Page,
  forbiddenSite: Site,
  attemptSiteId: string,
  attemptPageId: string,
  attemptVersionId: string,
  attemptSavedAt: string,
  headers: Record<string, string>,
) {
  const { status, absentSiteId } = publishRefusal(headers, attemptSiteId);

  const foreign = await requestPublish(
    other,
    { ...forbiddenSite, siteId: attemptSiteId, pageId: attemptPageId },
    headers,
    attemptVersionId,
    attemptSavedAt,
  );

  const absent = await requestPublish(
    other,
    { ...forbiddenSite, siteId: absentSiteId, pageId: randomUUID() },
    headers,
    randomUUID(),
    ABSENT_SAVED_AT,
  );

  expect(
    foreign.headers()["x-asym-web-studio-refusal"] === "site_mismatch",
  ).toBe(status === 409);

  expect(await refusal(foreign, forbiddenSite, status)).toEqual(
    await refusal(absent, forbiddenSite, status),
  );
}

export async function expectSameAbsence(
  owner: Page,
  other: Page,
  site: Site,
  title: string,
  options: { donor?: boolean; ownSite?: Site } = {},
) {
  const { donor = false, ownSite } = options;
  const before = storedState(site);
  const beforeOwn = ownSite ? storedState(ownSite) : null;
  const missing = randomUUID();

  for (const [collection, id] of [
    ["pages", site.pageId],
    ["media", site.mediaId],
  ] as const) {
    const open = (page: Page, docId: string) =>
      page.request.get(`${api}/${collection}/${docId}?draft=true&depth=0`, {
        headers: NO_IDLE_CONNECTION,
        maxRedirects: 0,
      });

    const own = await open(owner, id);
    expect(own.status()).toBe(200);
    expect(await own.json()).toMatchObject({ id, tenant: site.tenantId });
    const status = donor ? 403 : 404;
    expect(await refusal(await open(other, id), site, status)).toEqual(
      await refusal(await open(other, missing), site, status),
    );
  }

  const ownMenu = await readPlacements(owner, site);
  expect(ownMenu.status()).toBe(200);
  expect(
    placements.parse(await ownMenu.json()).menus.map((menu) => menu.id),
  ).toContain(site.menuId);

  const outside = donor ? 403 : 409;
  const absent = { siteId: missing, pageId: missing };
  expect(
    await refusal(
      await readPlacements(other, site, site.menuId),
      site,
      outside,
    ),
  ).toEqual(
    await refusal(await readPlacements(other, absent, missing), site, outside),
  );

  if (ownSite) {
    expect(
      await refusal(
        await readPlacements(other, ownSite, site.menuId),
        site,
        404,
      ),
    ).toEqual(
      await refusal(await readPlacements(other, ownSite, missing), site, 404),
    );
  }

  const search = (summary: string) =>
    new URLSearchParams({
      draft: "true",
      depth: "0",
      "where[summary][equals]": summary,
    });

  await expectScopeList(owner.request, "pages", search(site.marker), [
    { id: site.pageId, site: site.siteId, tenant: site.tenantId },
  ]);

  const searchOutside = (summary: string) =>
    donor
      ? other.request.get(`${api}/pages?${search(summary)}`, {
          headers: NO_IDLE_CONNECTION,
          maxRedirects: 0,
        })
      : expectScopeList(other.request, "pages", search(summary), []);

  const searched = await refusal(
    await searchOutside(site.marker),
    site,
    donor ? 403 : 200,
  );

  expect(searched).toEqual(
    await refusal(await searchOutside(missing), site, donor ? 403 : 200),
  );

  const latest = expectReceipt(site, title);

  const headers = donor
    ? { origin: adminBaseURL }
    : await writeHeaders(other, adminBaseURL);

  await expectPublishMatchesAbsent(
    other,
    site,
    site.siteId,
    site.pageId,
    latest.id,
    latest.savedAt,
    headers,
  );

  if (ownSite) {
    await expectPublishMatchesAbsent(
      other,
      site,
      ownSite.siteId,
      site.pageId,
      latest.id,
      latest.savedAt,
      headers,
    );

    const ownLatest = readLatestVersion(ownSite);

    await expectPublishMatchesAbsent(
      other,
      site,
      site.siteId,
      ownSite.pageId,
      ownLatest.id,
      ownLatest.savedAt,
      headers,
    );
  }

  expect(storedState(site)).toEqual(before);

  if (ownSite && beforeOwn) {
    expect(storedState(ownSite)).toEqual(beforeOwn);
  }
}

export async function expectPreviewClosed(
  owner: Page,
  other: Page,
  site: Site,
  unpublished: string,
) {
  const ownerTab = await owner.context().newPage();

  try {
    const own = await ownerTab.goto(
      `${adminBaseURL}/web-studio/preview/pages/${site.pageId}`,
    );

    expect(own?.status()).toBe(200);
    expect(own?.headers()["cache-control"]).toContain("no-store");
    await expect(
      ownerTab.getByText(unpublished, { exact: true }).first(),
    ).toBeVisible();
  } finally {
    await ownerTab.close();
  }

  const visit = async (id: string) => {
    const previewPath = `/web-studio/preview/pages/${id}`;
    const response = await other.goto(`${adminBaseURL}${previewPath}`);
    const status = response?.status();
    const rawBody = (await response?.text()) ?? "";
    expect(new URL(other.url()).pathname).toBe(previewPath);
    await expect(
      other.getByRole("heading", { name: "This page isn’t here" }),
    ).toBeVisible();
    const rendered = await other.content();

    for (const text of [rawBody, rendered]) {
      for (const forbidden of [unpublished, site.marker, site.siteId]) {
        expect(text).not.toContain(forbidden);
      }
    }

    return status;
  };

  const foreignStatus = await visit(site.pageId);
  const missingStatus = await visit(randomUUID());
  expect([200, 404]).toContain(foreignStatus);
  expect(foreignStatus).toBe(missingStatus);
}

export async function expectWrongWebsite(
  page: Page,
  source: Site,
  target: Site,
) {
  expect(source.tenantId).toBe(target.tenantId);
  expect(source.siteId).not.toBe(target.siteId);
  const before = [storedState(source), storedState(target)];
  const headers = await writeHeaders(page, adminBaseURL);
  const sourceLatest = expectReceipt(source, source.marker);
  const targetLatest = expectReceipt(target, target.marker);

  await expectPublishMatchesAbsent(
    page,
    source,
    target.siteId,
    source.pageId,
    sourceLatest.id,
    sourceLatest.savedAt,
    headers,
  );

  await expectPublishMatchesAbsent(
    page,
    target,
    source.siteId,
    target.pageId,
    targetLatest.id,
    targetLatest.savedAt,
    headers,
  );

  expect([storedState(source), storedState(target)]).toEqual(before);
}

export async function expectStaleTabRefused(
  page: Page,
  site: Site,
  staleHeaders: Record<string, string>,
  title: string,
) {
  const before = storedState(site);

  const response = await page.request.patch(
    `${api}/pages/${site.pageId}?autosave=true&depth=0&draft=true`,
    {
      data: { title },
      headers: { ...staleHeaders, ...NO_IDLE_CONNECTION },
      maxRedirects: 0,
    },
  );

  expect(response.headers()["x-asym-web-studio-refusal"]).toBe(
    "scope_mismatch",
  );
  await refusal(response, site, 409);
  expect(storedState(site)).toEqual(before);
}

const preferenceKeys = z.array(z.string().regex(/^[\w-][\w.-]*$/));

export async function expectNoCarryOver(
  page: Page,
  fromSite: Site,
  title: string,
  boundary: "organization" | "website" = "organization",
) {
  const excluded =
    boundary === "organization"
      ? [title, fromSite.marker, fromSite.pageId]
      : [title, fromSite.menuId, fromSite.pageId];

  await expect(page.getByText(title)).toHaveCount(0);

  const card = page.getByRole("region", { name: "Your documents" });
  await expect(card).toBeVisible();

  await expect(
    card
      .getByText("No pinned documents", { exact: true })
      .or(card.getByRole("list", { name: "Pinned documents" }))
      .first(),
  ).toBeVisible();

  const pinnedRendered = await page.content();

  await card.getByRole("tab", { name: "Recently viewed" }).click();

  await expect(
    card
      .getByText("Nothing viewed yet", { exact: true })
      .or(card.getByRole("list", { name: "Recently viewed documents" }))
      .first(),
  ).toBeVisible();

  const recentRendered = await page.content();

  for (const rendered of [pinnedRendered, recentRendered]) {
    for (const forbidden of excluded) {
      expect(rendered).not.toContain(forbidden);
    }
  }

  const storedKeys = preferenceKeys.parse(
    queryJson(
      "select coalesce(json_agg(distinct key),'[]') from cms.payload_preferences where key not like 'ws-activity.%'",
    ),
  );

  for (const key of new Set([
    "pinned-documents",
    "recently-viewed",
    ...storedKeys,
  ])) {
    const preference = await page.request.get(
      `${api}/payload-preferences/${key}`,
      { headers: NO_IDLE_CONNECTION, maxRedirects: 0 },
    );

    expect(preference.status(), key).toBe(200);
    const text = await preference.text();

    for (const forbidden of excluded) {
      expect(text, key).not.toContain(forbidden);
    }
  }

  const browserStorage = JSON.stringify(
    await page.evaluate(() => [
      Object.entries(localStorage),
      Object.entries(sessionStorage),
    ]),
  );

  expect(browserStorage).not.toContain(title);
  expect(browserStorage).not.toContain(fromSite.pageId);
  expect(browserStorage).not.toContain(fromSite.menuId);
}

export async function expectStalePublish(
  page: Page,
  site: Site,
  opened: { id: string; savedAt: string },
  newTitle: string,
) {
  const dialog = await publishDialog(page);
  const concurrent = await page.context().newPage();

  try {
    await openDraft(concurrent, site);
    await takeOverEditing(concurrent, "page");
    await saveTitle(concurrent, site, newTitle);
    expectReceipt(site, newTitle);
    await comeBackTo(page);
    await expect(
      page.getByRole("group", {
        name: "You’re editing this page in another tab.",
        includeHidden: true,
      }),
    ).toBeVisible();
  } finally {
    await concurrent.close({ runBeforeUnload: true });
  }

  await expect.poll(() => documentLocks("pages", site.pageId)).toBe(0);
  await expect(
    dialog.getByText("A newer version was saved", { exact: true }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Publish now" }),
  ).toBeDisabled();

  const before = storedState(site);

  const conflict = await requestPublish(
    page,
    site,
    await writeHeaders(page, adminBaseURL),
    opened.id,
    opened.savedAt,
  );

  expect(conflict.status()).toBe(409);
  expect(await conflict.json()).toMatchObject({
    error:
      "This page changed since you opened it. Reload the latest draft before publishing.",
  });
  expect(storedState(site)).toEqual(before);
}

async function expectOnlyHarborLightOffered(page: Page, site: Site) {
  await expect(page).toHaveURL(/\/web-studio\/organization\?next=/);

  const options = page.getByRole("main").getByRole("button", {
    name: /^Open /,
  });

  await expect(options).toHaveCount(1);
  await expect(options).toHaveAccessibleName("Open Harbor Light Mission");
  await expect(page.getByText(site.marker)).toHaveCount(0);
}

export async function revokeForSave(page: Page, site: Site) {
  await expect(
    page.getByRole("button", { name: "Publish", exact: true }),
  ).toBeVisible();

  const { assignment, tenant } = await webStudioScope(page);
  const row = z.uuid().parse(assignment);
  expect(tenant).toBe(site.tenantId);

  const opened = await page.request.get(
    `${api}/pages/${site.pageId}?draft=true&depth=0`,
    { headers: NO_IDLE_CONNECTION, maxRedirects: 0 },
  );

  expect(opened.status()).toBe(200);

  const { updatedAt } = z
    .object({
      id: z.literal(site.pageId),
      site: z.literal(site.siteId),
      tenant: z.literal(site.tenantId),
      updatedAt: z.string(),
    })
    .parse(await opened.json());

  const latest = readLatestVersion(site);

  const headers = {
    ...(await writeHeaders(page, adminBaseURL)),
    "x-asym-web-studio-loaded-at": updatedAt,
  };

  const title = `${site.marker} refused ${randomUUID()}`;

  const save = (id: string) =>
    page.request.patch(`${api}/pages/${id}?autosave=true&depth=0&draft=true`, {
      data: { title },
      headers: { ...headers, ...NO_IDLE_CONNECTION },
      maxRedirects: 0,
    });

  const before = storedState(site);

  const change = (active: boolean) =>
    executeSql(`
    do $assignment$ begin
      update authz.memberships set is_active=${active},revoked_at=${active ? "null" : "now()"}
      where id='${row}' and tenant_id='${site.tenantId}' and user_id='${people.both.id}'
        and role='staff' and is_active=${!active};
      if not found then raise exception 'Expected the dual editor assignment'; end if;
    end $assignment$;
  `);

  scopeSites();
  change(false);

  try {
    const refused = await save(site.pageId);
    expect(refused.headers()["x-asym-web-studio-refusal"]).toBe("no_selection");

    expect(await refusal(refused, site, 403)).toEqual(
      await refusal(await save(randomUUID()), site, 403),
    );

    const publishRefused = await requestPublish(
      page,
      site,
      headers,
      latest.id,
      latest.savedAt,
    );

    expect(publishRefused.headers()["x-asym-web-studio-refusal"]).toBe(
      "no_selection",
    );
    await refusal(publishRefused, site, 403);

    const readRefused = await page.request.get(
      `${api}/pages/${site.pageId}?draft=true&depth=0`,
      { headers: { ...headers, ...NO_IDLE_CONNECTION }, maxRedirects: 0 },
    );

    expect(readRefused.headers()["x-asym-web-studio-refusal"]).toBe(
      "no_selection",
    );
    await refusal(readRefused, site, 403);

    const reopened = await page.context().newPage();

    try {
      await reopened.goto(
        `${adminBaseURL}/web-studio/collections/pages/${site.pageId}`,
      );
      await expectOnlyHarborLightOffered(reopened, site);
    } finally {
      await reopened.close();
    }

    await expectOnlyHarborLightOffered(page, site);

    expect(storedState(site)).toEqual(before);
  } finally {
    try {
      await page.close();
    } finally {
      change(true);
    }
  }
}
