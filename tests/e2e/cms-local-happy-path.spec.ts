import { pageVideo, prose } from "../fixtures/existing-page-text";
import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type {
  APIRequestContext,
  Browser,
  Dialog,
  Locator,
  Page,
  TestInfo,
  Request,
} from "@playwright/test";
import { Client } from "pg";
import { isLoopbackDatabaseUrl } from "../../packages/env/src/database-url.mjs";
import sharp from "sharp";
import { z } from "zod";

import { adminBaseURL, donorBaseURL } from "./base-urls";
import { waitForHydratedControl } from "./helpers/auth-mail";
import { releaseOrigin } from "./helpers/public-release";
import type { JsonBodyObject } from "../../apps/admin/lib/value-guards";
import { budgetLimit } from "../../packages/lib/cms/capacity-profile";
import { requireValue } from "./helpers/require-value";
import {
  documentTurns,
  newestPageTitle,
  storedMenus,
} from "./helpers/web-studio-records";
import { localLogin } from "./helpers/cms-local-login";
import { pairedMenuJourney } from "./helpers/cms-menu-release";
import {
  createDraftPage,
  deleteDocument,
  NO_IDLE_CONNECTION,
  restTitles,
  siteOf,
  writeHeaders,
} from "./helpers/web-studio";
import { editingAnswer, takeOverEditing } from "./helpers/web-studio-editing";
import { textMatchesPayloadDbFailure } from "./lib/payload-db-failure";

const tenantHeaders = {
  "x-forwarded-host": "localhost:3000",
};

const COLD_ROUTE_LIMIT_MS = 240_000;

const payloadIdSchema = z.union([z.string(), z.number()]);

const payloadListResponseSchema = z.object({
  docs: z.array(z.looseObject({ id: payloadIdSchema })).optional(),
});

const createdDocResponseSchema = z.object({
  doc: z.object({ id: payloadIdSchema }),
});

const createdPostResponseSchema = z.object({
  post: z
    .object({
      id: z.string(),
      review_state: z.string().nullable().optional(),
    })
    .optional(),
});

const docsArrayResponseSchema = z.object({
  docs: z.array(z.unknown()),
});

const createdTemplatePageSchema = z.object({
  collectionSlug: z.string(),
  id: z.string(),
});

const registeredMediaSchema = z.object({
  id: z.string(),
});

const uploadStatusSchema = z.object({
  uploads: z.array(
    z.looseObject({ operationId: z.string().nullable(), next: z.string() }),
  ),
});

const reactionResultSchema = z.object({
  success: z.boolean(),
  applied: z.boolean(),
});

type DocWithId = {
  id: string | number;
};

type CollectionRouteExpectation =
  | {
      href: string;
      text: string;
      textbox?: never;
    }
  | {
      href: string;
      text?: never;
      textbox: {
        name: RegExp;
        value: string;
      };
    };

function pictureDatabase() {
  const connectionString =
    process.env.E2E_AUTH_MAIL_DB_URL || process.env.PAYLOAD_DATABASE_URI;

  if (!connectionString || !isLoopbackDatabaseUrl(connectionString)) {
    throw new Error("A local picture fixture is required");
  }

  return new Client({ connectionString });
}

async function expectNoPayloadFailure(page: Page) {
  const bodyText =
    (await page
      .locator("body")
      .textContent()
      .catch(() => "")) ?? "";

  expect(textMatchesPayloadDbFailure(bodyText)).toBe(false);
}

// D-18 (AL-2677, 3bd91aa9f; fix check G7): sign in through the login form
// with the seeded login rather than the Demo Access button. On a production
// build of the local stack the login page offered no Demo Access button (the
// run of 21 November 2026 timed out waiting for it); the form works on every
// build. Both the local run and the three-app CI job use the published seed
// in scripts/cms/lib/local-data.mjs unless the environment supplies a login.
async function signInToStudio(
  page: Page,
  next = "/web-studio",
  { email, password } = localLogin(),
) {
  await page.goto(`${adminBaseURL}/login?next=${encodeURIComponent(next)}`);
  const emailInput = page.getByRole("textbox", { name: "Email" });
  await waitForHydratedControl(emailInput);
  await emailInput.fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(new RegExp(next.replaceAll("/", "\\/")));
  await expect(
    page.getByTestId("web-studio-native-shell").filter({ visible: true }),
  ).toBeVisible();
  await expectNoPayloadFailure(page);
}

const UPLOAD_ADDRESSES = [
  "/api/cms/media/start",
  "/api/cms/media/finalize",
  "/web-studio/api/web-studio/media/register",
];

async function readUploadStatus(page: Page) {
  const answer = await page.request.get(
    `${adminBaseURL}/api/cms/media/status`,
    {
      headers: {
        ...(await writeHeaders(page, adminBaseURL)),
        ...NO_IDLE_CONNECTION,
      },
      timeout: COLD_ROUTE_LIMIT_MS,
    },
  );

  const text = await answer.text();
  expect(answer.ok(), text).toBe(true);

  return text;
}

async function stopUnfinishedUploads(page: Page) {
  const { uploads } = uploadStatusSchema.parse(
    JSON.parse(await readUploadStatus(page)),
  );

  const headers = {
    ...(await writeHeaders(page, adminBaseURL)),
    ...NO_IDLE_CONNECTION,
  };

  for (const { operationId, next } of uploads) {
    if (operationId === null || next === "library" || next === "none") {
      continue;
    }

    const stopped = await page.request.post(
      `${adminBaseURL}/api/cms/media/abandon`,
      { headers, data: { operationId }, timeout: COLD_ROUTE_LIMIT_MS },
    );

    expect(stopped.ok(), await stopped.text()).toBe(true);
  }
}

async function beginUpload(
  page: Page,
  image: { name: string; mimeType: string; buffer: Buffer },
  alt: string,
) {
  const control = page.getByRole("button", { name: /^Upload image/ });
  const dialog = page.getByRole("dialog", { name: "Upload image" });
  const another = dialog.getByRole("button", { name: "Upload another image" });

  await waitForHydratedControl(control);
  await control.click();
  await expect(async () => {
    if (await another.isVisible()) {
      await another.click();
    }

    await dialog
      .getByLabel("Image file")
      .setInputFiles(image, { timeout: 5000 });
  }).toPass({ timeout: 120_000 });
  await dialog.getByLabel("Alt text").fill(alt);
  await dialog
    .getByRole("button", { name: "Upload", exact: true })
    .press("Enter");

  return dialog;
}

async function uploadSky(page: Page, alt: string) {
  const buffer = await sharp({
    create: { width: 1024, height: 576, channels: 3, background: "#426495" },
  })
    .png()
    .toBuffer();

  const registered = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname ===
        "/web-studio/api/web-studio/media/register" &&
      response.request().method() === "POST",
  );

  const upload = await beginUpload(
    page,
    { name: "sky.png", mimeType: "image/png", buffer },
    alt,
  );

  const receipt = await registered;
  expect(receipt.status()).toBe(200);
  const { id } = registeredMediaSchema.parse(await receipt.json());
  await expect(upload).toHaveCount(0);

  return id;
}

async function expectRetiredPublicCms404(
  request: APIRequestContext,
  label: string,
) {
  const retiredPaths = [
    "/api/cms/public/pages/local-cms-home",
    "/api/cms/public/navigation",
    "/api/cms/public/updates?limit=5",
    "/api/cms/public/project-pages/local-project",
    "/api/cms/public/missionary-pages/11111111-1111-1111-1111-111111111111",
  ];

  for (const method of ["GET", "HEAD"] as const) {
    for (const path of retiredPaths) {
      const response = await request.fetch(`${adminBaseURL}${path}`, {
        method,
        headers: tenantHeaders,
        maxRedirects: 0,
      });

      expect(response.status(), `${label} ${method} ${path}`).toBe(404);
      expect(
        response.headers().location,
        `${label} ${method} ${path} location`,
      ).toBeUndefined();
      expect(
        response.headers()["content-type"] ?? "",
        `${label} ${method} ${path} content-type`,
      ).not.toMatch(/\bapplication\/json\b/i);

      if (method === "GET") {
        const body = await response.text();
        expect(() => {
          JSON.parse(body);
        }, `${label} ${method} ${path} not JSON`).toThrow(SyntaxError);

        for (const forbidden of [
          "Local CMS Home",
          "Published local CMS home content.",
          "Main Navigation",
          "Local Ministry Update",
          "Local Project",
          "Local Missionary Giving",
          "give-hope-demo",
        ]) {
          expect(body, `${label} ${method} ${path} body`).not.toContain(
            forbidden,
          );
        }
      }
    }
  }
}

async function findPayloadDoc(
  request: APIRequestContext,
  collection: string,
  field: string,
  value: string,
): Promise<DocWithId> {
  const params = new URLSearchParams({
    depth: "0",
    draft: "true",
    limit: "1",
  });

  params.set(`where[${field}][equals]`, value);

  const response = await request.get(
    `${adminBaseURL}/web-studio/api/${collection}?${params.toString()}`,
    { headers: NO_IDLE_CONNECTION },
  );

  expect(response.ok()).toBe(true);

  const body = payloadListResponseSchema.parse(await response.json());
  const firstDoc = body.docs?.[0];

  if (!firstDoc) {
    throw new Error(
      `Expected Payload doc in ${collection} where ${field}=${value}.`,
    );
  }

  return firstDoc;
}

async function approveSubmittedPostIfNeeded(
  browser: Browser,
  postId: string,
  reviewState: string | null,
) {
  if (reviewState !== "submitted") {
    return;
  }

  const reviewer = await browser.newPage();

  try {
    await signInToStudio(reviewer, "/web-studio", localLogin("reviewer"));

    const approved = await reviewer.request.post(
      `${adminBaseURL}/api/admin/posts/${postId}/review`,
      {
        headers: {
          ...(await writeHeaders(reviewer, adminBaseURL)),
          ...NO_IDLE_CONNECTION,
        },
        data: { decision: "approve", version: 1 },
      },
    );

    expect(
      approved.status(),
      "a second staff member approves the submitted update",
    ).toBe(200);
  } finally {
    await reviewer.close();
  }
}

async function expandMediaComboboxIfNeeded(
  page: Page,
  collection: string,
  combobox: Locator,
) {
  if (collection !== "media" || (await combobox.isVisible())) {
    return;
  }

  const toggle = page
    .locator('[id$="layout-row-0"] button[aria-expanded="false"]')
    .first();

  if (await toggle.isVisible()) {
    await toggle.click();
  }
}

async function verifyCollectionRouteExpectation(
  page: Page,
  route: CollectionRouteExpectation,
) {
  if (route.text === undefined) {
    await expect(
      page.getByRole("textbox", { name: route.textbox.name }),
    ).toHaveValue(route.textbox.value);

    return;
  }

  await expect(
    page
      .getByText(route.text, { exact: true })
      .filter({ visible: true })
      .first(),
  ).toBeVisible();
}

const dialogType = (dialog: Dialog) => dialog.type();

const editorBadge = (page: Page) =>
  page.locator("header h1 + span").filter({ visible: true });

function isSaveOf(request: Request, id: string) {
  return (
    request.method() === "PATCH" &&
    new URL(request.url()).pathname === `/web-studio/api/pages/${id}`
  );
}

async function checkArticlePublication({
  browser,
  info,
  title,
  summary,
  slug,
  originalSlug,
  copy,
  publish,
}: {
  browser: Browser;
  info: TestInfo;
  title: string;
  summary: string;
  slug: string;
  originalSlug: string;
  copy: { articleDate: string };
  publish: () => Promise<void>;
}) {
  if (process.env.PUBLIC_RELEASES_ENABLED !== "true") {
    await publish();

    return;
  }

  const context = await browser.newContext();
  const visitor = await context.newPage();
  const origin = new URL(donorBaseURL);
  origin.hostname = "give-hope-demo.localhost";

  try {
    const before = await visitor.goto(new URL(slug, origin).href);
    expect(before?.status()).toBe(404);
    await visitor.goto(new URL(originalSlug, origin).href);
    await expect(
      visitor.getByRole("heading", { name: "Our schools" }),
    ).toBeVisible();
    await publish();

    for (const width of [390, 1440]) {
      await visitor.setViewportSize({ width, height: 940 });
      const response = await visitor.goto(new URL(slug, origin).href);
      expect(response?.status()).toBe(200);
      const article = visitor.getByRole("article");
      await expect(
        article.getByRole("heading", { name: title, level: 1 }),
      ).toBeVisible();
      await expect(article.getByText(summary)).toBeVisible();
      await expect(article.getByText(/walk to class/)).toBeVisible();
      await expect(article.getByText("Our schools")).toHaveCount(0);
      await expect(article.locator("time")).toHaveAttribute(
        "datetime",
        copy.articleDate,
      );
      await expect(visitor.locator('meta[property="og:type"]')).toHaveAttribute(
        "content",
        "article",
      );
      await expect(
        visitor.locator('meta[property="article:published_time"]'),
      ).toHaveAttribute("content", copy.articleDate);
      await visitor.screenshot({
        path: info.outputPath(`article-public-${width}.png`),
        fullPage: true,
      });

      const scan = await new AxeBuilder({ page: visitor })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
        .analyze();

      expect(scan.violations.map(({ id, impact }) => ({ id, impact }))).toEqual(
        [],
      );
    }

    origin.hostname = "harbor-light-mission.localhost";
    const other = await visitor.goto(new URL(slug, origin).href);
    expect(other?.status()).toBe(404);
    await expect(visitor.getByText(title)).toHaveCount(0);
  } finally {
    await context.close();
  }
}

