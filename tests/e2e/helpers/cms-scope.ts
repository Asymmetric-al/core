import { randomUUID } from "node:crypto";

import { errors, expect, test } from "@playwright/test";
import type { APIResponse, Page } from "@playwright/test";
import { z } from "zod";

import { CMS_SCOPE } from "../../../scripts/cms/lib/local-data.mjs";
import { executeSql, queryJson } from "../../../scripts/cms/lib/postgres.mjs";
import { readScopeSites } from "../../../scripts/cms/lib/scope-sites.mjs";
import { isLoopbackDatabaseUrl } from "../../../packages/env/src/database-url.mjs";
import { requireDisposableDatabase } from "../../../scripts/lib/environment-marker.mjs";
import { adminBaseURL, donorBaseURL } from "../base-urls";
import { waitForEditableField } from "./auth-mail";
import { localLogin } from "./cms-local-login";
import { rawGet } from "./public-release";
import {
  chooseNamedOrganization,
  webStudioScope,
  writeHeaders,
} from "./web-studio";

const api = `${adminBaseURL}/web-studio/api`;
const publish = `${api}/web-studio/publish`;
const { people, locale, slug } = CMS_SCOPE;
const path = `/${slug}`;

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

export async function chooseStudio(page: Page, name: string) {
  await page.goto(`${adminBaseURL}/web-studio/organization?next=%2Fweb-studio`);
  await chooseNamedOrganization(page, name);
  await page.waitForURL((url) => url.pathname === "/web-studio");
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

  await expect(
    page.getByTestId("web-studio-native-shell").filter({ visible: true }),
  ).toBeVisible();
}

const list = z.object({
  docs: z.array(
    z.object({ id: z.guid(), tenant: z.guid(), site: z.guid().optional() }),
  ),
  totalDocs: z.number(),
});

export async function expectOnlyScope(page: Page, sites: [Site, ...Site[]]) {
  const { tenantId } = sites[0];
  const allSites = Object.values(scopeSites());
  expect((await webStudioScope(page)).tenant).toBe(tenantId);

  for (const [collection, key] of [
    ["pages", "pageId"],
    ["navigation", "menuId"],
    ["media", "mediaId"],
    ["site-presentations", "siteId"],
  ] as const) {
    const params = new URLSearchParams({
      depth: "0",
      draft: "true",
      limit: "20",
    });

    params.set("where[id][in]", allSites.map((site) => site[key]).join(","));

    const response = await page.request.get(`${api}/${collection}?${params}`, {
      maxRedirects: 0,
    });

    expect(response.status()).toBe(200);
    const result = list.parse(await response.json());
    expect(result.totalDocs, collection).toBe(sites.length);

    expect(result.docs, collection).toEqual(
      expect.arrayContaining(
        sites.map((site) => ({
          id: site[key],
          tenant: tenantId,
          site: key === "pageId" || key === "menuId" ? site.siteId : undefined,
        })),
      ),
    );
    expect(result.docs).toHaveLength(sites.length);
  }

  for (const site of sites) {
    const params = new URLSearchParams({
      depth: "0",
      draft: "true",
      "where[slug][equals]": slug,
      "where[site][equals]": site.siteId,
    });

    const response = await page.request.get(`${api}/pages?${params}`, {
      maxRedirects: 0,
    });

    expect(response.status()).toBe(200);
    expect(list.parse(await response.json())).toEqual({
      docs: [{ id: site.pageId, site: site.siteId, tenant: tenantId }],
      totalDocs: 1,
    });
  }
}