async function withdrawPublishedPage(
  page: Page,
  edit: string,
  published: boolean,
) {
  if (!published) {
    return;
  }

  await page.goto(edit);

  const withdraw = page.getByRole("button", {
    name: "Withdraw",
    exact: true,
  });

  const dialog = page.getByRole("dialog", {
    name: "Withdraw from the website",
  });

  await withdraw.click();
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Reason", { exact: true }).fill("The outreach ended");
  await dialog.getByRole("button", { name: "Withdraw now" }).click();
  await expect(dialog).toBeHidden();
  await expect(withdraw).toBeHidden();
}

async function checkReservedAddress(
  page: Page,
  id: string,
  path: string,
  title: string,
) {
  const api = `${adminBaseURL}/web-studio/api/web-studio`;
  const siteId = await siteOf(page, adminBaseURL);

  const state = await page.request.get(`${api}/heads`, {
    headers: NO_IDLE_CONNECTION,
    params: { siteId, docKind: "page", docId: id, locale: "en" },
  });

  expect(state.status()).toBe(200);

  const saved = z
    .object({
      latestVersionId: z.guid(),
      latestVersionUpdatedAt: z.string(),
      plannedPath: z.literal(path),
      head: z.object({ releaseId: z.guid() }),
    })
    .parse(await state.json());

  const refused = await page.request.post(`${api}/publish`, {
    headers: {
      ...(await writeHeaders(page, adminBaseURL)),
      ...NO_IDLE_CONNECTION,
    },
    data: {
      siteId,
      locale: "en",
      reach: "listed",
      requestKey: crypto.randomUUID(),
      page: {
        docId: id,
        versionId: saved.latestVersionId,
        versionUpdatedAt: saved.latestVersionUpdatedAt,
      },
      expected: {
        pageReleaseId: saved.head.releaseId,
        navigationReleaseId: null,
      },
    },
  });

  expect(refused.status(), await refused.text()).toBe(409);
  expect(await refused.json()).toMatchObject({
    code: "address_reserved",
    error: `“${path}” is an old address of the page “${title}”. It can't be used again.`,
  });
}

async function expireRefusedPublish(id: string) {
  const db = new Client({ connectionString: process.env.PAYLOAD_DATABASE_URI });
  await db.connect();

  try {
    await db.query(
      "update public.publish_intents set expires_at=now()-interval '1 minute' where page_doc_id=$1 and status='pending'",
      [id],
    );
  } finally {
    await db.end();
  }
}

async function pictureViews(
  page: Page,
  target: Locator,
  info: TestInfo,
  name: string,
) {
  for (const width of [320, 390, 820, 1440]) {
    await page.setViewportSize({ width, height: 980 });
    await expect(target).toBeVisible();
    await expect
      .poll(() =>
        target.evaluate((node) => node.scrollWidth - node.clientWidth),
      )
      .toBeLessThanOrEqual(1);
    await target.screenshot({
      path: info.outputPath(`picture-${name}-${width}.png`),
      animations: "disabled",
    });
  }
}

async function confirmPicture(page: Page, info?: TestInfo) {
  const panel = page.getByRole("region", {
    name: "Where this picture may be shown",
  });

  const start = panel
    .getByRole("button", { name: "Answer the questions" })
    .first();

  await start.press("Enter");
  await panel.getByRole("radio", { name: "We made it" }).press("Space");
  await panel.getByRole("radio", { name: "No", exact: true }).press("Space");
  await panel
    .getByRole("checkbox", { name: /I confirm that this picture/ })
    .press("Space");

  if (info) {
    await pictureViews(page, panel, info, "questions");

    const result = await new AxeBuilder({ page })
      .include('section:has([data-slot="radio-group"])')
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();

    expect(result.violations.map(({ id }) => id)).toEqual([]);
  }

  await panel.getByRole("button", { name: "Save answers" }).press("Enter");
  await expect(panel).toContainText("Allowed");
  await expect(start).toBeFocused();
}

async function withdrawPicture(page: Page, media: string, panel: Locator) {
  await page.goto(media);
  await panel
    .getByRole("button", { name: "Withdraw permission" })
    .first()
    .click();
  await panel
    .getByRole("radio", { name: "Permission has ended" })
    .press("Space");
  await panel
    .getByRole("button", { name: "Withdraw permission" })
    .first()
    .click();
  await expect(panel).toContainText("Permission was withdrawn");
}

async function clearDemonstration(
  page: Page,
  headers: Record<string, string>,
  formId: string | undefined,
  picture: string | undefined,
) {
  if (formId) {
    const deleted = await page.request.delete(
      `${adminBaseURL}/web-studio/api/forms/${formId}`,
      { headers },
    );

    expect(deleted.status(), await deleted.text()).toBe(200);
  }

  if (picture) {
    await withdrawPicture(
      page,
      `${adminBaseURL}/web-studio/collections/media/${picture}`,
      page.getByRole("region", { name: "Where this picture may be shown" }),
    );
  }
}

async function pickPicture(
  page: Page,
  edit: string,
  alt: string,
  panel: Locator,
) {
  await page.goto(edit);

  const box = page
    .locator("#field-layout__0__backgroundImage")
    .getByRole("combobox");

  const toggle = page
    .locator('[id$="layout-row-0"] button[aria-expanded="false"]')
    .first();

  if (await toggle.isVisible()) {
    await toggle.click();
  }

  await box.scrollIntoViewIfNeeded();
  await expect(box).toBeInViewport();
  await box.fill(alt);
  const picture = page.getByRole("option", { name: alt, exact: true }).first();
  await expect(picture).toBeInViewport();
  await picture.click();
  await expect(
    panel.getByRole("button", { name: "Use this picture" }),
  ).toBeVisible();
}

async function addPicture(page: Page, panel: Locator, pageId: string | number) {
  const saved = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === `/web-studio/api/pages/${pageId}` &&
      response.request().method() === "PATCH",
  );

  await panel.getByRole("button", { name: "Use this picture" }).press("Enter");
  await expect(
    page.locator("#field-layout__0__backgroundImage").getByRole("combobox"),
  ).toBeFocused();
  await expect(
    page.locator('[data-ui-sdk-announcer][aria-live="polite"]'),
  ).toHaveText("Picture added.");

  const save = page.getByRole("button", { name: /^Save Draft$/i });

  if (await save.isEnabled()) {
    await save.click();
  }

  return await saved;
}

async function visitorPicture(
  page: Page,
  browser: Browser,
  media: string,
  panel: Locator,
  slug: string,
  id: string,
  edit: string,
  info: TestInfo,
) {
  const visitor = await browser.newContext();
  const origin = new URL(donorBaseURL);
  origin.hostname = "give-hope-demo.localhost";

  try {
    const publicPage = await visitor.newPage();

    if (process.env.PUBLIC_RELEASES_ENABLED === "true") {
      await publicPage.goto(new URL(slug, origin).href);
      const image = publicPage.locator(`img[src*="/api/media/${id}"]`).first();
      await expect(image).toBeVisible();
      const src = z.string().parse(await image.getAttribute("src"));
      const address = new URL(src, origin).href;

      const readPicture = (tag?: string) =>
        publicPage.evaluate(
          async ({ url, etag }) => {
            const response = await fetch(url, {
              cache: "no-store",
              headers: etag ? { "If-None-Match": etag } : {},
            });

            return {
              status: response.status,
              etag: response.headers.get("etag"),
            };
          },
          { url: address, etag: tag },
        );

      const live = await readPicture();
      expect(live.status).toBe(200);
      const validator = z.string().min(1).parse(live.etag);
      expect((await readPicture(validator)).status).toBe(304);
      await withdrawPicture(page, media, panel);
      expect((await readPicture(validator)).status).toBe(404);
      expect((await readPicture()).status).toBe(404);
    } else {
      await withdrawPicture(page, media, panel);
    }

    await pictureViews(page, panel, info, "withdrawn");
  } finally {
    await visitor.close();
    await withdrawPublishedPage(page, edit, true);
  }
}

const publicOrigin = releaseOrigin("give-hope-demo.localhost");

const pageEditor = (id: string) =>
  `${adminBaseURL}/web-studio/collections/pages/${id}`;

const studioButton = (scope: Page | Locator, name: string) =>
  scope.getByRole("button", { name, exact: true });

async function publishDraft(page: Page) {
  const trigger = studioButton(page, "Publish");
  await expect(trigger).toBeEnabled();
  await trigger.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Publish page" });
  await dialog.getByRole("radio", { name: /^Listed/ }).press("Space");

  const confirm = studioButton(dialog, "Publish now");
  await expect(confirm).toBeEnabled();

  const published = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      r.url().endsWith("/web-studio/publish"),
  );

  await confirm.press("Enter");
  const response = await published;
  expect(response.status(), await response.text()).toBe(200);
  await expect(dialog).toBeHidden();
  await expect(studioButton(page, "Withdraw")).toBeVisible();
}

async function livePage(page: Page, title: string) {
  const id = await createDraftPage(page, adminBaseURL, title);
  await page.goto(pageEditor(id));
  await publishDraft(page);

  return id;
}

async function addPublishedChildren(parent: string) {
  const db = pictureDatabase();

  try {
    await db.connect();

    const children = await db.query<{ doc_id: string }>(
      `
      with intents as (
        insert into public.publish_intents
          (tenant_id,site_id,requested_by,assignment_id,resolved_reach,locale,page_doc_id,page_version_id,page_path,
           expected_page_head_revision,subject_kind,status,expires_at,fulfilled_at,fulfil_digest)
        select r.tenant_id,r.site_id,r.published_by,r.published_by_assignment_id,'listed',r.locale,
               gen_random_uuid(),gen_random_uuid(),h.path||'/page-'||n,0,'standard','fulfilled',
               now()+interval '5 minutes',now(),repeat('a',64)
        from public.site_release_heads h join public.site_releases r on r.id=h.release_id
        cross join generate_series(1,251) n
        where h.doc_id=$1 and h.doc_kind='page' and h.status='live' returning *
      ), releases as (
        insert into public.site_releases
          (tenant_id,site_id,intent_id,doc_kind,doc_id,doc_version_id,doc_updated_at,locale,path,subject_kind,
           referenced_worker_ids,referenced_fund_ids,reach,content_digest,body,published_by,published_by_assignment_id)
        select tenant_id,site_id,id,'page',page_doc_id,page_version_id,now(),locale,page_path,subject_kind,
               '{}','{}','listed',repeat('b',64),jsonb_build_object('title','Field letter '||split_part(page_path,'-',-1),
               'family','standard','path',page_path,'slug',substr(page_path,2),'blocks','[]'::jsonb),
               requested_by,assignment_id from intents returning *
      )
      insert into public.site_release_heads(tenant_id,site_id,doc_kind,doc_id,locale,path,release_id,status)
        select tenant_id,site_id,doc_kind,doc_id,locale,path,id,'live' from releases returning doc_id`,
      [parent],
    );

    expect(children.rows).toHaveLength(251);

    return children.rows.map((row) => row.doc_id);
  } finally {
    await db.end();
  }
}

async function checkMovedLetter(visitor: Page, before: string, after: string) {
  const response = await visitor.goto(publicOrigin + before);
  expect(response?.status()).toBe(200);
  await expect(visitor).toHaveURL(publicOrigin + after);
  const previous = response?.request().redirectedFrom();
  expect(previous?.url()).toBe(publicOrigin + before);
  expect(previous?.redirectedFrom()).toBeNull();
  expect((await previous?.response())?.status()).toBe(308);

  const letter = visitor.getByRole("heading", {
    name: "Field letter 199",
    level: 1,
  });

  await expect(letter).toBeVisible();
  const direct = await visitor.goto(publicOrigin + after);
  expect(direct?.status()).toBe(200);
  expect(direct?.request().redirectedFrom()).toBeNull();
  await expect(letter).toBeVisible();
}

async function openVisitorMenu(
  visitor: Page,
  navigation: Locator,
  width: number,
) {
  if (width === 390) {
    const trigger = studioButton(navigation, "Open menu");
    await waitForHydratedControl(trigger);
    await trigger.press("Enter");

    return visitor.getByRole("dialog", { name: "Main navigation" });
  }

  return navigation;
}

async function menuFixtures(page: Page) {
  const site = await siteOf(page, adminBaseURL);

  const readMainMenu = async () => {
    const menu = (await storedMenus(site)).find(
      (item) => item.purpose === "primary",
    );

    return requireValue(menu, "main menu");
  };

  const mainMenu = await readMainMenu();

  const headers = {
    ...(await writeHeaders(page, adminBaseURL)),
    ...NO_IDLE_CONNECTION,
  };

  const replaceItems = async (items: object[]) => {
    const response = await page.request.patch(
      `${adminBaseURL}/web-studio/api/navigation/${mainMenu.id}`,
      {
        headers,
        data: { items, updatedAt: (await readMainMenu()).updatedAt },
      },
    );

    expect(response.status(), await response.text()).toBe(200);
  };

  const api = `${adminBaseURL}/web-studio/api/web-studio`;

  const state = async (docKind: "page" | "navigation", docId: string) => {
    const response = await page.request.get(`${api}/heads`, {
      headers: NO_IDLE_CONNECTION,
      params: { siteId: site, docKind, docId, locale: "en" },
    });

    expect(response.status(), await response.text()).toBe(200);

    const body: unknown = await response.json();

    return body;
  };

  const publishFixture = async (name: string) => {
    const docId = await createDraftPage(page, adminBaseURL, name);

    const saved = z
      .object({
        latestVersionId: z.guid(),
        latestVersionUpdatedAt: z.string(),
      })
      .parse(await state("page", docId));

    const reply = await page.request.post(`${api}/publish`, {
      headers,
      data: {
        siteId: site,
        locale: "en",
        reach: "listed",
        page: {
          docId,
          versionId: saved.latestVersionId,
          versionUpdatedAt: saved.latestVersionUpdatedAt,
        },
      },
    });

    expect(reply.status(), await reply.text()).toBe(200);

    return docId;
  };

  const withdraw = async (
    docKind: "page" | "navigation",
    docId: string,
    published = true,
  ) => {
    if (!published) {
      return;
    }

    const { head } = z
      .object({ head: z.object({ releaseId: z.guid() }) })
      .parse(await state(docKind, docId));

    const reply = await page.request.post(`${api}/withdraw`, {
      headers,
      data: {
        siteId: site,
        docKind,
        docId,
        locale: "en",
        reason: "The outreach ended",
        expectedReleaseId: head.releaseId,
      },
    });

    expect(reply.status(), await reply.text()).toBe(200);
  };

  return { mainMenu, publishFixture, replaceItems, withdraw };
}

test.use({ trace: "off" });