export async function openEditor(page: Page, site: Site) {
  const url = `${adminBaseURL}/web-studio/collections/pages/${site.pageId}`;
  const title = page.getByRole("textbox", { name: /^Title/ });
  expect((await page.goto(url))?.status()).toBe(200);
  await expect(title).toHaveValue(new RegExp(site.marker));

  try {
    await title.and(page.locator(":enabled")).waitFor({ timeout: 30_000 });
  } catch (error) {
    const loading = page.getByText("Loading...", { exact: true }).first();

    if (
      !(error instanceof errors.TimeoutError) ||
      !(await title.isDisabled()) ||
      !(await loading.isVisible())
    ) {
      throw error;
    }

    test.info().annotations.push({
      type: "reload",
      description: `The unedited ${site.marker} form stayed on Loading...`,
    });

    expect((await page.reload())?.status()).toBe(200);
    await expect(title).toHaveValue(new RegExp(site.marker));
  }

  await expect(page).toHaveURL(url);
  await expect(title).toBeEditable();
  expect((await webStudioScope(page)).tenant).toBe(site.tenantId);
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

export function expectReceipt(
  site: Site,
  title: string,
  published?: Receipt | "live",
) {
  const version = z.object({
    id: z.guid(),
    title: z.string(),
    savedAt: z.string(),
  });

  const [latest] = z
    .array(version)
    .length(1)
    .parse(
      queryJson(`
    select json_agg(json_build_object('id',id,'title',version_title,'savedAt',version_updated_at))
    from cms._pages_v where parent_id='${site.pageId}' and latest
      and version_site_id='${site.siteId}' and version_tenant='${site.tenantId}'
      and version_slug='${slug}'`),
    );

  expect(latest?.title).toBe(title);

  if (!latest) {
    throw new Error("No acknowledged draft");
  }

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
      join cms._pages_v v on v.id=r.doc_version_id and v.parent_id=h.doc_id
      join public.audit_logs a on a.tenant_id=h.tenant_id and a.action='site_release.published'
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
    headers,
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
  const current = await page.request.get(
    `${api}/pages/${site.pageId}?draft=true&depth=0`,
    { maxRedirects: 0 },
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

  return complete.body.replaceAll(nextFlightChunks, "");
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
  expect(body).not.toContain(site.marker);
  expect(body).not.toContain(site.pageId);
  expect(body).not.toContain(site.tenantId);

  const values = Object.entries(headers).filter(
    ([name]) => !["date", "x-request-id"].includes(name),
  );

  return {
    status: response.status(),
    headers: Object.fromEntries(values),
    body,
  };
}

async function expectPublishRefused(
  other: Page,
  site: Site,
  title: string,
  siteId: string,
  donor: boolean,
) {
  const latest = expectReceipt(site, title);

  const headers = donor
    ? { origin: adminBaseURL }
    : await writeHeaders(other, adminBaseURL);

  const attempt = (pageId: string) =>
    requestPublish(
      other,
      { ...site, siteId, pageId },
      headers,
      latest.id,
      latest.savedAt,
    );

  expect(
    await refusal(await attempt(site.pageId), site, donor ? 403 : 404),
  ).toEqual(
    await refusal(await attempt(randomUUID()), site, donor ? 403 : 404),
  );
}

export async function expectSameAbsence(
  owner: Page,
  other: Page,
  site: Site,
  title: string,
  donor = false,
) {
  const before = storedState(site);
  const missing = randomUUID();

  for (const [collection, id] of [
    ["pages", site.pageId],
    ["navigation", site.menuId],
    ["media", site.mediaId],
  ] as const) {
    const open = (page: Page, docId: string) =>
      page.request.get(`${api}/${collection}/${docId}?draft=true&depth=0`, {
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

  const search = (page: Page, summary: string) =>
    page.request.get(
      `${api}/pages?draft=true&depth=0&where[summary][equals]=${summary}`,
      { maxRedirects: 0 },
    );

  const found = await search(owner, site.marker);
  expect(found.status()).toBe(200);
  expect(list.parse(await found.json()).docs.map((doc) => doc.id)).toEqual([
    site.pageId,
  ]);

  const searched = await refusal(
    await search(other, site.marker),
    site,
    donor ? 403 : 200,
  );

  expect(searched).toEqual(
    await refusal(await search(other, missing), site, donor ? 403 : 200),
  );

  if (!donor) {
    expect(list.parse(JSON.parse(searched.body))).toEqual({
      docs: [],
      totalDocs: 0,
    });
  }

  await expectPublishRefused(other, site, title, site.siteId, donor);
  expect(storedState(site)).toEqual(before);
}

export async function expectWrongWebsite(
  page: Page,
  source: Site,
  target: Site,
) {
  expect(source.tenantId).toBe(target.tenantId);
  expect(source.siteId).not.toBe(target.siteId);
  const before = [storedState(source), storedState(target)];
  await expectPublishRefused(page, source, source.marker, target.siteId, false);
  expect([storedState(source), storedState(target)]).toEqual(before);
}

export async function expectStalePublish(
  page: Page,
  site: Site,
  newTitle: string,
) {
  const dialog = await publishDialog(page);
  const concurrent = await page.context().newPage();

  try {
    await openEditor(concurrent, site);
    await saveTitle(concurrent, site, newTitle);
    expectReceipt(site, newTitle);
  } finally {
    await concurrent.close();
  }

  const before = storedState(site);
  const conflict = await confirmPublish(page);
  expect(conflict.status()).toBe(409);

  const message =
    "This page changed since you opened it. Reload the latest draft before publishing.";

  expect(await conflict.json()).toMatchObject({ error: message });
  await expect(dialog.getByText(message, { exact: true })).toBeVisible();
  expect(storedState(site)).toEqual(before);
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
    { maxRedirects: 0 },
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

  const headers = {
    ...(await writeHeaders(page, adminBaseURL)),
    "x-asym-web-studio-loaded-at": updatedAt,
  };

  const title = `${site.marker} refused ${randomUUID()}`;

  const save = (id: string) =>
    page.request.patch(`${api}/pages/${id}?autosave=true&depth=0&draft=true`, {
      data: { title },
      headers,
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

    await page.goto(
      `${adminBaseURL}/web-studio/collections/pages/${site.pageId}`,
    );
    await expect(page).toHaveURL(/\/web-studio\/organization\?next=/);

    const options = page.getByRole("main").getByRole("button", {
      name: /^Open /,
    });

    await expect(options).toHaveCount(1);
    await expect(options).toHaveAccessibleName("Open Harbor Light Mission");
    await expect(page.getByText(site.marker)).toHaveCount(0);

    expect(storedState(site)).toEqual(before);
  } finally {
    try {
      await page.close();
    } finally {
      change(true);
    }
  }
}