test.describe("@cms-local strict local CMS happy path", () => {
  test("copies a live page into an article draft, then shows visitors the published date and story", async ({
    page,
    browser,
  }, info) => {
    test.setTimeout(300_000);
    await signInToStudio(page);

    const slug = `field-notes-${Date.now()}`;
    const originalSlug = `school-${Date.now()}`;
    const title = "A new school opens in the valley";
    const summary = "Families gathered on Saturday to welcome the first class.";
    const api = `${adminBaseURL}/web-studio/api/pages`;

    const created = await page.request.post(`${api}?draft=true`, {
      headers: {
        ...(await writeHeaders(page, adminBaseURL)),
        ...NO_IDLE_CONNECTION,
      },
      data: {
        title,
        summary,
        site: await siteOf(page, adminBaseURL),
        slug: originalSlug,
        family: "standard",
        layout: [
          { blockType: "hero", headline: "Our schools" },
          {
            blockType: "testimonial",
            quote:
              "We built this school together. Now our children can walk to class.",
            attribution: "A parent",
          },
        ],
      },
    });

    expect(created.ok(), await created.text()).toBe(true);

    const original = createdDocResponseSchema.parse(await created.json()).doc
      .id;

    const edit = `${adminBaseURL}/web-studio/collections/pages/${original}`;

    const publish = async () => {
      await page.getByRole("button", { name: "Publish", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Publish page" });
      await dialog.getByRole("radio", { name: /^Listed/ }).click();
      await dialog.getByRole("button", { name: "Publish now" }).click();
      await expect(
        page.getByRole("button", { name: "Withdraw", exact: true }),
      ).toBeVisible();
    };

    await page.goto(edit);
    await publish();
    await page.getByRole("button", { name: /more options.*document/i }).click();
    await page.getByRole("menuitem", { name: "Copy as article" }).click();
    const dialog = page.getByRole("dialog", { name: "Copy as article" });

    await expect(dialog.getByText("Hero", { exact: true })).toBeVisible();
    await expect(dialog).toContainText(`stays live at /${originalSlug}`);
    await expect(dialog).toContainText("Links to it won’t move.");
    await dialog.getByLabel("Web address").fill(slug);
    await expect(dialog).toContainText(
      "The article gets today’s date. You can change it in the draft.",
    );

    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 940 });
      await page.screenshot({
        path: info.outputPath(`copy-as-article-${width}.png`),
      });
    }

    const received: string[] = [];

    await page.route(
      "**/web-studio/api/web-studio/create-from-template",
      async (route) => {
        const response = await route.fetch();
        expect(response.status(), await response.text()).toBe(200);
        received.push(
          createdTemplatePageSchema.parse(await response.json()).id,
        );

        if (received.length === 1) {
          await route.abort("connectionreset");

          return;
        }

        await route.fulfill({ response });
      },
    );

    await dialog.getByRole("button", { name: "Create draft" }).click();
    await expect(page).not.toHaveURL(edit);
    await expect(
      page.getByText("Article", { exact: true }).first(),
    ).toBeVisible();

    const copyId = z
      .guid()
      .parse(new URL(page.url()).pathname.split("/").at(-1));

    expect(received).toEqual([copyId, copyId]);

    const read = await page.request.get(`${api}/${copyId}?depth=0&draft=true`, {
      headers: NO_IDLE_CONNECTION,
    });

    const copy = z
      .object({ articleDate: z.iso.date() })
      .parse(await read.json());

    expect(await read.json()).toMatchObject({
      family: "article",
      title,
      summary,
      slug,
      _status: "draft",
      layout: [{ blockType: "testimonial" }],
    });

    const editorDate = page.locator('input[name="articleDate"]');
    await expect(editorDate).toHaveValue(copy.articleDate);

    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 940 });
      await editorDate.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: info.outputPath(`article-editor-${width}.png`),
      });
    }

    const previewTab = page.waitForEvent("popup");
    await page.getByRole("link", { name: "Open preview" }).click();
    const preview = await previewTab;
    await expect(preview.locator("time").first()).toHaveAttribute(
      "datetime",
      copy.articleDate,
    );
    await preview.close();

    await checkArticlePublication({
      browser,
      info,
      title,
      summary,
      slug,
      originalSlug,
      copy,
      publish,
    });

    const filter = new URLSearchParams({
      "where[or][0][and][0][family][equals]": "article",
    });

    await page.goto(`${adminBaseURL}/web-studio/collections/pages?${filter}`);
    const row = page.getByRole("row").filter({ hasText: slug });
    await expect(row.getByText("Article", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("row").filter({ hasText: originalSlug }),
    ).toHaveCount(0);
    await page.setViewportSize({ width: 1440, height: 940 });
    await page.screenshot({ path: info.outputPath("articles-list-1440.png") });
    await page.setViewportSize({ width: 390, height: 940 });
    const card = page.getByRole("listitem").filter({ hasText: slug });
    await expect(card.getByText("Article", { exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath("articles-list-390.png") });
    await page.setViewportSize({ width: 1440, height: 940 });

    for (const id of [copyId, original]) {
      await page.goto(`${adminBaseURL}/web-studio/collections/pages/${id}`);
      await page.getByRole("button", { name: "Withdraw", exact: true }).click();
      await page
        .getByLabel("Reason", { exact: true })
        .fill("End of local publishing check");
      await page.getByRole("button", { name: "Withdraw now" }).click();
      await expect(
        page.getByRole("button", { name: "Withdraw", exact: true }),
      ).toHaveCount(0);
      await deleteDocument(page, adminBaseURL, "pages", String(id));
    }
  });

  test("bodyless browser deletes remove a reaction, its post and a Studio draft (D-18: WP6 part 2b pages carry a Site and a family)", async ({
    browser,
    page,
  }) => {
    // Fix check G6: fail, not skip, without the missionary app; the strict
    // local run starts it (scripts/cms/run-local-e2e.mjs).
    const missionary = process.env.PLAYWRIGHT_MISSIONARY_BASE_URL;
    expect(
      missionary,
      "PLAYWRIGHT_MISSIONARY_BASE_URL: the missionary app on the same seeded local stack",
    ).toBeTruthy();
    await signInToStudio(page);

    const headers = {
      ...(await writeHeaders(page, `${new URL(adminBaseURL).origin}/`)),
      ...NO_IDLE_CONNECTION,
    };

    const studio = await page.request.post(
      `${adminBaseURL}/web-studio/api/pages?draft=true`,
      {
        headers,
        data: {
          title: "Browser delete check",
          slug: `delete-${Date.now()}`,
          site: await siteOf(page, adminBaseURL),
          family: "standard",
          _status: "draft",
        },
      },
    );

    expect(studio.status()).toBe(201);

    const documentId = createdDocResponseSchema.parse(await studio.json()).doc
      .id;

    const removedDraft = await page.evaluate(
      async ({ targetDocumentId, requestHeaders }) => {
        const response = await fetch(
          `/web-studio/api/pages/${targetDocumentId}`,
          {
            method: "DELETE",
            headers: requestHeaders,
          },
        );

        return response.status;
      },
      { targetDocumentId: documentId, requestHeaders: headers },
    );

    expect(removedDraft).toBe(200);

    await page.goto(`${missionary}/api/health`);

    const postResponse = await page.evaluate(async () => {
      const response = await fetch("/api/posts", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          content: "Browser deletion fixture",
          visibility: "public",
        }),
      });

      return {
        status: response.status,
        bodyText: await response.text(),
      };
    });

    const parsedPost = createdPostResponseSchema.parse(
      JSON.parse(postResponse.bodyText),
    );

    const post = {
      status: postResponse.status,
      id: parsedPost.post?.id ?? "",
      reviewState: parsedPost.post?.review_state ?? null,
    };

    expect(post.status).toBe(201);
    expect(post.id).toBeTruthy();

    try {
      expect(
        ["submitted", "approved"],
        "a new update is either waiting for a second staff member or approved",
      ).toContain(post.reviewState);

      await approveSubmittedPostIfNeeded(browser, post.id, post.reviewState);

      await page.goto(`${donorBaseURL}/api/playwright-ready`);

      for (const method of ["POST", "DELETE"]) {
        const reactionResponse = await page.evaluate(
          async ({ id, httpMethod }) => {
            const response = await fetch(`/api/posts/${id}/like`, {
              method: httpMethod,
            });

            return { status: response.status, bodyText: await response.text() };
          },
          { id: post.id, httpMethod: method },
        );

        const reaction = {
          status: reactionResponse.status,
          result: reactionResultSchema.parse(
            JSON.parse(reactionResponse.bodyText),
          ),
        };

        expect(reaction).toEqual({
          status: 200,
          result: { success: true, applied: true },
        });
      }
    } finally {
      await page.goto(`${missionary}/api/health`);

      const status = await page.evaluate(
        async (id) =>
          (await fetch(`/api/posts/${id}`, { method: "DELETE" })).status,
        post.id,
      );

      expect(status).toBe(200);
    }
  });

  test("picker lookups load media options on a seeded page (D-18: WP6 part 2b replaces the template relationship with starters in code)", async ({
    page,
  }) => {
    await signInToStudio(page, "/web-studio/collections/pages");

    const doc = await findPayloadDoc(
      page.request,
      "pages",
      "slug",
      "local-cms-home",
    );

    await page.goto(`${adminBaseURL}/web-studio/collections/pages/${doc.id}`);

    for (const [field, collection, search] of [
      ["#field-layout__0__backgroundImage", "media", "Local"],
    ] as const) {
      const combobox = page.locator(field).getByRole("combobox");
      await expandMediaComboboxIfNeeded(page, collection, combobox);

      await combobox.click();

      const result = page.waitForResponse((response) => {
        const request = response.request();

        return (
          new URL(response.url()).pathname ===
            `/web-studio/api/${collection}` &&
          request.method() === "POST" &&
          request.headers()["x-payload-http-method-override"] === "GET" &&
          Boolean(request.postData()?.includes(search))
        );
      });

      await combobox.fill(search);
      const response = await result;
      expect(response.status()).toBe(200);
      expect(
        docsArrayResponseSchema.parse(await response.json()).docs,
      ).toBeInstanceOf(Array);
      await combobox.press("Escape");
    }
  });

  test("FR-88: a page typed offline says the save is unconfirmed, asks once before the person leaves, and is saved once when the connection returns", async ({
    page,
  }) => {
    await signInToStudio(page);
    const opened = `Before the drop ${Date.now()}`;
    const typed = `Typed offline ${Date.now()}`;
    const id = await createDraftPage(page, adminBaseURL, opened);
    const answered: number[] = [];

    page.on("response", (response) => {
      if (isSaveOf(response.request(), id)) {
        answered.push(response.status());
      }
    });

    await page.goto(`${adminBaseURL}/web-studio/collections/pages/${id}`);
    const field = page.getByRole("textbox", { name: /^Title/ });
    await expect(field).toHaveValue(opened);
    await expect(
      page.locator('[data-lexical-editor="true"]').first(),
    ).toBeVisible();

    await page.context().setOffline(true);
    await field.fill(typed);
    await expect(editorBadge(page)).toHaveText("Save unconfirmed");

    const spoken = page.locator('[data-ui-sdk-announcer=""]');

    await expect(spoken).toHaveText(
      "We couldn’t confirm the save. Check your connection. We'll keep trying. Keep this page open.",
    );

    const listLink = page
      .getByRole("navigation", { name: "breadcrumb" })
      .getByRole("link", { name: "Pages" });

    await listLink.click();
    await expect(page.getByRole("alertdialog")).toHaveCount(1);
    await page.getByRole("button", { name: "Stay on this page" }).click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);

    const asked = page.waitForEvent("dialog");
    await page.close({ runBeforeUnload: true });
    const question = await asked;
    expect(dialogType(question)).toBe("beforeunload");
    await question.dismiss();
    await expect(field).toHaveValue(typed);
    expect(answered).toEqual([]);

    await page.context().setOffline(false);
    await expect(spoken).toHaveText("Your changes are saved.");
    expect(answered).toEqual([200]);
    expect(await restTitles(page, adminBaseURL, "pages", typed)).toEqual([
      typed,
    ]);

    await listLink.click();
    await page.waitForURL((url) =>
      url.pathname.endsWith("/web-studio/collections/pages"),
    );
    expect(
      (await deleteDocument(page, adminBaseURL, "pages", id)).status(),
    ).toBe(200);
  });

  test("FR-143: what a person types in the title and the body while a page is being saved stays, and is saved next", async ({
    page,
  }) => {
    await signInToStudio(page);
    const id = await createDraftPage(page, adminBaseURL, `Slow ${Date.now()}`);
    const older = `Older title ${Date.now()}`;
    const newer = `Newer title ${Date.now()}`;
    const written = `Written during the save ${Date.now()}`;
    const reached = Promise.withResolvers<number>();
    const released = Promise.withResolvers<boolean>();
    const questions: string[] = [];
    let saves = 0;

    page.on("dialog", async (dialog) => {
      questions.push(dialogType(dialog));
      await dialog.accept();
    });
    await page.route(
      (url) => url.pathname === `/web-studio/api/pages/${id}`,
      async (route) => {
        if (!isSaveOf(route.request(), id)) {
          await route.continue();

          return;
        }

        saves += 1;

        if (saves > 1) {
          await route.continue();

          return;
        }

        const response = await route.fetch();
        reached.resolve(response.status());
        await released.promise;
        await route.fulfill({ response });
      },
    );
    await page.goto(`${adminBaseURL}/web-studio/collections/pages/${id}`);
    const title = page.getByRole("textbox", { name: /^Title/ });
    const body = page.locator('[data-lexical-editor="true"]').last();
    await expect(body).toBeVisible();
    await title.fill(older);
    expect(await reached.promise).toBe(200);

    await body.click();
    await page.keyboard.type(written);
    await title.fill(newer);
    released.resolve(true);

    await expect.poll(() => saves).toBeGreaterThan(1);
    await expect(editorBadge(page)).toHaveText("Autosaved draft");
    await expect(title).toHaveValue(newer);
    await expect(body).toContainText(written);
    expect(await restTitles(page, adminBaseURL, "pages", newer)).toEqual([
      newer,
    ]);

    await page.reload();
    await expect(title).toHaveValue(newer);
    await expect(body).toContainText(written);
    await page.goto(`${adminBaseURL}/web-studio/preview/pages/${id}`);
    await expect(page.getByRole("article").getByText(written)).toBeVisible();
    expect(questions).toEqual([]);
    expect(
      (await deleteDocument(page, adminBaseURL, "pages", id)).status(),
    ).toBe(200);
  });

  test.describe("Old web addresses", () => {
    test.use({ hasTouch: true });

    test("a publisher fixes one old web address and deliberately sends a withdrawn page to a listed one", async ({
      page,
    }, info) => {
      test.setTimeout(360_000);
      await signInToStudio(page);
      const suffix = Date.now().toString(36);
      const target = `Team ${suffix}`;
      const previous = `Calendar ${suffix}`;
      const source = `Camp ${suffix}`;
      const path = `/camp-${suffix}`;
      const legacy = `/retreat-${suffix}`;
      const targetId = await createDraftPage(page, adminBaseURL, target);
      const previousId = await createDraftPage(page, adminBaseURL, previous);
      const sourceId = await createDraftPage(page, adminBaseURL, source);

      const edit = (id: string) =>
        `${adminBaseURL}/web-studio/collections/pages/${id}`;

      const published = new Set<string>();

      const publish = async (id: string) => {
        await page.goto(edit(id));
        await page
          .getByRole("button", { name: "Publish", exact: true })
          .click();
        const dialog = page.getByRole("dialog", { name: "Publish page" });
        await dialog.getByRole("radio", { name: /^Listed/ }).click();
        await dialog.getByRole("button", { name: "Publish now" }).click();
        await expect(dialog).toBeHidden();
        await expect(
          page.getByRole("button", { name: "Withdraw", exact: true }),
        ).toBeVisible();
        published.add(id);
      };

      const inspect = async (name: string) => {
        const dialog = page.getByRole("dialog");
        await expect(dialog).toBeVisible();
        expect(
          await dialog.evaluate(
            (element) => element.scrollWidth <= element.clientWidth,
          ),
        ).toBe(true);
        await page.screenshot({
          path: info.outputPath(`${name}.png`),
          animations: "disabled",
        });

        const scan = await new AxeBuilder({ page })
          .include('[role="dialog"]')
          .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
          .analyze();

        expect(scan.violations.map(({ id }) => id)).toEqual([]);
      };

      try {
        await page.setViewportSize({ width: 1440, height: 960 });
        await publish(previousId);
        await publish(targetId);
        await publish(sourceId);

        const launcher = page
          .getByRole("complementary", { name: "Inspector" })
          .getByRole("button", { name: "Old web addresses" });

        await launcher.focus();
        await page.keyboard.press("Enter");
        const dialog = page.getByRole("dialog", { name: "Old web addresses" });
        await expect(dialog.getByText("No old addresses yet.")).toBeVisible();
        await dialog
          .getByRole("button", { name: "Fix an old web address" })
          .press("Enter");
        await dialog
          .getByLabel("Old web address", { exact: true })
          .fill(legacy);
        await dialog.getByLabel("Find a listed page").fill(source);
        await dialog
          .getByRole("button", { name: new RegExp(source) })
          .press("Enter");
        await expect(
          dialog.getByText(new RegExp(`Visitors at ${legacy}.*${path}`)),
        ).toBeVisible();
        await expect(
          dialog.getByRole("button", { name: "Choose a different page" }),
        ).toBeFocused();
        await inspect("review-desktop");
        await page.evaluate(() => {
          document.documentElement.style.zoom = "200%";
        });

        try {
          await inspect("review-zoom-200");
        } finally {
          await page.evaluate(() => {
            document.documentElement.style.removeProperty("zoom");
          });
        }

        await page.setViewportSize({ width: 820, height: 1180 });
        await inspect("review-tablet");
        await page.setViewportSize({ width: 720, height: 480 });
        await inspect("review-double-size");

        await page.route(
          "**/web-studio/api/web-studio/repair-address",
          async (route) => {
            const reply = await route.fetch();
            expect(reply.status()).toBe(200);
            await route.abort("failed");
          },
          { times: 1 },
        );

        await dialog
          .getByRole("button", { name: "Confirm fix" })
          .press("Enter");
        await expect(dialog.getByRole("alert")).toContainText(
          "couldn’t confirm",
        );
        const headsRoute = "**/web-studio/api/web-studio/heads?**";
        await page.route(
          headsRoute,
          (route) => route.fulfill({ status: 503 }),
          { times: 1 },
        );

        const checkHeads = async (status: number) => {
          const response = page.waitForResponse(
            (reply) =>
              reply.url().includes("/web-studio/heads?") &&
              reply.status() === status,
          );

          await page.evaluate(() =>
            window.dispatchEvent(new Event("visibilitychange")),
          );
          await response;
        };

        await checkHeads(503);
        await expect(
          page
            .getByRole("button", { name: "Retry", includeHidden: true })
            .first(),
        ).toBeAttached();
        await expect(
          dialog.getByLabel("Old web address", { exact: true }),
        ).toHaveValue(legacy);
        await expect(
          dialog.getByText(new RegExp(`Visitors at ${legacy}.*${path}`)),
        ).toBeVisible();
        await checkHeads(200);
        await dialog.getByRole("button", { name: "Try again" }).press("Enter");
        await expect(
          dialog.getByRole("button", { name: `Change ${legacy}` }),
        ).toBeVisible();
        await page.setViewportSize({ width: 1440, height: 960 });
        await page.keyboard.press("Escape");
        await expect(launcher).toBeFocused();
        await page.setViewportSize({ width: 390, height: 844 });
        await page.getByRole("button", { name: "Details", exact: true }).tap();
        await page.getByRole("button", { name: "Old web addresses" }).tap();
        await expect(
          dialog.getByRole("button", { name: `Remove ${legacy}` }),
        ).toBeVisible();
        await inspect("history-phone");
        await dialog.getByRole("button", { name: `Remove ${legacy}` }).tap();
        await expect(
          dialog.getByText(/Visitors at .*Page not found/),
        ).toBeVisible();
        await dialog.getByRole("button", { name: "Confirm removal" }).tap();
        const removed = `Old web address updated. Visitors at ${legacy} now see “Page not found”.`;
        await expect(dialog.getByText(removed)).toBeVisible();
        await expect(page.locator('[data-ui-sdk-announcer=""]')).toHaveText(
          removed,
        );
        await page.keyboard.press("Escape");
        await page.getByRole("button", { name: "Withdraw", exact: true }).tap();

        const withdraw = page.getByRole("dialog", {
          name: "Withdraw from the website",
        });

        await expect(
          withdraw.getByText("Visitors will see “Page not found”."),
        ).toBeVisible();
        await withdraw.getByLabel("Reason", { exact: true }).fill("Camp ended");
        await withdraw
          .getByRole("checkbox", {
            name: "Send visitors to another page instead",
          })
          .tap();
        await expect(withdraw.getByText(/Choose a listed page/)).toBeVisible();
        const picker = withdraw.getByLabel("Find a listed page");
        await picker.fill(previous);
        await withdraw
          .getByRole("button", { name: new RegExp(previous) })
          .tap();
        const colleague = await page.context().newPage();

        try {
          await withdrawPublishedPage(colleague, edit(previousId), true);
          published.delete(previousId);
        } finally {
          await colleague.close();
        }

        const confirm = withdraw.getByRole("button", { name: "Withdraw now" });
        await confirm.tap();
        await expect(
          withdraw.getByText(/The destination changed/),
        ).toBeVisible();
        await expect(
          withdraw.getByLabel("Reason", { exact: true }),
        ).toHaveValue("Camp ended");
        await expect(picker).toBeFocused();
        await expect(confirm).toBeDisabled();
        await inspect("stale-phone");
        await picker.fill(target);
        await withdraw.getByRole("button", { name: new RegExp(target) }).tap();
        await expect(
          withdraw.getByText(new RegExp(`Visitors.*${target}.*team-${suffix}`)),
        ).toBeVisible();
        await expect(
          withdraw.getByText(/fixed by hand.*Page not found/),
        ).toBeVisible();
        await inspect("withdraw-phone");
        await confirm.tap();
        await expect(withdraw).toBeHidden();
        published.delete(sourceId);
      } finally {
        await page.setViewportSize({ width: 1440, height: 960 });

        for (const id of [sourceId, targetId, previousId]) {
          await withdrawPublishedPage(page, edit(id), published.has(id));
          await deleteDocument(page, adminBaseURL, "pages", id);
        }
      }
    });
  });

  test("a publisher sees what happens to old links and retries immediately after a refusal, only deletion needs the refused attempt to expire", async ({
    page,
  }, info) => {
    test.setTimeout(360_000);
    await signInToStudio(page);
    const stamp = Date.now().toString(36);
    const title = "Church partners";
    const id = await createDraftPage(page, adminBaseURL, `${title} ${stamp}`);
    const original = `church-partners-${stamp}`;
    const edit = `${adminBaseURL}/web-studio/collections/pages/${id}`;
    const publish = page.getByRole("button", { name: "Publish", exact: true });
    const dialog = page.getByRole("dialog", { name: "Publish page" });

    const notice = dialog.getByText(
      "Old links will keep working automatically.",
    );

    const send = dialog.getByRole("button", { name: "Publish now" });

    const rename = async (slug: string) => {
      const saved = await page.request.patch(
        `${adminBaseURL}/web-studio/api/pages/${id}?draft=true`,
        {
          headers: {
            ...(await writeHeaders(page, adminBaseURL)),
            ...NO_IDLE_CONNECTION,
          },
          data: { title, slug, _status: "draft" },
        },
      );

      expect(saved.status()).toBe(200);
      await page.reload();
      await publish.click();
      await dialog.getByRole("radio", { name: /^Link only/ }).click();
      await expect(dialog).toHaveAccessibleDescription(
        /Old links to this page will stop working\./,
      );
      await dialog.getByRole("radio", { name: /^Listed/ }).click();
      await expect(notice).toBeVisible();
    };

    const capture = async (state: string) => {
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 960 });
        await expect(send).toBeInViewport();
        await page.screenshot({
          path: info.outputPath(`${state}-${width}.png`),
          animations: "disabled",
        });
      }
    };

    let published = false;

    try {
      await page.goto(edit);
      await publish.click();
      await expect(notice).toHaveCount(0);
      await dialog.getByRole("radio", { name: /^Listed/ }).click();
      await send.click();
      await expect(dialog).toBeHidden();
      published = true;
      await rename(`${original}-today`);
      await capture("changed-address");
      await send.click();
      await expect(dialog).toBeHidden();

      await rename(original);
      await expect(
        dialog.getByText("This address is already in use or reserved."),
      ).toBeVisible();
      await expect(send).toBeDisabled();
      await checkReservedAddress(page, id, `/${original}`, title);
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await rename(`${original}-corrected`);
      await send.click();
      await expect(dialog).toBeHidden();
      await expect(
        page.getByRole("link", { name: "View live page" }),
      ).toHaveAttribute("href", new RegExp(`/${original}-corrected$`));
    } finally {
      await withdrawPublishedPage(page, edit, published);
      await expireRefusedPublish(id);
      expect(
        (await deleteDocument(page, adminBaseURL, "pages", id)).status(),
      ).toBe(200);
    }
  });

  test("FR-88: the browser asks once when the person reloads a page saved somewhere else, and not when their session ends", async ({
    page,
  }) => {
    await signInToStudio(page);
    const opened = `Opened first ${Date.now()}`;
    const newest = `Saved somewhere else ${Date.now()}`;
    const id = await createDraftPage(page, adminBaseURL, opened);
    const questions: string[] = [];

    page.on("dialog", async (dialog) => {
      questions.push(dialogType(dialog));
      await dialog.accept();
    });

    await page.goto(`${adminBaseURL}/web-studio/collections/pages/${id}`);
    const field = page.getByRole("textbox", { name: /^Title/ });
    await expect(field).toHaveValue(opened);

    const elsewhere = await page.request.patch(
      `${adminBaseURL}/web-studio/api/pages/${id}?draft=true`,
      {
        headers: {
          ...(await writeHeaders(page, adminBaseURL)),
          ...NO_IDLE_CONNECTION,
        },
        data: { title: newest, _status: "draft" },
      },
    );

    expect(elsewhere.status(), await elsewhere.text()).toBe(200);
    await field.fill("Typed on the older text");

    const notice = page
      .getByRole("alert")
      .filter({ hasText: "Your changes are not being saved" });

    await expect(notice).toBeVisible();
    await expect(field).toHaveValue("Typed on the older text");
    expect(questions).toEqual([]);
    await notice.getByRole("button", { name: "Reload" }).click();
    await expect(field).toHaveValue(newest);
    expect(questions.splice(0)).toEqual(["beforeunload"]);

    let sent = 0;

    await page.route(
      (url) => url.pathname === `/web-studio/api/pages/${id}`,
      async (route) => {
        if (!isSaveOf(route.request(), id)) {
          await route.continue();

          return;
        }

        sent += 1;
        await route.fulfill({ status: 503, json: { errors: [] } });
      },
    );
    await field.fill("Typed before the session ended");
    await expect(editorBadge(page)).toHaveText("Save unconfirmed");
    expect(sent).toBeGreaterThan(0);

    const before = sent;
    await page.context().clearCookies();
    await page.waitForURL(/\/login/);
    expect(questions).toEqual([]);
    expect(sent).toBe(before);

    await signInToStudio(page);
    expect(
      (await deleteDocument(page, adminBaseURL, "pages", id)).status(),
    ).toBe(200);
  });

  test("the signed-in Reports screen downloads its same-origin CSV", async ({
    page,
  }) => {
    await signInToStudio(page);
    await page.goto(`${adminBaseURL}/reports`);
    const exportCsv = page.getByRole("button", { name: "Export CSV" });
    await exportCsv.click();

    const proof = page.getByRole("dialog").filter({
      has: page.getByRole("heading", { name: "Confirm your identity" }),
    });

    await proof.getByLabel("Current password").fill(localLogin().password);
    await expect(page.getByText("The file didn't download.")).toHaveCount(0);

    const [response, download] = await Promise.all([
      page.waitForResponse(
        (result) =>
          new URL(result.url()).pathname.endsWith(
            "/api/admin/crm/reports/export",
          ) && result.status() === 200,
      ),
      page.waitForEvent("download"),
      proof.getByRole("button", { name: "Confirm identity" }).click(),
    ]);

    expect(new URL(response.url()).origin).toBe(new URL(adminBaseURL).origin);
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toContain("text/csv");
    expect(await download.failure()).toBeNull();
    expect(download.suggestedFilename()).toMatch(/\.csv$/);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByText("The file didn't download.")).toHaveCount(0);
    await expect(exportCsv).toBeFocused();
  });

  test("redirects unauthenticated Web Studio users to Mission Control login", async ({
    page,
  }) => {
    await page.goto(`${adminBaseURL}/web-studio`);

    await expect(page).toHaveURL(/\/login/);
    await expect(page).toHaveURL(/next=%2Fweb-studio/);
  });

  test("returns 404 on retired public CMS routes signed out and signed in, and the application's not-found page on Core's donor name for a page only the public catch-all would answer", async ({
    page,
    request,
  }) => {
    await expectRetiredPublicCms404(request, "signed-out");

    await signInToStudio(page);
    await expectRetiredPublicCms404(page.request, "signed-in");

    const missing = await page.goto(`${donorBaseURL}/local-cms-home`);
    expect(missing?.status()).toBe(404);
    expect(missing?.headers()["cache-control"]).toBe("no-store");
    await expect(
      page
        .getByRole("main")
        .getByRole("heading", { level: 1, name: "Page not found" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Local CMS Home" }),
    ).toHaveCount(0);
    await expect(
      page.getByText("Published local CMS home content."),
    ).toHaveCount(0);
  });

  test("loads seeded Web Studio collections, preview, media, and starter creation (D-18: WP6 part 2b seeds pages, a menu and a media record per organization, and creates from starters in code)", async ({
    page,
  }) => {
    await signInToStudio(page, "/web-studio/collections/pages");

    const seededPage = await findPayloadDoc(
      page.request,
      "pages",
      "slug",
      "local-cms-home",
    );

    const draftPage = await findPayloadDoc(
      page.request,
      "pages",
      "slug",
      "local-cms-draft-preview",
    );

    const media = await findPayloadDoc(
      page.request,
      "media",
      "alt",
      "Local CMS Demo Image",
    );

    await page.goto(`${adminBaseURL}/web-studio/collections/navigation`);
    await expect(
      page.getByTestId("web-studio-native-shell").filter({ visible: true }),
    ).toBeVisible();

    const menu = page.getByRole("link", {
      name: "Main Navigation",
      exact: true,
    });

    await expect(menu).toBeVisible();
    await expectNoPayloadFailure(page);

    const menuHref = z
      .string()
      .regex(/^\/web-studio\/collections\/navigation\/[\da-f-]+$/i)
      .parse(await menu.getAttribute("href"));

    const collectionRoutes: CollectionRouteExpectation[] = [
      {
        href: "/web-studio/collections/pages",
        text: "Local CMS Home",
      },
      {
        href: `/web-studio/collections/pages/${seededPage.id}`,
        textbox: { name: /^Title/, value: "Local CMS Home" },
      },
      {
        href: menuHref,
        text: "Main Navigation",
      },
      {
        href: "/web-studio/collections/media",
        text: "Local CMS Demo Image",
      },
      {
        href: `/web-studio/collections/media/${media.id}`,
        textbox: {
          name: /Alt/,
          value: "Local CMS Demo Image",
        },
      },
    ];

    for (const route of collectionRoutes) {
      await page.goto(`${adminBaseURL}${route.href}`);
      await expect(
        page.getByTestId("web-studio-native-shell").filter({ visible: true }),
      ).toBeVisible();

      await verifyCollectionRouteExpectation(page, route);

      await expectNoPayloadFailure(page);
    }

    await page.goto(`${adminBaseURL}/web-studio/preview/pages/${draftPage.id}`);
    await expect(
      page.getByText("Local CMS Draft Preview").first(),
    ).toBeVisible();
    const preview = page.getByRole("article");
    await expect(
      preview.getByText("This section is generated by the local CMS seed"),
    ).toBeVisible();
    await expect(
      preview.getByText("Only the sections will appear on the public page."),
    ).toBeVisible();
    await expect(
      preview.getByText("Draft local CMS preview content."),
    ).toHaveCount(0);

    for (const href of [
      "/web-studio/templates",
      "/web-studio/pages/new-from-template",
      "/web-studio/pages/new-from-template?template=missionary-giving",
      "/web-studio/pages/new-from-template?template=project",
    ]) {
      await page.goto(`${adminBaseURL}${href}`);
      await expect(
        page.getByTestId("web-studio-native-shell").filter({ visible: true }),
      ).toBeVisible();
      await expectNoPayloadFailure(page);
    }

    const site = await siteOf(page, adminBaseURL);
    const uniqueSlug = `created-local-standard-page-${Date.now()}`;
    const createdIds: string[] = [];

    for (const suffix of ["first", "second"]) {
      const title = `Created Local Standard Page ${suffix}`;

      const createResponse = await page.request.post(
        `${adminBaseURL}/web-studio/api/web-studio/create-from-template`,
        {
          headers: {
            ...(await writeHeaders(page, adminBaseURL)),
            ...NO_IDLE_CONNECTION,
          },
          data: {
            starterKey: "standard",
            site,
            title,
            slug: `${uniqueSlug}-${suffix}`,
          },
        },
      );

      expect(createResponse.ok(), await createResponse.text()).toBe(true);

      const created = createdTemplatePageSchema.parse(
        await createResponse.json(),
      );

      expect(created.collectionSlug).toBe("pages");
      expect(createdIds).not.toContain(created.id);
      createdIds.push(created.id);

      await page.goto(
        `${adminBaseURL}/web-studio/collections/pages/${created.id}`,
      );
      await expect(page.getByRole("textbox", { name: /^Title/ })).toHaveValue(
        title,
      );
    }
  });

  test("an editor watches preparation across a reload and retries the same picture by keyboard", async ({
    page,
  }, info) => {
    test.setTimeout(600_000);

    const db = pictureDatabase();
    await db.connect();
    const release = Promise.withResolvers<boolean>();

    try {
      const environment = await db.query(
        "select kind from platform.environment",
      );

      expect(environment.rows).toEqual([{ kind: "disposable" }]);
      await signInToStudio(page, "/web-studio/collections/media");
      await stopUnfinishedUploads(page);
      await page.setViewportSize({ width: 320, height: 740 });

      const advance = async (assetId: string, action: string, attempt = 1) => {
        const result = await db.query(
          "select public.cms_media_preparation(tenant_id,asset_id,actor_id,assignment_id,$2,$4,$3) as result from private.cms_media_intakes where asset_id=$1",
          [assetId, action, { reason: "service" }, attempt],
        );

        return z
          .object({
            result: z.object({
              outcome: z.string(),
              status: z.string().optional(),
            }),
          })
          .parse(result.rows[0]).result;
      };

      const asset = Promise.withResolvers<string>();

      await page.route(
        "**/api/cms/media/finalize",
        async (route) => {
          const { assetId } = z
            .object({ assetId: z.guid() })
            .parse(route.request().postDataJSON());

          const started = await advance(assetId, "begin");
          expect(started.outcome).toBe("started");
          asset.resolve(assetId);
          await release.promise;
          await route.continue();
        },
        { times: 1 },
      );

      const image = {
        name: "river.jpg",
        mimeType: "image/jpeg",
        buffer: await sharp({
          create: {
            width: 1800,
            height: 960,
            channels: 3,
            background: "#117470",
          },
        })
          .jpeg()
          .toBuffer(),
      };

      const alt = `River crossing ${Date.now()}`;
      const dialog = await beginUpload(page, image, alt);
      const id = await asset.promise;
      await expect(
        dialog.getByText(/Preparing your picture since/),
      ).toBeVisible();
      await page.screenshot({ path: info.outputPath("watching.png") });
      release.resolve(true);

      const heading = dialog.getByRole("heading", {
        name: /Preparing your picture since/,
      });

      await expect(heading).toBeVisible();
      await expect(
        dialog.getByRole("button", { name: "Check again" }),
      ).toBeFocused();
      await page.reload();

      const control = page.getByRole("button", {
        name: /Upload image .*unfinished/,
      });

      await waitForHydratedControl(control);
      await control.focus();
      await page.keyboard.press("Enter");
      await expect(heading).toBeVisible();

      const status = dialog
        .getByRole("region")
        .filter({ hasText: alt })
        .getByRole("status");

      await expect(status).toContainText("Preparing your picture since");
      await expect(dialog.getByText(alt)).toBeVisible();
      await expect(
        dialog.getByRole("button", { name: "Try again" }),
      ).toHaveCount(0);
      await page.screenshot({ path: info.outputPath("reloaded.png") });
      const failed = await advance(id, "fail");
      expect(failed.status).toBe("retry");
      const retry = dialog.getByRole("button", { name: "Try again" });
      await expect(retry).toBeFocused();
      await expect(status).toContainText("on our side");
      expect(
        await dialog.evaluate(
          (element) => element.scrollWidth <= element.clientWidth + 1,
        ),
      ).toBe(true);
      await page.screenshot({ path: info.outputPath("retry.png") });

      await page.route(
        "**/api/cms/media/finalize",
        async (route) => {
          expect(route.request().postDataJSON()).toEqual({ assetId: id });
          await advance(id, "begin", 2);
          const second = await advance(id, "fail", 2);
          expect(second.status).toBe("retry");
          await route.fulfill({
            status: 409,
            json: {
              asset: {
                id,
                status: "retry",
                reason: "service",
                since: new Date().toISOString(),
                next: "finish",
              },
            },
          });
        },
        { times: 1 },
      );

      const refreshed = page.waitForResponse((response) =>
        response.url().endsWith("/api/cms/media/status"),
      );

      await page.keyboard.press("Enter");
      await refreshed;
      await expect(retry).toBeFocused({ timeout: 5000 });

      const registration = page.waitForResponse((response) =>
        response.url().endsWith("/web-studio/api/web-studio/media/register"),
      );

      await page.keyboard.press("Enter");
      const added = await registration;
      expect(added.ok()).toBe(true);
      expect(registeredMediaSchema.parse(await added.json()).id).toBe(id);
      await expect(dialog).toBeHidden();

      const proof = await db.query(
        "select attempt_no::integer, verified_at is not null as verified from private.cms_media_intakes where asset_id=$1",
        [id],
      );

      expect(proof.rows).toEqual([{ attempt_no: 3, verified: true }]);
    } finally {
      release.resolve(true);
      await db.end();
    }
  });

  test("an editor recovers one picture across lost replies and reloads at all four steps", async ({
    browser,
    page,
  }) => {
    test.setTimeout(600_000);
    const path = "/web-studio/collections/media";
    await signInToStudio(page, path);
    await stopUnfinishedUploads(page);

    for (const address of UPLOAD_ADDRESSES) {
      const answer = await page.request.get(`${adminBaseURL}${address}`, {
        headers: NO_IDLE_CONNECTION,
        timeout: COLD_ROUTE_LIMIT_MS,
      });

      expect(answer.status(), address).toBeLessThan(500);
    }

    const alt = `Recovering ${Date.now()}`;

    const image = {
      name: "outreach.jpg",
      mimeType: "image/jpeg",
      buffer: await sharp({
        create: { width: 240, height: 320, channels: 3, background: "#764712" },
      })
        .jpeg()
        .toBuffer(),
    };

    const dialog = page.getByRole("dialog", { name: "Upload image" });

    const lost: string[] = [];
    const starts: string[] = [];

    const lose = async (pattern: string) => {
      await page.route(
        pattern,
        async (route) => {
          const reply = await route.fetch();
          expect(reply.ok()).toBe(true);

          if (pattern.endsWith("/start")) {
            const body = z
              .object({ assetId: z.guid() })
              .parse(await reply.json());

            starts.push(body.assetId);
          }

          lost.push(pattern);
          await route.abort("failed");
        },
        { times: 1 },
      );
    };

    const recover = async (
      title: string,
      name = "Upload image (1 unfinished)",
    ) => {
      const heading = dialog.getByRole("heading", { name: title });
      const found = page.getByRole("button", { name, exact: true });
      await expect(heading).toBeVisible();
      await expect(async () => {
        await page.reload();
        await waitForHydratedControl(
          page.getByRole("button", { name: /^Upload image/u }),
        );
      }).toPass({ timeout: 300_000 });
      await expect(found).toBeVisible({ timeout: 60_000 });
      await found.click();
      await expect(heading).toBeVisible();
      await expect(dialog.getByText(alt, { exact: true })).toBeVisible();
    };

    await lose("**/api/cms/media/start");
    await beginUpload(page, image, alt);
    await recover("Waiting for your image");
    const reviewer = await browser.newPage();

    try {
      await signInToStudio(reviewer, path, localLogin("reviewer"));

      const control = reviewer.getByRole("button", {
        name: "Upload image",
        exact: true,
      });

      await waitForHydratedControl(control);
      const checked = reviewer.waitForResponse("**/api/cms/media/status");
      await reviewer.evaluate(() => window.dispatchEvent(new Event("focus")));
      const response = await checked;
      expect(response.ok()).toBe(true);
      expect(await response.text()).not.toContain(alt);
      await control.click();
      await expect(reviewer.getByLabel("Image file")).toBeVisible();
      await expect(reviewer.getByText(alt)).toHaveCount(0);
    } finally {
      await reviewer.close();
    }

    await lose("**/storage/v1/object/upload/sign/**");
    await dialog.getByLabel("Choose the original image").setInputFiles(image);
    await dialog.getByRole("button", { name: "Send again" }).click();
    await recover("Your image arrived");

    await lose("**/api/cms/media/finalize");
    await dialog.getByRole("button", { name: "Finish adding" }).click();
    await recover("Ready to add to the library");

    await lose("**/web-studio/api/web-studio/media/register");
    await dialog.getByRole("button", { name: "Finish adding" }).click();
    await recover("Added to the library", "Upload image · Recent uploads");
    expect(lost).toHaveLength(4);

    const query = new URLSearchParams({ "where[alt][equals]": alt });

    const result = await page.request.get(
      `${adminBaseURL}/web-studio/api/media?${query}`,
      {
        headers: {
          ...(await writeHeaders(page, adminBaseURL)),
          ...NO_IDLE_CONNECTION,
        },
      },
    );

    expect(result.ok()).toBe(true);
    const { docs } = payloadListResponseSchema.parse(await result.json());
    expect(docs?.map((entry) => entry.id)).toEqual(starts);
  });

  test("a publisher qualifies an uploaded picture, sees both refusals and withdraws it from a live page", async ({
    page,
    browser,
  }, info) => {
    test.setTimeout(420_000);
    await signInToStudio(page, "/web-studio/collections/media");
    await stopUnfinishedUploads(page);
    const slug = `field-picture-${Date.now()}`;
    const alt = `Blue sky over field ${Date.now() % 10_000}`;

    const id = await uploadSky(page, alt);
    const site = await siteOf(page, adminBaseURL);
    const media = `${adminBaseURL}/web-studio/collections/media/${id}`;
    const api = `${adminBaseURL}/web-studio/api`;

    const panel = page.getByRole("region", {
      name: "Where this picture may be shown",
    });

    const headers = {
      ...(await writeHeaders(page, adminBaseURL)),
      ...NO_IDLE_CONNECTION,
    };

    async function withdraw(revision: number) {
      const changed = await page.request.post(
        `${api}/web-studio/media/answers`,
        {
          headers,
          data: {
            siteId: site,
            assetId: id,
            revision,
            action: "withdraw",
            reason: "rights",
          },
        },
      );

      expect(changed.status(), await changed.text()).toBe(200);
    }

    await page.goto(media);
    await expect(panel).toContainText("Needs review");
    await pictureViews(page, panel, info, "needs-review");
    await panel
      .getByRole("button", { name: "Answer the questions" })
      .first()
      .press("Enter");
    await expect(panel.getByRole("radio", { checked: true })).toHaveCount(0);
    await panel.getByRole("radio", { name: "We made it" }).press("Space");
    await panel.getByRole("radio", { name: "Yes" }).press("Space");
    await expect(panel.getByRole("checkbox")).toHaveCount(0);
    await panel.getByRole("button", { name: "Save answers" }).press("Enter");
    await expect(panel).toContainText("Blocked");
    await pictureViews(page, panel, info, "blocked");
    await confirmPicture(page, info);
    await pictureViews(page, panel, info, "allowed");

    const created = await page.request.post(`${api}/pages?draft=true`, {
      headers,
      data: {
        title: "A bright morning",
        slug,
        site,
        family: "standard",
        layout: [{ blockType: "hero", headline: "Early morning" }],
      },
    });

    expect(created.ok(), await created.text()).toBe(true);
    const pageId = createdDocResponseSchema.parse(await created.json()).doc.id;
    const edit = `${adminBaseURL}/web-studio/collections/pages/${pageId}`;

    async function publish() {
      await page.getByRole("button", { name: "Publish", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Publish page" });
      await dialog.getByRole("radio", { name: /^Listed/ }).click();
      await dialog.getByRole("button", { name: "Publish now" }).click();

      return dialog;
    }

    await pickPicture(page, edit, alt, panel);
    await pictureViews(page, panel.locator(".."), info, "picker");
    await panel
      .getByRole("button", { name: "Answer the questions" })
      .press("Enter");
    await panel
      .getByRole("radio", { name: "We were given permission to use it" })
      .press("Space");
    await page.route(
      "**/web-studio/api/web-studio/media/answers",
      (route) => route.fulfill({ status: 409 }),
      { times: 1 },
    );
    await panel.getByRole("button", { name: "Save answers" }).press("Enter");
    await expect(panel.getByRole("alert")).toContainText(
      "The answers changed.",
    );
    await expect(panel.getByRole("alert")).toBeFocused();
    await panel
      .getByRole("button", { name: "Cancel", exact: true })
      .press("Enter");
    await withdraw(2);
    const refused = await addPicture(page, panel, pageId);
    expect(refused.status()).toBe(400);
    const message = `“${alt}” can’t be used here. Permission was withdrawn. Choose another picture.`;
    expect(await refused.text()).toContain(message);
    const picker = panel.locator("..");
    const notice = picker.locator(':scope > [role="alert"]');
    await expect(notice).toBeVisible();
    await expect(notice).toHaveText(message);
    await pictureViews(page, picker, info, "save");
    await page.goto(media);
    await confirmPicture(page);
    await pickPicture(page, edit, alt, panel);
    expect((await addPicture(page, panel, pageId)).ok()).toBe(true);
    const field = page.locator("#field-layout__0__backgroundImage");
    const box = field.getByRole("combobox");
    const other = "Local CMS Demo Image";
    await box.fill(other);
    await expect(
      page.getByRole("option", { name: other }).first(),
    ).toBeVisible();
    await box.press("Enter");
    await expect(field.getByText(alt, { exact: true })).toBeVisible();
    await expect(field.getByTitle(other)).toHaveCount(0);
    await expect(
      page.getByRole("status").filter({ hasText: "Not on the page yet." }),
    ).toContainText(other);
    await page.getByRole("button", { name: "Cancel choice" }).press("Enter");
    await expect(box).toBeFocused();
    await expect(field.getByText(alt, { exact: true })).toBeVisible();
    await expect(
      page.locator('[data-ui-sdk-announcer][aria-live="polite"]'),
    ).toHaveText("Choice cancelled.");
    await withdraw(4);
    const dialog = await publish();
    const failure = dialog.getByRole("alert").filter({ hasText: message });
    await expect(failure).toBeFocused();
    await pictureViews(page, failure, info, "publish");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await page.goto(media);
    await confirmPicture(page);
    await page.goto(edit);
    await publish();
    await expect(
      page.getByRole("button", { name: "Withdraw", exact: true }),
    ).toBeVisible();

    await visitorPicture(page, browser, media, panel, slug, id, edit, info);
  });

  test("an editor uploads an image to the media library, sees its thumbnail from /api/media, previews it in a draft, edits its alt text and deletes it; signed out, its address is refused (WP6 rest, pull request 2)", async ({
    page,
    browser,
  }) => {
    await signInToStudio(page, "/web-studio/collections/media");
    await stopUnfinishedUploads(page);
    const stamp = `Uploaded ${Date.now()}`;

    const jpeg = await sharp({
      create: { width: 640, height: 480, channels: 3, background: "#2c70b8" },
    })
      .jpeg()
      .toBuffer();

    const registered = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname ===
          "/web-studio/api/web-studio/media/register" &&
        response.request().method() === "POST",
    );

    const dialog = await beginUpload(
      page,
      { name: "well.jpg", mimeType: "image/jpeg", buffer: jpeg },
      stamp,
    );

    const registration = await registered;
    expect(registration.status()).toBe(200);
    expect(registration.request().headers()["x-asym-tenant"]).toBeTruthy();
    const { id } = registeredMediaSchema.parse(await registration.json());
    await expect(dialog).toHaveCount(0);

    const thumbnail = page.locator(`img[src*="/api/media/${id}"]`).first();
    await expect(thumbnail).toBeVisible();

    const thumbnailRead = await page.request.get(
      `${adminBaseURL}/api/media/${id}?variant=w320`,
      { headers: NO_IDLE_CONNECTION },
    );

    expect(thumbnailRead.status()).toBe(200);
    expect(thumbnailRead.headers()["content-type"]).toMatch(/^image\//);

    const anonymous = await browser.newContext();

    try {
      const refused = await anonymous.request.get(
        `${adminBaseURL}/api/media/${id}?variant=w320`,
        { headers: NO_IDLE_CONNECTION },
      );

      expect(refused.status()).toBe(401);
    } finally {
      await anonymous.close();
    }

    const site = await siteOf(page, adminBaseURL);

    await page.goto(`${adminBaseURL}/web-studio/collections/media/${id}`);
    await confirmPicture(page);

    const draft = await page.request.post(
      `${adminBaseURL}/web-studio/api/pages?draft=true`,
      {
        headers: {
          ...(await writeHeaders(page, adminBaseURL)),
          ...NO_IDLE_CONNECTION,
        },
        data: {
          title: `Preview ${stamp}`,
          slug: `preview-${Date.now()}`,
          site,
          family: "standard",
          _status: "draft",
          layout: [
            {
              blockType: "media-feature",
              title: "From the field",
              media: id,
            },
          ],
        },
      },
    );

    expect(draft.ok(), await draft.text()).toBe(true);

    const pageId = String(
      createdDocResponseSchema.parse(await draft.json()).doc.id,
    );

    await page.goto(`${adminBaseURL}/web-studio/preview/pages/${pageId}`);
    const previewImage = page.locator(`img[src*="/api/media/${id}"]`).first();
    await expect(previewImage).toBeVisible();
    await expect
      .poll(() =>
        previewImage.evaluate((image) =>
          image instanceof HTMLImageElement ? image.naturalWidth : 0,
        ),
      )
      .toBeGreaterThan(0);

    await page.goto(`${adminBaseURL}/web-studio/collections/media/${id}`);
    const alt = page.getByRole("textbox", { name: /Alt/ });
    await expect(alt).toHaveValue(stamp);
    await alt.fill(`${stamp} edited`);

    const saved = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/web-studio/api/media/${id}` &&
        response.request().method() === "PATCH",
    );

    await page.getByRole("button", { name: /^Save$/ }).click();
    expect((await saved).status()).toBe(200);

    const deleted = await deleteDocument(page, adminBaseURL, "pages", pageId);

    expect(deleted.status()).toBe(200);
    await page.getByRole("button", { name: "Delete image" }).click();
    await page
      .getByRole("alertdialog", { name: "Delete this image?" })
      .getByRole("button", { name: "Delete" })
      .click();
    await page.waitForURL((url) =>
      url.pathname.endsWith("/web-studio/collections/media"),
    );
    await expect(
      page.getByRole("link", { name: `${stamp} edited` }),
    ).toHaveCount(0);

    const gone = await page.request.get(
      `${adminBaseURL}/api/media/${id}?variant=w320`,
      { headers: NO_IDLE_CONNECTION },
    );

    expect(gone.status()).toBe(404);
  });

  test("moves a published page branch through the real review dialog without mocks and preserves both menus", async ({
    browser,
    page,
  }, info) => {
    test.setTimeout(420_000);
    await signInToStudio(page);
    await page.setViewportSize({ width: 1440, height: 900 });

    const stamp = Date.now();
    const site = await siteOf(page, adminBaseURL);

    const headers = {
      ...(await writeHeaders(page, adminBaseURL)),
      ...NO_IDLE_CONNECTION,
    };

    const api = `${adminBaseURL}/web-studio/api/pages`;
    const parentSlug = `branch-parent-${stamp}`;
    const renamedSlug = `branch-moved-${stamp}`;
    const createdIds: string[] = [];
    const publishedIds: string[] = [];
    const childTitle = `Academy team ${stamp}`;
    const db = pictureDatabase();
    let menus: Awaited<ReturnType<typeof pairedMenuJourney>> | undefined;
    let formId: string | undefined;
    let picture: string | undefined;

    const publishSinglePage = async (id: string) => {
      await page.goto(`${adminBaseURL}/web-studio/collections/pages/${id}`);
      await page.getByRole("button", { name: "Publish", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Publish page" });
      await dialog.getByRole("radio", { name: /^Listed/ }).click();
      await dialog.getByRole("button", { name: "Publish now" }).click();
      await expect(
        page.getByRole("button", { name: "Withdraw", exact: true }),
      ).toBeVisible();
      publishedIds.push(id);
    };

    try {
      await db.connect();
      await db.query("SET ROLE anon");
      await page.goto(`${adminBaseURL}/web-studio/collections/media`);
      await stopUnfinishedUploads(page);
      picture = await uploadSky(page, `School garden ${stamp}`);
      await page.goto(
        `${adminBaseURL}/web-studio/collections/media/${picture}`,
      );
      await confirmPicture(page);

      const form = await page.request.post(
        `${adminBaseURL}/web-studio/api/forms`,
        {
          headers,
          data: { title: `Contact the team ${stamp}`, site },
        },
      );

      expect(form.status(), await form.text()).toBe(201);
      formId = String(createdDocResponseSchema.parse(await form.json()).doc.id);

      const home = await page.request.post(`${api}?draft=true`, {
        headers,
        data: {
          title: "Welcome to the school",
          slug: "home",
          site,
          family: "standard",
          layout: [{ blockType: "form", form: formId }],
        },
      });

      expect(home.ok(), await home.text()).toBe(true);

      const homeId = String(
        createdDocResponseSchema.parse(await home.json()).doc.id,
      );

      createdIds.push(homeId);
      await page.goto(`${adminBaseURL}/web-studio/collections/pages/${homeId}`);
      await page.getByRole("button", { name: "Publish", exact: true }).click();
      const held = page.getByRole("dialog", { name: "Publish page" });

      await expect(
        held.getByText(/form that can't receive messages yet/),
      ).toBeVisible();
      await expect(
        held.getByRole("button", { name: "Publish now" }),
      ).toBeDisabled();
      await held.getByRole("button", { name: "Go to form" }).press("Enter");
      await expect(held).toBeHidden();

      const removed = await page.request.patch(`${api}/${homeId}?draft=true`, {
        headers,
        data: {
          layout: [{ blockType: "hero", headline: "Welcome to the school" }],
        },
      });

      expect(removed.status(), await removed.text()).toBe(200);
      await publishSinglePage(homeId);

      const parentRes = await page.request.post(`${api}?draft=true`, {
        headers,
        data: {
          title: `Live Branch Parent ${stamp}`,
          slug: parentSlug,
          site,
          family: "standard",
          layout: [
            {
              blockType: "hero",
              headline: "At the school",
              backgroundImage: picture,
            },
            {
              blockType: "cards",
              items: [
                {
                  title: "Reading together",
                  text: "Volunteers read with each class.",
                },
              ],
            },
          ],
        },
      });

      expect(parentRes.ok(), await parentRes.text()).toBe(true);

      const parentId = String(
        createdDocResponseSchema.parse(await parentRes.json()).doc.id,
      );

      createdIds.push(parentId);

      const childRes = await page.request.post(`${api}?draft=true`, {
        headers,
        data: {
          title: childTitle,
          slug: "team",
          parentPage: parentId,
          site,
          family: "standard",
        },
      });

      expect(childRes.ok(), await childRes.text()).toBe(true);

      const childId = String(
        createdDocResponseSchema.parse(await childRes.json()).doc.id,
      );

      createdIds.push(childId);

      const grandchildRes = await page.request.post(`${api}?draft=true`, {
        headers,
        data: {
          title: `Live Branch Grandchild ${stamp}`,
          slug: "lead",
          parentPage: childId,
          site,
          family: "article",
          articleDate: "2026-11-12",
          layout: [
            { blockType: "rich-text", body: prose(pageVideo("Our first day")) },
          ],
        },
      });

      expect(grandchildRes.ok(), await grandchildRes.text()).toBe(true);

      const grandchildId = String(
        createdDocResponseSchema.parse(await grandchildRes.json()).doc.id,
      );

      createdIds.push(grandchildId);

      await publishSinglePage(parentId);
      await publishSinglePage(childId);
      await publishSinglePage(grandchildId);
      menus = await pairedMenuJourney(page, db, site, childId, childTitle);
      await menus.prepare(`/${parentSlug}/team`);

      await page.goto(
        `${adminBaseURL}/web-studio/collections/pages/${parentId}`,
      );

      const inspector = page.getByRole("complementary", { name: "Inspector" });

      const addressPart = inspector.getByRole("textbox", {
        name: "Address part",
      });

      const versionCount = inspector.locator(
        'dt:text-is("Versions including autosaves") + dd',
      );

      await expect(addressPart).toHaveValue(parentSlug);
      await expect(versionCount).toHaveText("1");
      await addressPart.fill(renamedSlug);

      const saveDraftButton = page.getByRole("button", {
        name: /^Save Draft$/i,
      });

      const savedDraft = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname ===
            `/web-studio/api/pages/${parentId}` &&
          response.request().method() === "PATCH",
      );

      await saveDraftButton.click();
      expect((await savedDraft).status()).toBe(200);
      await expect(page.getByText("Submitting...")).toBeHidden();
      await expect(saveDraftButton).toBeDisabled();
      await expect(versionCount).toHaveText("2");
      await expect(
        inspector.getByText("Older version public", { exact: true }),
      ).toBeVisible();
      await expect(
        inspector.getByText(
          `Live now: /${parentSlug}. After publishing: /${renamedSlug}.`,
        ),
      ).toBeVisible();

      const publishButton = page.getByRole("button", {
        name: "Publish",
        exact: true,
      });

      await expect(publishButton).toBeEnabled();
      await publishButton.click();
      const dialog = page.getByRole("dialog", { name: "Publish page" });
      await expect(dialog).toBeVisible();
      await expect(
        dialog.getByText("2 pages below it move with it"),
      ).toBeVisible();
      await expect(
        dialog.getByText(`/${parentSlug}`, { exact: true }),
      ).toBeVisible();
      await expect(
        dialog.getByText(`/${renamedSlug}`, { exact: true }),
      ).toBeVisible();
      await expect(
        dialog.getByText(`/${parentSlug}/team → /${renamedSlug}/team`),
      ).toBeVisible();
      await expect(
        dialog.getByText(
          `/${parentSlug}/team/lead → /${renamedSlug}/team/lead`,
        ),
      ).toBeVisible();
      await dialog.getByRole("radio", { name: /^Listed/ }).click();
      await menus.pair(dialog);

      const publication = page.waitForResponse(
        (reply) =>
          reply.request().method() === "POST" &&
          new URL(reply.url()).pathname.endsWith("/web-studio/publish"),
      );

      await dialog
        .getByRole("button", { name: "Publish and change 3 addresses" })
        .click();
      const paired = await publication;
      expect(paired.status(), await paired.text()).toBe(200);
      z.object({
        pageReleaseId: z.guid(),
        navigationReleaseId: z.guid(),
      }).parse(await paired.json());
      await expect(dialog).toBeHidden();
      await expect(
        inspector.getByText(`Web address: /${renamedSlug}`),
      ).toBeVisible();

      await page.goto(`${adminBaseURL}/web-studio/collections/pages`);
      await page
        .getByRole("button", { name: "Structure", exact: true })
        .click();
      await expect(
        page.getByText(`/${renamedSlug}/team`, { exact: true }),
      ).toBeVisible();
      await menus.verify(
        browser,
        info,
        `/${parentSlug}/team`,
        `/${renamedSlug}/team`,
      );

      const published = async (path: string) => {
        const result = await db.query(
          "select r.body from public.admit_public_request_v2($1,$2) a cross join lateral public.read_public_release($1,$2,a.release_id) r",
          ["give-hope-demo.localhost", path],
        );

        return z.tuple([z.object({ body: z.json() })]).parse(result.rows)[0]
          .body;
      };

      await expect(published(`/${renamedSlug}`)).resolves.toMatchObject({
        blocks: [
          { blockType: "hero", backgroundImageId: picture },
          { blockType: "cards", items: [{ title: "Reading together" }] },
        ],
      });
      const article = await published(`/${renamedSlug}/team/lead`);

      expect(article).toMatchObject({ articleDate: "2026-11-12" });
      expect(JSON.stringify(article)).toContain("Qx9_rBdf-H0");
    } catch (error) {
      await page
        .screenshot({ path: info.outputPath("branch-before-cleanup.png") })
        .catch(() => undefined);
      throw error;
    } finally {
      await db.end();

      const restored = await menus
        ?.restore(withdrawPublishedPage)
        .catch((error: unknown) => error);

      for (const id of [...publishedIds].reverse()) {
        await withdrawPublishedPage(
          page,
          `${adminBaseURL}/web-studio/collections/pages/${id}`,
          true,
        ).catch(() => undefined);
      }

      for (const id of [...createdIds].reverse()) {
        await deleteDocument(page, adminBaseURL, "pages", id).catch(
          () => undefined,
        );
      }

      await clearDemonstration(page, headers, formId, picture);
      expect(restored).toBeUndefined();
    }
  });

  test("a publisher resumes a large move after signing out and publishes all 252 addresses once", async ({
    page,
    browser,
  }) => {
    await signInToStudio(page);
    const stamp = Date.now();
    const before = `reports-${stamp}`;
    const after = `letters-${stamp}`;
    const id = await livePage(page, `Reports ${stamp}`);
    const children = await addPublishedChildren(id);
    const visitor = await browser.newPage();

    try {
      const saved = page.waitForResponse((r) => isSaveOf(r.request(), id));
      await page.getByRole("textbox", { name: "Address part" }).fill(after);
      await page.getByRole("button", { name: /^Save Draft$/i }).press("Enter");
      expect((await saved).status()).toBe(200);
      await expect(
        page.getByRole("button", { name: /^Save Draft$/i }),
      ).toBeDisabled();
      const trigger = studioButton(page, "Publish");
      const dialog = page.getByRole("dialog", { name: "Publish page" });

      const search = dialog.getByRole("textbox", {
        name: "Search affected pages",
      });

      await trigger.press("Enter");
      await expect(
        dialog.getByText("All pages are ready to publish."),
      ).toBeVisible();
      await search.fill("page-1");
      await expect(
        dialog.getByText("Showing 1–100 of 111 pages"),
      ).toBeVisible();

      const position = page.waitForResponse(
        (r) =>
          r.url().endsWith("/prepare-branch") &&
          z.object({ offset: z.int() }).parse(r.request().postDataJSON())
            .offset === 100,
      );

      await studioButton(dialog, "Next").press("Enter");
      expect((await position).status()).toBe(200);
      await expect(
        dialog.getByText("Showing 101–111 of 111 pages"),
      ).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await page.getByRole("button", { name: /account menu/ }).press("Enter");
      await page.getByRole("menuitem", { name: "Log out" }).press("Enter");
      await expect(page).toHaveURL(/^https?:\/\/[^/]+\/login(?:\?|$)/);
      await page.waitForLoadState("load");
      await signInToStudio(page, `/web-studio/collections/pages/${id}`);
      await trigger.press("Enter");
      await expect(search).toHaveValue("page-1");
      await expect(
        dialog.getByText("Showing 101–111 of 111 pages"),
      ).toBeVisible();
      await expect(
        dialog.getByRole("link", { name: "Field letter 199", exact: true }),
      ).toBeVisible();
      await dialog.getByRole("radio", { name: /^Listed/ }).press("Space");
      const confirmations: number[] = [];

      page.on("response", (r) => {
        if (
          r.request().method() === "POST" &&
          r.url().endsWith("/web-studio/publish")
        ) {
          confirmations.push(r.status());
        }
      });

      await studioButton(dialog, "Publish and change 252 addresses").press(
        "Enter",
      );
      await expect(dialog).toBeHidden();
      expect(confirmations).toEqual([200]);
      await checkMovedLetter(
        visitor,
        `/${before}/page-199`,
        `/${after}/page-199`,
      );
    } finally {
      await visitor.close();
      const db = pictureDatabase();

      try {
        await db.connect();
        await db.query(
          "delete from public.site_release_heads where doc_id=any($1::uuid[])",
          [children],
        );
      } finally {
        await db.end();
      }

      await withdrawPublishedPage(page, pageEditor(id), true);
      await deleteDocument(page, adminBaseURL, "pages", id);
    }
  });

  if (!process.env.CI) {
    test("an editor recovers an acknowledged draft in another browser and restores a private version without changing the public page @manual", async ({
      page,
      browser,
      playwright,
      launchOptions,
      channel,
      headless,
    }) => {
      const stamp = Date.now();
      const first = `Original ${stamp}`;
      const live = `Published ${stamp}`;
      const privateTitle = `Private ${stamp}`;
      const offline = `Offline ${stamp}`;
      const title = (tab: Page) => tab.getByRole("textbox", { name: /^Title/ });

      const session = await playwright.chromium.launch({
        ...launchOptions,
        channel,
        headless,
      });

      const save = async (tab: Page, id: string, value: string) => {
        const reply = tab.waitForResponse((r) => isSaveOf(r.request(), id));
        await title(tab).fill(value);
        await expect(
          tab.getByRole("button", { name: /^Save Draft$/i }),
        ).toBeEnabled();
        await title(tab).press("ControlOrMeta+s");
        const response = await reply;
        expect(response.status(), await response.text()).toBe(200);
        await expect(
          tab.getByRole("button", { name: /^Save Draft$/i }),
        ).toBeDisabled();
        await expect(title(tab)).toHaveValue(value);
      };

      const create = async () => {
        try {
          const editor = await session.newPage();
          await signInToStudio(editor);
          const id = await createDraftPage(editor, adminBaseURL, first);

          const prepared = await editor.request.patch(
            `${adminBaseURL}/web-studio/api/pages/${id}?draft=true&depth=0`,
            {
              headers: {
                ...(await writeHeaders(editor, adminBaseURL)),
                ...NO_IDLE_CONNECTION,
              },
              data: { title: live },
            },
          );

          expect(prepared.status(), await prepared.text()).toBe(200);
          await editor.goto(pageEditor(id));
          await expect(title(editor)).toHaveValue(live);
          await publishDraft(editor);
          await title(editor).fill(`Typing ${stamp}`);
          await expect.poll(() => documentTurns("pages", id)).toBe(1);
          await save(editor, id, privateTitle);
          await expect.poll(() => newestPageTitle(id)).toBe(privateTitle);
          await editor.context().setOffline(true);

          return id;
        } finally {
          await session.close();
        }
      };

      const id = await create();
      const visitor = await browser.newPage();

      const checkLive = async () => {
        const answer = await visitor.goto(`${publicOrigin}/original-${stamp}`);
        expect(answer?.status()).toBe(200);
        await expect(visitor.getByRole("heading", { level: 1 })).toHaveText(
          live,
        );
      };

      try {
        await checkLive();
        await signInToStudio(page, `/web-studio/collections/pages/${id}`);
        await expect(title(page)).toHaveValue(privateTitle);
        await expect(title(page)).not.toBeEditable();
        await takeOverEditing(page, "page");
        await expect(title(page)).toBeEditable();
        await page
          .getByRole("navigation", { name: "Document views" })
          .getByRole("link", { name: /^Versions/ })
          .press("Enter");
        await page
          .getByRole("link", { name: new RegExp(`^Compare ${first},`) })
          .press("Enter");

        const version = (heading: string) =>
          page
            .locator("section")
            .filter({
              has: page.getByRole("heading", { name: heading, exact: true }),
            })
            .last();

        await expect(version("Selected version")).toContainText(first);
        await expect(version("Current draft")).toContainText(privateTitle);
        await studioButton(page, "Restore as a new draft").press("Enter");
        const whoEdits = editingAnswer(page, "GET");
        await studioButton(page.getByRole("dialog"), "Confirm").press("Enter");
        await expect(page).toHaveURL(pageEditor(id));
        await whoEdits;
        await expect(title(page)).toHaveValue(first);
        await expect(title(page)).toBeEditable();
        await checkLive();
        await expect(
          page.locator('[data-lexical-editor="true"]').first(),
        ).toBeVisible();
        await page.context().setOffline(true);

        try {
          await title(page).fill(offline);
          await title(page).press("ControlOrMeta+s");
          await expect(editorBadge(page)).toHaveText("Save unconfirmed");
          await expect(title(page)).toHaveValue(offline);
        } finally {
          await page.context().setOffline(false);
        }

        await expect(page.locator('[data-ui-sdk-announcer=""]')).toHaveText(
          "Your changes are saved.",
        );
        await page.reload();
        await expect(title(page)).toHaveValue(offline);
        await checkLive();
      } finally {
        await visitor.close();
        await withdrawPublishedPage(page, pageEditor(id), true);
        await deleteDocument(page, adminBaseURL, "pages", id);
      }
    });
  }

  test("a publisher repairs a refused page in the editor and a visitor reads the corrected text", async ({
    page,
    browser,
  }) => {
    await signInToStudio(page);
    const stamp = Date.now();
    const words = `Supplies for the school ${stamp}`;
    const id = await createDraftPage(page, adminBaseURL, `Supplies ${stamp}`);
    const visitor = await browser.newPage();
    const base = { direction: "ltr", format: "", indent: 0, version: 1 };

    let node: JsonBodyObject = {
      type: "text",
      text: words,
      detail: 0,
      format: 0,
      mode: "normal",
      style: "",
      version: 1,
    };

    const levels = Math.floor(budgetLimit("page.textDepth") / 2);

    for (let level = 0; level < levels; level += 1) {
      const item = { ...base, type: "listitem", value: 1, children: [node] };
      node = {
        ...base,
        type: "list",
        listType: "bullet",
        tag: "ul",
        start: 1,
        children: [item],
      };
    }

    let published = false;

    try {
      const draft = await page.request.patch(
        `${adminBaseURL}/web-studio/api/pages/${id}?draft=true&depth=0`,
        {
          headers: {
            ...(await writeHeaders(page, adminBaseURL)),
            ...NO_IDLE_CONNECTION,
          },
          data: {
            content: { root: { ...base, type: "root", children: [node] } },
            legacyContentFallback: true,
          },
        },
      );

      expect(draft.status(), await draft.text()).toBe(200);
      await page.goto(pageEditor(id));
      await studioButton(page, "Publish").press("Enter");
      const dialog = page.getByRole("dialog", { name: "Publish page" });
      await dialog.getByRole("radio", { name: /^Listed/ }).press("Space");

      const failed = page.waitForResponse(
        (r) =>
          r.request().method() === "POST" &&
          r.url().endsWith("/web-studio/publish"),
      );

      await studioButton(dialog, "Publish now").press("Enter");
      expect((await failed).status()).toBe(400);
      await expect(
        page
          .getByText(
            "The body text has too many lists inside each other to publish. Move some of them out a level.",
            { exact: true },
          )
          .first(),
      ).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      const address = `${publicOrigin}/supplies-${stamp}`;
      expect((await visitor.goto(address))?.status()).toBe(404);
      const editor = page.getByRole("textbox", { name: "Body text" });
      await expect(editor.getByRole("list")).toHaveCount(levels);
      await editor.focus();
      await page.keyboard.press("Control+End");
      await page.keyboard.press("Control+Shift+Home");
      await expect
        .poll(() => page.evaluate(() => window.getSelection()?.toString()))
        .toBe(words);
      await page.keyboard.press("ArrowLeft");
      const saved = page.waitForResponse((r) => isSaveOf(r.request(), id));
      await page.keyboard.press("Backspace");
      await expect(editor.getByRole("list")).toHaveCount(levels - 1);
      expect((await saved).status()).toBe(200);
      await expect(editorBadge(page)).toHaveText("Autosaved draft");
      await publishDraft(page);
      published = true;
      expect((await visitor.goto(address))?.status()).toBe(200);
      await expect(visitor.getByRole("article")).toContainText(words);
    } finally {
      await visitor.close();
      await withdrawPublishedPage(page, pageEditor(id), published);
      await deleteDocument(page, adminBaseURL, "pages", id);
    }
  });

  if (!process.env.CI) {
    test("a publisher adds a page to the public menu by keyboard at 390 and 1440 pixels @manual", async ({
      page,
      browser,
    }) => {
      await signInToStudio(page);

      const { mainMenu, publishFixture, replaceItems, withdraw } =
        await menuFixtures(page);

      const stamp = Date.now();
      const title = `Newsletters ${stamp}`;
      const home = await publishFixture("Home");
      const id = await publishFixture(title);
      const visitor = await browser.newPage();
      const editor = `${adminBaseURL}/web-studio/collections/navigation/${mainMenu.id}`;
      const path = `/newsletters-${stamp}`;
      let published = false;

      const publishAtWidth = async (width: number) => {
        await replaceItems([
          {
            kind: "link",
            label: "Our work",
            href: "https://mission.example/work",
          },
        ]);
        await page.setViewportSize({ width, height: 960 });
        await visitor.setViewportSize({ width, height: 960 });
        await page.goto(pageEditor(id));
        await page
          .getByRole("link", {
            name: "Add to a menu — Main menu",
            exact: true,
          })
          .press("Enter");
        await expect(page).toHaveURL(editor);

        const label = page
          .getByRole("group", { name: "Menu items", exact: true })
          .getByRole("textbox", { name: "Label", exact: true })
          .last();

        await expect(label).toBeFocused();
        await expect(label).toHaveValue(title);

        const save = page.waitForResponse(
          (r) =>
            r.request().method() === "PATCH" &&
            new URL(r.url()).pathname ===
              `/web-studio/api/navigation/${mainMenu.id}`,
        );

        await studioButton(page, "Save").press("Enter");
        expect((await save).status()).toBe(200);
        await expect(studioButton(page, "Save")).toBeDisabled();
        await page
          .getByRole("link", { name: `Back to “${title}”` })
          .press("Enter");
        await expect(page).toHaveURL(pageEditor(id));

        const show = page.getByRole("link", {
          name: "Show in the menu — Main menu",
          exact: true,
        });

        await expect(show).toBeFocused();
        await show.press("Enter");
        await expect(label).toBeFocused();
        await studioButton(page, "Publish").press("Enter");

        const dialog = page.getByRole("dialog", {
          name: "Publish navigation",
        });

        const confirm = studioButton(dialog, "Publish now");
        await expect(confirm).toBeEnabled();
        await confirm.press("Enter");
        await expect(dialog).toBeHidden();
        await expect(studioButton(page, "Withdraw")).toBeVisible();
        published = true;
        expect((await visitor.goto(publicOrigin))?.status()).toBe(200);

        const navigation = visitor.getByRole("navigation", {
          name: "Main navigation",
        });

        const menu = await openVisitorMenu(visitor, navigation, width);
        const link = menu.getByRole("link", { name: title, exact: true });

        await expect(link).toBeVisible();
        await expect(link).toHaveAttribute("href", path);
        await withdraw("navigation", mainMenu.id);
        published = false;
      };

      try {
        await test.step("Post the menu link at 390px", () =>
          publishAtWidth(390));

        await test.step("Post the menu link at 1440px", () =>
          publishAtWidth(1440));
      } finally {
        await visitor.close();
        await withdraw("navigation", mainMenu.id, published);
        await replaceItems(mainMenu.items);
        await withdraw("page", id);
        await deleteDocument(page, adminBaseURL, "pages", id);
        await withdraw("page", home);
        await deleteDocument(page, adminBaseURL, "pages", home);
      }
    });
  }
});
