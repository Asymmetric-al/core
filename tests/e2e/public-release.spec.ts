import { writeFileSync } from "node:fs";
import nodePath from "node:path";
import { pageVideo, prose } from "../fixtures/existing-page-text";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";

import { AxeBuilder } from "@axe-core/playwright";
import { instant } from "@next/playwright";
import { expect, test } from "@playwright/test";
import type { Locator, Page, TestInfo } from "@playwright/test";
import { Client } from "pg";
import sharp from "sharp";
import { z } from "zod";

import type { DocumentReleaseHead } from "../../apps/admin/src/cms-ui/web-studio/collections/shared/document-workspace/use-document-release-head";
import { publishedPageURL } from "../../apps/admin/src/cms-ui/web-studio/collections/shared/document-workspace/use-published-page-url";
import { keepAs, lit } from "../unit/acceptance/issue-2680/harness";
import { insertRelease } from "../unit/acceptance/issue-2680/public-admission-fixture";
import {
  createGivingWorld,
  journeyAccounts,
  removeGivingWorld,
} from "./helpers/guest-giving";
import type { GivingWorld } from "./helpers/guest-giving";
import { waitForOverlayOpen } from "./helpers/overlay";
import {
  aboutBody,
  breakAdmission,
  databaseReads,
  EXTENSION_LIKE_PATHS,
  liveHeads,
  mendAdmission,
  onLocalServer,
  pageBody,
  PUBLIC_RELEASE_PORT,
  publicReadCounts,
  publishPlainPage,
  rawGet,
  releaseOrigin,
  restrictWorker,
  SEED_WORKER_PAGES,
  seedReleaseWorld,
  seedWorker,
  accountWayBackHost,
  withdrawPath,
  withFailingReleaseRead,
  withNoReleaseRow,
  WORDS,
} from "./helpers/public-release";
import type { ReleaseWorld } from "./helpers/public-release";
import { requireValue } from "./helpers/require-value";

const RESTRICTION_BOUND_MS = 2000;
const DB_URL = process.env.PUBLIC_RELEASE_E2E_DB_URL ?? "";
const SITE_NAME = "Harbor Light Mission";
const MENU_LABEL = "Where we serve";

declare global {
  interface Window {
    __releaseMarkup?: number;
    __publicSoftNavSentinel?: string;
    __pageTrailShifts?: string[];
  }
}

const layoutShiftEntrySchema = z.object({
  value: z.number(),
  hadRecentInput: z.boolean().optional(),
});

async function saveOptionalTrailShot(page: Page, filename: string) {
  const shotsDir = process.env.CMS_PAGE_TREE_SHOTS_DIR;

  if (!shotsDir) {
    return;
  }

  await page.screenshot({
    path: nodePath.join(shotsDir, filename),
    animations: "disabled",
  });
}

function saveOptionalTrailMetric(filename: string, content: string) {
  const shotsDir = process.env.CMS_PAGE_TREE_SHOTS_DIR;

  if (!shotsDir) {
    return;
  }

  writeFileSync(nodePath.join(shotsDir, filename), content, "utf-8");
}

function measureLayoutShift(entries: readonly string[]): number {
  let total = 0;

  for (const raw of entries) {
    const parsed = layoutShiftEntrySchema.parse(JSON.parse(raw));

    if (!parsed.hadRecentInput) {
      total += parsed.value;
    }
  }

  return total;
}

let db: Client;
let giving: GivingWorld;
let world: ReleaseWorld;
let givingReady = false;
let worldReady = false;
let menuRelease: string;

function requireLoopbackStorage() {
  const storage = new URL(
    "/storage/v1/object/cms-media",
    process.env.NEXT_PUBLIC_SUPABASE_URL,
  );

  const credential = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (
    !["127.0.0.1", "localhost", "[::1]"].includes(storage.hostname) ||
    storage.protocol !== "http:" ||
    !credential
  ) {
    throw new Error("The image fixture needs loopback Storage.");
  }

  return { storage, credential };
}

async function publishMediaFeaturePage(asset: string, pagePath: string) {
  const body = {
    ...aboutBody(asset),
    path: pagePath,
    slug: pagePath.slice(1),
    blocks: [
      {
        blockType: "media-feature",
        title: "Field report",
        mediaId: asset,
        mediaAlt: "A village well",
      },
    ],
  };

  const release = await insertRelease(db, world, {
    tenant: world.tenant,
    site: world.site,
    path: pagePath,
    kind: "page",
    body,
  });

  await db.query(
    "INSERT INTO public.media_uses(tenant_id,asset_id,release_id,created_by) VALUES ($1,$2,$3,$4)",
    [world.tenant, asset, release, world.user],
  );
}

async function tabUntilFocused(
  page: Page,
  target: Locator,
  maxPresses: number,
) {
  for (let presses = 0; presses < maxPresses; presses += 1) {
    const focused = await target.evaluate(
      (el) => el === document.activeElement,
    );

    if (focused) {
      return;
    }

    await page.keyboard.press("Tab");
  }
}

const at = (path: string) => `${releaseOrigin(world.host)}${path}`;

async function expectHome(page: Page) {
  await expect(
    page.getByRole("heading", { name: WORDS.homeHeadline }),
  ).toBeVisible();
}

test.beforeAll(async () => {
  if (!DB_URL) {
    throw new Error(
      "PUBLIC_RELEASE_E2E_DB_URL is not set: run this through `bun run test:e2e:public-release`, which reads it from the local Supabase stack.",
    );
  }

  db = new Client({ connectionString: DB_URL });
  await db.connect();
  giving = await createGivingWorld(db, journeyAccounts());
  givingReady = true;
  world = await seedReleaseWorld(db, giving);
  worldReady = true;
  await db.query("UPDATE public.sites SET name = $2 WHERE id = $1", [
    world.site,
    SITE_NAME,
  ]);
  menuRelease = await insertRelease(
    db,
    { user: world.user, assignment: world.assignment },
    {
      tenant: world.tenant,
      site: world.site,
      path: null,
      kind: "navigation",
      body: {
        label: "Main",
        items: [{ label: MENU_LABEL, href: "/about-us" }],
      },
    },
  );
});

async function siteReads() {
  return (await publicReadCounts(db, ["read_public_site"])).read_public_site;
}

async function setMenu(status: "live" | "withdrawn") {
  await db.query(
    `UPDATE public.site_release_heads
        SET status = $3, release_id = CASE WHEN $3 = 'live' THEN $4::uuid END,
            withdrawal_cause = CASE WHEN $3 = 'live' THEN NULL ELSE 'manual' END,
            head_revision = head_revision + 1, updated_at = now()
      WHERE tenant_id = $1 AND site_id = $2 AND doc_kind = 'navigation' AND menu_purpose = 'primary'`,
    [world.tenant, world.site, status, menuRelease],
  );
}

async function withTemporaryMenu(
  items: (
    | { label: string; href: string; prominent?: boolean }
    | { label: string; items: { label: string; href: string }[] }
  )[],
  inspect: () => Promise<void>,
) {
  await setMenu("withdrawn");

  const tempMenu = await insertRelease(
    db,
    { user: world.user, assignment: world.assignment },
    {
      tenant: world.tenant,
      site: world.site,
      path: null,
      kind: "navigation",
      body: { schemaVersion: 2, purpose: "primary", label: "Main", items },
    },
  );

  try {
    await inspect();
  } finally {
    await db.query(
      "DELETE FROM public.site_release_heads WHERE release_id = $1",
      [tempMenu],
    );
    await setMenu("live");
  }
}

async function setSite(status: "active" | "inactive") {
  await db.query("UPDATE public.sites SET status = $2 WHERE id = $1", [
    world.site,
    status,
  ]);
}

const ownAddress = (path: string) =>
  `https://${world.host}:${PUBLIC_RELEASE_PORT}${path}`;

test.afterAll(async () => {
  if (givingReady) {
    await removeGivingWorld(db, giving);
  }

  if (worldReady) {
    await db.query("DELETE FROM auth.users WHERE id = $1", [world.user]);
  }

  await db?.end();
});

test("the donor optimizer accepts a bundled PNG and rejects custody media before fetching it", async () => {
  const optimize = (path: string) =>
    rawGet(
      world.host,
      `/_next/image?url=${encodeURIComponent(path)}&w=640&q=75`,
    );

  const good = await optimize("/_next/static/media/optimizer-control.png");
  expect(good.status).toBe(200);
  expect(good.headers["content-type"]).toMatch(/^image\//);
  const path = `/api/media/${randomUUID()}`;

  for (const url of [path, `${path}?variant=w960`]) {
    const denied = await optimize(url);
    expect(denied.status).toBe(400);
    expect(denied.body).toContain('"url" parameter is not allowed');
  }
});

test("the Site's home page is served at / from its live release, with its action written as the address the parse step judged", async ({
  page,
}) => {
  const response = await page.goto(at("/"));
  expect(response?.status()).toBe(200);
  await expectHome(page);
  await expect(
    page.locator("#main-content").getByRole("link", { name: WORDS.homeAction }),
  ).toHaveAttribute("href", "/about-us");
  expect(response?.headers()["x-robots-tag"]).toBeUndefined();
});

test("a page renders its seven blocks through the registry: stored markup stays text, links come from the parse step, published images use custody paths and an unknown block is dropped", async ({
  page,
}) => {
  const response = await page.goto(at("/about-us"));
  expect(response?.status()).toBe(200);
  await expect(page).toHaveTitle(new RegExp(WORDS.aboutTitle));
  const main = page.locator("#main-content");
  await expect(
    main.getByRole("heading", { level: 1, name: WORDS.aboutTitle }),
  ).toBeVisible();
  await expect(main.getByText(WORDS.aboutSummary)).toBeVisible();

  for (const heading of [
    WORDS.aboutHero,
    WORDS.richHeading,
    WORDS.featureTitle,
    WORDS.ctaHeadline,
    "Questions",
    "Our reach",
  ]) {
    await expect(main.getByRole("heading", { name: heading })).toBeVisible();
  }

  await expect(main.getByText(WORDS.richParagraph)).toBeVisible();
  await expect(main.getByText(WORDS.faqAnswer)).toBeVisible();
  await expect(main.getByText(WORDS.statLabel)).toBeVisible();
  await expect(main.getByText(WORDS.quote)).toBeVisible();
  expect(await page.evaluate(() => window.__releaseMarkup)).toBeUndefined();
  await expect(main.locator("b, iframe")).toHaveCount(0);
  await expect(
    main.getByRole("img", { name: "A team at work" }),
  ).toHaveAttribute("src", /^\/api\/media\/[0-9a-f-]{36}\?variant=w1600$/);
  await expect(
    main.getByRole("img", { name: "Workers in the field" }),
  ).toHaveAttribute("src", /^\/api\/media\/[0-9a-f-]{36}\?variant=w960$/);
  const outside = main.getByRole("link", { name: WORDS.outsideLink });
  await expect(outside).toHaveAttribute("href", "https://example.org/partners");
  await expect(outside).toHaveAttribute("target", "_blank");
  await expect(outside).toHaveAttribute("rel", /noopener/);
  await expect(main.getByText(WORDS.scriptLink)).toBeVisible();
  await expect(main.getByRole("link", { name: WORDS.scriptLink })).toHaveCount(
    0,
  );
  await expect(
    main.getByRole("link", { name: WORDS.ctaLabel }),
  ).toHaveAttribute("href", "/checkout?fund=general");
});

test("typed video loads a private player only on request and keeps a usable link", async ({
  page,
}, info) => {
  const path = "/library-visit";
  const title = "A visit to the library";

  const video = pageVideo(title, "youtube", 83);

  const secondVideo = {
    ...pageVideo("Our reading group", "vimeo", 83),
    hash: "aabbcc1234",
    disposition: "equivalent",
  };

  const block = (node: typeof video) => ({
    blockType: "rich-text",
    body: prose(node),
  });

  await insertRelease(db, world, {
    tenant: world.tenant,
    site: world.site,
    path,
    kind: "page",
    body: pageBody({
      title: "Community news",
      path,
      blocks: [block(video), block(secondVideo)],
    }),
  });

  const hosts =
    /^https?:\/\/(?:[a-z0-9.-]+\.)?(?:youtube(?:-nocookie)?\.com|youtu\.be|ytimg\.com|googlevideo\.com|vimeo\.com|vimeocdn\.com)\//i;

  const requests: { url: string; referrer: string | undefined }[] = [];
  await page.context().route(hosts, async (route) => {
    const request = route.request();
    requests.push({
      url: request.url(),
      referrer: request.headers().referer,
    });

    if (new URL(request.url()).hostname === "player.vimeo.com") {
      await route.abort("failed");

      return;
    }

    await route.fulfill({
      contentType: "text/html",
      body: `<p>Loading</p><script>localStorage.setItem("seen", "yes"); document.querySelector("p").textContent = "Playing from " + origin;</script>`,
    });
  });

  const response = await page.goto(at(path));
  const headers = response?.headers();
  expect(headers?.["referrer-policy"]).toBe("strict-origin-when-cross-origin");
  expect(
    headers?.["content-security-policy-report-only"]?.split("; "),
  ).toContain(
    "frame-src https://www.youtube-nocookie.com https://player.vimeo.com",
  );
  const article = page.getByRole("article");
  const play = article.getByRole("button", { name: "Play video" });
  await expect(play).toHaveCount(2);
  await expect(article.locator("iframe,img,video")).toHaveCount(0);
  await expect(article.getByText(/YouTube receives data/)).toBeVisible();
  await expect(
    article.getByRole("link", { name: "Watch on YouTube" }),
  ).toHaveAttribute(
    "href",
    "https://www.youtube.com/watch?v=Qx9_rBdf-H0&t=83s",
  );

  for (const width of [390, 820, 1440]) {
    await page.setViewportSize({ width, height: 1050 });
    await page.screenshot({
      path: info.outputPath(`video-public-${width}.png`),
      fullPage: true,
    });
  }

  const scan = await new AxeBuilder({ page })
    .include("article")
    .withTags(["wcag2a", "wcag2aa"])
    .analyze();

  expect(
    scan.violations.filter(
      (v) => v.impact === "critical" || v.impact === "serious",
    ),
  ).toEqual([]);
  expect(requests).toEqual([]);
  await play.first().press("Enter");
  const frame = article.getByTitle(title);
  await expect(frame).toBeFocused();
  await expect(frame).toHaveAttribute(
    "sandbox",
    "allow-scripts allow-same-origin allow-presentation",
  );
  await expect(
    frame
      .contentFrame()
      .getByText("Playing from https://www.youtube-nocookie.com"),
  ).toBeVisible();
  await expect
    .poll(() => requests)
    .toEqual([
      {
        url: "https://www.youtube-nocookie.com/embed/Qx9_rBdf-H0?start=83",
        referrer: `${new URL(at("/")).origin}/`,
      },
    ]);

  for (const width of [320, 390, 820, 1440]) {
    await page.setViewportSize({ width, height: 1050 });
    const box = await frame.boundingBox();
    expect(box && box.width / box.height).toBeCloseTo(16 / 9, 2);
    expect(box?.width).toBeLessThanOrEqual(width);
  }

  await play.press("Space");
  await expect(article.getByTitle("Our reading group")).toHaveAttribute(
    "src",
    "https://player.vimeo.com/video/123456789?h=aabbcc1234&dnt=1#t=83s",
  );
  await expect
    .poll(() => requests[1]?.url.split("#")[0])
    .toBe("https://player.vimeo.com/video/123456789?h=aabbcc1234&dnt=1");
  await expect(
    article.getByRole("link", { name: "Watch on Vimeo" }),
  ).toBeVisible();
  await expect(article.getByText("Our reading group")).toBeVisible();
  await expect(
    article.getByRole("link", { name: "Watch on YouTube" }),
  ).toBeVisible();
});

test("cards and questions work with the keyboard", async ({ page }, info) => {
  const path = "/reading-together";

  await insertRelease(db, world, {
    tenant: world.tenant,
    site: world.site,
    path,
    kind: "page",
    body: pageBody({
      path,
      title: "Projects",
      blocks: [
        {
          schemaVersion: 1,
          blockType: "cards",
          heading: "How to help",
          introduction: "Join a local team.",
          items: [
            {
              title: "A place to read",
              text: "Our library opens this spring.",
              buttonLabel: "Read our story",
              buttonHref: "/about-us",
              openInNewTab: true,
            },
            { title: "مدرسة القرية", text: "كتب للأطفال في المدرسة المحلية" },
            { title: "社区活动", text: "每周我们一起阅读，学习和分享故事。" },
          ],
        },
        {
          schemaVersion: 1,
          blockType: "faq",
          heading: "Common questions",
          items: [
            { question: "Can I help?", answer: "Yes, please get in touch." },
          ],
        },
        {
          schemaVersion: 1,
          blockType: "impact-stats",
          heading: "In our community",
          items: [
            {
              label: "Books shared",
              value: "Over 800",
              description: "Since last summer",
            },
          ],
        },
      ],
    }),
  });

  await page.goto(at(path));
  const article = page.getByRole("main").getByRole("article");
  await expect(page.locator("article")).toHaveCount(1);
  await expect(article.getByRole("listitem")).toHaveCount(3);
  await expect(
    article.getByRole("heading", { name: "社区活动", level: 3 }),
  ).toBeVisible();
  await expect(
    article.getByRole("link", { name: /read our story/i }),
  ).toHaveAttribute("target", "_blank");
  const question = article.getByText("Can I help?");
  await question.focus();
  await page.keyboard.press("Enter");
  await expect(article.getByText("Yes, please get in touch.")).toBeVisible();
  await expect(article.getByText("Over 800")).toBeVisible();

  for (const width of [320, 390, 820, 1440]) {
    await page.setViewportSize({ width, height: 1050 });
    expect(
      await article.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: info.outputPath(`cards-public-${width}.png`),
      fullPage: true,
    });
  }

  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });

  await page.setViewportSize({ width: 640, height: 900 });
  expect(
    await article.evaluate(
      (element) => element.scrollWidth <= element.clientWidth,
    ),
  ).toBe(true);

  const scan = await new AxeBuilder({ page })
    .include("article")
    .withTags(["wcag2a", "wcag2aa"])
    .analyze();

  expect(
    scan.violations.filter(
      (v) => v.impact === "critical" || v.impact === "serious",
    ),
  ).toEqual([]);
});

async function checkPublicPicture(
  page: Page,
  change: "contained" | "permission",
) {
  const asset = randomUUID();
  const objectKey = `${world.tenant}/${asset}/w960.png`;
  const { storage, credential } = requireLoopbackStorage();
  const headers = { apikey: credential, Authorization: `Bearer ${credential}` };
  const width = 960;
  const height = 540;

  const png = await sharp({
    create: { width, height, channels: 3, background: "#275b7b" },
  })
    .png()
    .toBuffer();

  const uploaded = await fetch(`${storage.href}/${objectKey}`, {
    method: "POST",
    redirect: "error",
    headers: { ...headers, "Content-Type": "image/png" },
    body: png,
  });

  expect(uploaded.status).toBe(200);

  try {
    const variant = {
      key: objectKey,
      width,
      height,
      byte_size: png.length,
      mime_type: "image/png",
    };

    await db.query(
      `INSERT INTO public.media_assets
      (id,tenant_id,status,declared_byte_size,declared_mime_type,mime_type,content_hash,master_key,byte_size,width,height,variants,created_by)
      VALUES ($1,$2,'ready',$3,'image/png','image/png',$4,$5,$3,$8,$9,$6::jsonb,$7)`,
      [
        asset,
        world.tenant,
        png.length,
        createHash("sha256").update(png).digest("hex"),
        objectKey,
        JSON.stringify({ w960: variant }),
        world.user,
        width,
        height,
      ],
    );

    const path = `/field-report-${change}`;
    const src = `/api/media/${asset}?variant=w960`;
    await publishMediaFeaturePage(asset, path);
    await page.goto(at(path));
    const image = page.getByRole("img", { name: "A village well" });
    await expect(image).toHaveAttribute("src", src);
    await image.scrollIntoViewIfNeeded();
    await expect
      .poll(() =>
        image.evaluate((el) =>
          el instanceof HTMLImageElement ? el.naturalWidth : 0,
        ),
      )
      .toBe(width);
    const live = await rawGet(world.host, src);
    expect(live.status).toBe(200);
    expect(live.headers["cache-control"]).toBe("private, no-cache");
    expect(live.headers.etag).toBeTruthy();

    const validator = {
      "If-None-Match": requireValue(live.headers.etag, "live etag header"),
    };

    expect((await rawGet(world.host, src, validator)).status).toBe(304);
    expect((await rawGet(giving.hosts.siteB, src, validator)).status).toBe(404);

    if (change === "permission") {
      await db.query(
        `insert into private.cms_media_site_uses(tenant_id,site_id,locale,asset_id,revision,continuous_from_revision,action,withdrawal_reason,actor_id,assignment_id)
        values($1,$2,'en',$3,1,1,'withdraw','rights',$4,$5)`,
        [world.tenant, world.site, asset, world.user, world.assignment],
      );
      expect((await rawGet(world.host, src)).status).toBe(404);
      expect((await rawGet(world.host, path)).status).toBe(200);

      return (await rawGet(world.host, src, validator)).status;
    }

    await withdrawPath(db, world, path);
    expect((await rawGet(world.host, src, validator)).status).toBe(404);
    await publishMediaFeaturePage(asset, "/field-report-again");
    expect((await rawGet(world.host, src)).status).toBe(200);
    expect(
      (
        await db.query(
          "UPDATE public.media_assets SET status='contained' WHERE tenant_id=$1 AND id=$2",
          [world.tenant, asset],
        )
      ).rowCount,
    ).toBe(1);

    return (await rawGet(world.host, src, validator)).status;
  } finally {
    const removed = await fetch(storage, {
      method: "DELETE",
      redirect: "error",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ prefixes: [objectKey] }),
    });

    expect(removed.ok).toBe(true);
  }
}

test("a public release image revalidates on its organization host and stops serving when withdrawn or contained", async ({
  page,
}) => {
  expect(await checkPublicPicture(page, "contained")).toBe(404);
});

test("a public release image refuses the saved validator as soon as permission for this website is withdrawn", async ({
  page,
}) => {
  expect(await checkPublicPicture(page, "permission")).toBe(404);
});

test("a link-only page is served with X-Robots-Tag noindex", async ({
  page,
}) => {
  const response = await page.goto(at("/shared-by-link"));
  expect(response?.status()).toBe(200);
  expect(response?.headers()["x-robots-tag"]).toBe("noindex");
  await expect(
    page.getByRole("heading", { name: WORDS.linkOnlyHeadline }),
  ).toBeVisible();
});

test("a page load reads admission once, each prefetch that reaches the Site reads it once, and a page on the catch-all is reached only at navigation, with one read", async ({
  page,
}) => {
  const origin = releaseOrigin(world.host);
  const passed: { path: string; prefetch: boolean }[] = [];
  const inFlightRequests = new Set<object>();
  page.on("request", (request) => {
    if (request.url().startsWith(origin)) {
      inFlightRequests.add(request);
    }
  });
  page.on("requestfinished", (request) => {
    inFlightRequests.delete(request);
  });
  page.on("requestfailed", (request) => {
    inFlightRequests.delete(request);
  });
  await page.route(`${origin}/**`, async (route) => {
    const url = new URL(route.request().url());

    if (url.pathname.startsWith("/_next/")) {
      await route.continue();

      return;
    }

    if (
      url.pathname !== "/" &&
      url.pathname !== "/privacy" &&
      !url.pathname.startsWith("/about-us")
    ) {
      await route.abort();

      return;
    }

    passed.push({
      path: url.pathname,
      prefetch: route.request().headers()["next-router-prefetch"] === "1",
    });

    await route.continue();
  });

  const reached = (path: string) =>
    passed.filter((request) => request.path.startsWith(path));

  const readsSince = async (before: { admit_public_request: number }) =>
    (await databaseReads(db)).admit_public_request -
    before.admit_public_request;

  expect((await rawGet(world.host, "/")).status).toBe(200);
  expect((await rawGet(world.host, "/about-us")).status).toBe(200);
  const before = await databaseReads(db);
  const response = await page.goto(at("/"));
  expect(response?.status()).toBe(200);
  await expectHome(page);
  await expect
    .poll(
      () => reached("/privacy").filter((request) => request.prefetch).length,
      { timeout: 15_000 },
    )
    .toBeGreaterThan(0);
  await expect.poll(() => inFlightRequests.size, { timeout: 15_000 }).toBe(0);
  expect(reached("/about-us")).toHaveLength(0);
  await expect
    .poll(() => readsSince(before), {
      message: `requests that reached the Site: ${JSON.stringify(passed)}`,
    })
    .toBe(passed.length);
  await page
    .locator("#main-content")
    .getByRole("link", { name: WORDS.homeAction })
    .click();
  await expect(
    page.getByRole("heading", { level: 1, name: WORDS.aboutTitle }),
  ).toBeVisible();
  expect(reached("/about-us")).toEqual([
    { path: "/about-us", prefetch: false },
  ]);
  await expect.poll(() => inFlightRequests.size, { timeout: 15_000 }).toBe(0);
  await expect
    .poll(() => readsSince(before), {
      message: `requests that reached the Site: ${JSON.stringify(passed)}`,
    })
    .toBe(passed.length);
  const refusedBefore = await databaseReads(db);
  expect((await rawGet(world.host, "/never-published")).status).toBe(404);
  expect(await readsSince(refusedBefore)).toBe(1);
  const coldPath = "/cold-admission-check";
  await publishPlainPage(db, world, coldPath, "Cold Admission Check");
  const coldBefore = await databaseReads(db);
  expect((await rawGet(world.host, coldPath)).status).toBe(200);
  expect(await readsSince(coldBefore)).toBe(2);
  const warmBefore = await databaseReads(db);
  expect((await rawGet(world.host, coldPath)).status).toBe(200);
  expect(await readsSince(warmBefore)).toBe(1);
});

test("a refused address answers 404 and reads no body", async () => {
  const before = await databaseReads(db);
  expect((await rawGet(world.host, "/missing")).status).toBe(404);
  expect((await databaseReads(db)).read_public_release).toBe(
    before.read_public_release,
  );
});

test("a path the proxy skips, sent with a forged live release ID after that release's page was read, renders nothing and reads nothing", async () => {
  const warm = await rawGet(world.host, "/about-us");
  expect(warm.status).toBe(200);
  expect(warm.body).toContain(WORDS.aboutSummary);
  const before = await databaseReads(db);
  const beforeSite = await siteReads();

  for (const path of [
    "/maplibre/about-us",
    "/maplibre/missing-asset.png",
    "/og-image.png",
  ]) {
    const forged = await rawGet(world.host, path, {
      "x-asym-release-id": world.releases.about,
      "x-asym-pathname": "/",
      "x-asym-site-chrome":
        "v1.9999999999.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    });

    expect(forged.body, path).not.toContain(WORDS.aboutSummary);
    expect(forged.body, path).not.toContain(SITE_NAME);
    expect(forged.body, path).not.toContain(MENU_LABEL);
  }

  expect(await databaseReads(db)).toEqual(before);
  expect(await siteReads()).toBe(beforeSite);
});

test("a root file name no file holds runs the proxy as any page path does: sent with a forged live release ID, it answers 404 with the Site's own not-found page, not the page it forged, and reads no body (the Site's not-found page replaced the empty body, AL-2680 4e part 2b)", async () => {
  const before = await databaseReads(db);

  const forged = await rawGet(world.host, "/about-us.json", {
    "x-asym-release-id": world.releases.about,
  });

  expect(forged.status).toBe(404);
  expect(forged.headers["x-robots-tag"]).toBe("noindex");
  expect(forged.body).toContain("Page not found");
  expect(forged.body).not.toContain(WORDS.aboutSummary);
  expect((await databaseReads(db)).read_public_release).toBe(
    before.read_public_release,
  );
});

test("on Core's own name, a mistyped address answers 404 with the application's not-found page, from the production build, with no admission and no body read", async ({
  page,
}) => {
  const before = await databaseReads(db);

  for (const path of [
    "/missing-on-cores-name",
    "/favicon.ico",
    "/about-us",
    "/help/not-found",
    "/help/site-not-found",
  ]) {
    const raw = await rawGet("localhost", path);
    expect(raw.status, path).toBe(404);
    expect(raw.headers["cache-control"], path).toBe("no-store");
    expect(raw.body, path).toContain('<meta name="robots" content="noindex"/>');
    expect(raw.body, path).not.toContain("Go to the donor portal");
    expect(raw.body, path).not.toContain(WORDS.aboutSummary);
  }

  expect(await databaseReads(db)).toEqual(before);

  const response = await page.goto(
    `${releaseOrigin("localhost")}/missing-on-cores-name`,
  );

  expect(response?.status()).toBe(404);
  expect(response?.request().redirectedFrom()).toBeNull();
  expect(new URL(page.url()).pathname).toBe("/missing-on-cores-name");
  await expect(page).toHaveTitle("Page not found");
  const main = page.getByRole("main");
  await expect(
    main.getByRole("heading", { level: 1, name: "Page not found" }),
  ).toBeVisible();
  await expect(
    main.getByRole("link", { name: "Go to the home page" }),
  ).toHaveAttribute("href", "/");
  await expect(page.locator("#__next_error__")).toHaveCount(0);
});

test("the header and footer name the served Site and its menu leads to its pages; nothing names Core; the page names itself with its own address; and one read of the Site serves them all", async ({
  page,
}) => {
  await rawGet(world.host, "/about-us");
  const before = await siteReads();
  const raw = await rawGet(world.host, "/about-us");
  expect(raw.status).toBe(200);
  expect((await siteReads()) - before).toBe(1);
  expect(raw.body).toContain(
    `<link rel="canonical" href="${ownAddress("/about-us")}"/>`,
  );

  for (const [path, expectedTitle] of [
    ["/privacy", "Privacy Policy"],
    ["/terms", "Terms of Service"],
    ["/cookies", "Cookie Policy"],
  ] as const) {
    const legal = await rawGet(world.host, path);
    expect(legal.status, path).toBe(200);
    expect(legal.body, path).not.toContain('rel="canonical"');
    expect(legal.body, path).not.toContain('property="og:url"');
    expect(legal.body, path).toContain(`<title>${expectedTitle}</title>`);
    expect(legal.body, path).not.toMatch(/<title>[^<]*give ?hope/i);
    expect(legal.body, path).not.toMatch(
      /property="og:site_name"[^>]*give ?hope/i,
    );
  }

  const response = await page.goto(at("/about-us"));
  expect(response?.status()).toBe(200);
  await expect(page).toHaveTitle(`${WORDS.aboutTitle} | ${SITE_NAME}`);
  const banner = page.getByRole("banner");
  await expect(banner.getByRole("link", { name: SITE_NAME })).toHaveAttribute(
    "href",
    "/",
  );
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  await expect(nav.getByRole("link", { name: MENU_LABEL })).toHaveAttribute(
    "href",
    "/about-us",
  );
  const footer = page.getByRole("contentinfo");
  await expect(footer).toContainText(SITE_NAME);

  for (const region of [banner, footer]) {
    await expect(region).not.toContainText(/give ?hope/i);
  }

  await expect(page.locator('meta[property="og:site_name"]')).toHaveAttribute(
    "content",
    SITE_NAME,
  );
  await expect(page.locator("h1")).toHaveCount(1);
});

test("a withdrawn menu leaves the header on the next request, the page and the Site's name still served from warm caches", async () => {
  expect((await rawGet(world.host, "/about-us")).body).toContain(MENU_LABEL);
  expect((await rawGet(world.host, "/about-us")).body).toContain(MENU_LABEL);
  await setMenu("withdrawn");

  try {
    const next = await rawGet(world.host, "/about-us");
    expect(next.status).toBe(200);
    expect(next.body).toContain(WORDS.aboutSummary);
    expect(next.body).toContain(SITE_NAME);
    expect(next.body).not.toContain(MENU_LABEL);
  } finally {
    await setMenu("live");
  }

  expect((await rawGet(world.host, "/about-us")).body).toContain(MENU_LABEL);
});

test("a withdrawn home page takes the Site's name and menu out of every other page's header and footer on the next request", async () => {
  expect((await rawGet(world.host, "/about-us")).body).toContain(SITE_NAME);
  await withdrawPath(db, world, "/");

  try {
    const next = await rawGet(world.host, "/about-us");
    expect(next.status).toBe(200);
    expect(next.body).toContain(WORDS.aboutSummary);
    expect(next.body).not.toContain(SITE_NAME);
    expect(next.body).not.toContain(MENU_LABEL);
  } finally {
    await db.query(
      `UPDATE public.site_release_heads
          SET status = 'live', release_id = $4, withdrawal_cause = NULL,
              head_revision = head_revision + 1, updated_at = now()
        WHERE tenant_id = $1 AND site_id = $2 AND path = $3`,
      [world.tenant, world.site, "/", world.releases.home],
    );
  }

  expect((await rawGet(world.host, "/about-us")).body).toContain(SITE_NAME);
});

test("an inactive Site answers the empty 404 everywhere on the next request, its not-found page and name included", async () => {
  expect((await rawGet(world.host, "/about-us")).status).toBe(200);
  await setSite("inactive");

  try {
    for (const path of [
      "/about-us",
      "/never-published",
      "/home",
      "/home/",
      "/help/site-not-found",
      "/help/site-not-found/",
      "/privacy",
      "/workers",
      "/admin",
      "/missionaries",
    ]) {
      const next = await rawGet(world.host, path);
      expect(next.status, path).toBe(404);
      expect(next.body, path).toBe("");
      expect(next.headers["cache-control"], path).toBe("no-store");
      expect(next.headers["x-robots-tag"], path).toBe("noindex");
      expect(next.headers.location, path).toBeUndefined();
    }
  } finally {
    await setSite("active");
  }

  expect((await rawGet(world.host, "/about-us")).status).toBe(200);
});

test("a path the Site does not hold answers 404 with the Site's own not-found page inside its layout, noindex and no-store, with the way home, and reads no body", async ({
  page,
}) => {
  const before = await databaseReads(db);
  const raw = await rawGet(world.host, "/never-published");
  expect(raw.status).toBe(404);
  expect(raw.headers["cache-control"]).toBe("no-store");
  expect(raw.headers["x-robots-tag"]).toBe("noindex");
  expect(raw.body).toContain('<meta name="robots" content="noindex"/>');
  expect(raw.body).toContain(SITE_NAME);
  expect(raw.body).not.toContain('rel="canonical"');
  const after = await databaseReads(db);
  expect(after.read_public_release).toBe(before.read_public_release);
  expect(after.admit_public_request - before.admit_public_request).toBe(1);
  const response = await page.goto(at("/never-published"));
  expect(response?.status()).toBe(404);
  expect(new URL(page.url()).pathname).toBe("/never-published");
  await expect(page).toHaveTitle("Page not found");
  const main = page.locator("#main-content");
  await expect(
    main.getByRole("heading", { level: 1, name: "Page not found" }),
  ).toBeVisible();
  await expect(
    main.getByRole("link", { name: "Go to the home page" }),
  ).toHaveAttribute("href", "/");
  await expect(
    page.getByRole("banner").getByRole("link", { name: SITE_NAME }),
  ).toBeVisible();
  await expect(page.locator("h1")).toHaveCount(1);
  await expect(page.locator("#__next_error__")).toHaveCount(0);
});

test("a Site that has published nothing answers 404 with a plain not-found page at its home page and at every path, tells no visitor its name and reads no body (AL-1343)", async ({
  page,
}) => {
  const host = giving.hosts.siteB;

  const site = requireValue(
    (
      await db.query<{
        id: string;
        name: string;
        tenant_id: string;
        tenant_name: string;
      }>(
        `SELECT s.id, s.name, s.tenant_id, t.name AS tenant_name
          FROM public.sites s
          JOIN public.tenants t ON t.id = s.tenant_id
          WHERE s.id = $1
            AND NOT EXISTS (
              SELECT FROM public.site_release_heads h WHERE h.site_id = s.id
            )`,
        [giving.sites.siteB],
      )
    ).rows[0],
    "a Site without a publication",
  );

  const portalLink = `${releaseOrigin("localhost")}/auth/hand-off?site=${site.id}&to=portal`;

  const withoutPortalLink = (body: string) =>
    body
      .replaceAll(portalLink, "")
      .replaceAll(portalLink.replace("&", "&amp;"), "")
      .replaceAll(portalLink.replace("&", String.raw`\u0026`), "");

  for (const path of ["/", "/about-us", "/missionaries"]) {
    const before = await databaseReads(db);
    const raw = await rawGet(host, path);
    expect(raw.status, path).toBe(404);
    expect(raw.headers["cache-control"], path).toBe("no-store");
    expect(raw.headers["x-robots-tag"], path).toBe("noindex");
    expect(raw.headers.location, path).toBeUndefined();

    const answer = `${JSON.stringify(raw.headers)}\n${withoutPortalLink(raw.body)}`;

    for (const secret of ["x-asym-", ...Object.values(site)]) {
      expect(
        answer,
        `${path} tells ${secret} outside the portal link`,
      ).not.toContain(secret);
    }

    expect(raw.body, path).not.toContain(SITE_NAME);
    expect(raw.body, path).not.toContain('rel="canonical"');

    expect(await databaseReads(db), path).toEqual({
      admit_public_request: before.admit_public_request + 1,
      read_public_release: before.read_public_release,
    });
  }

  const response = await page.goto(`${releaseOrigin(host)}/`);
  expect(response?.status()).toBe(404);
  await expect(page).toHaveTitle("Page not found");
  await expect(
    page
      .locator("#main-content")
      .getByRole("heading", { level: 1, name: "Page not found" }),
  ).toBeVisible();
  await expect(page.getByText(site.name)).toHaveCount(0);
  await expect(page.locator("#__next_error__")).toHaveCount(0);
});

test("an address no page may hold answers 404 with the Site's own not-found page after one admission, and an API or framework address keeps the empty 404 with none", async ({
  page,
}) => {
  for (const path of ["/workers", "/Workers", "/admin", "/dashboard"]) {
    const before = await databaseReads(db);
    const raw = await rawGet(world.host, path);
    expect(raw.status, path).toBe(404);
    expect(raw.headers["cache-control"], path).toBe("no-store");
    expect(raw.headers["x-robots-tag"], path).toBe("noindex");
    expect(raw.headers["set-cookie"], path).toBeUndefined();
    expect(raw.body, path).toContain(SITE_NAME);
    const after = await databaseReads(db);

    expect(after, path).toEqual({
      admit_public_request: before.admit_public_request + 1,
      read_public_release: before.read_public_release,
    });
  }

  const quiet = await databaseReads(db);

  for (const path of ["/api/no-such-route", "/API/health", "/Auth/login"]) {
    const raw = await rawGet(world.host, path);
    expect(raw.status, path).toBe(404);
    expect(raw.body, path).not.toContain(SITE_NAME);
  }

  expect(await databaseReads(db)).toEqual(quiet);
  const response = await page.goto(at("/workers"));
  expect(response?.status()).toBe(404);
  expect(new URL(page.url()).pathname).toBe("/workers");
  await expect(page).toHaveTitle("Page not found");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(
    page
      .locator("#main-content")
      .getByRole("heading", { level: 1, name: "Page not found" }),
  ).toBeVisible();
  await expect(
    page.getByRole("banner").getByRole("link", { name: SITE_NAME }),
  ).toBeVisible();
});

test("/missionaries shows the Site's not-found page until the Site publishes a page there, serves that page while it is live, and shows not-found again once it is withdrawn", async ({
  page,
}) => {
  const title = "Our missionaries";
  const missing = await page.goto(at("/missionaries"));
  expect(missing?.status()).toBe(404);
  await expect(page).toHaveTitle("Page not found");
  await expect(
    page.getByRole("banner").getByRole("link", { name: SITE_NAME }),
  ).toBeVisible();
  await publishPlainPage(db, world, "/missionaries", title);

  try {
    const served = await page.goto(at("/missionaries"));
    expect(served?.status()).toBe(200);
    expect(served?.headers()["x-robots-tag"]).toBeUndefined();
    await expect(page).toHaveTitle(`${title} | ${SITE_NAME}`);
    await expect(
      page.getByRole("heading", { level: 1, name: title }),
    ).toBeVisible();
    const deeper = await rawGet(world.host, "/missionaries/anyone");
    expect(deeper.status).toBe(404);
    expect(deeper.body).toContain(SITE_NAME);
  } finally {
    await withdrawPath(db, world, "/missionaries");
  }

  const after = await rawGet(world.host, "/missionaries");
  expect(after.status).toBe(404);
  expect(after.body).not.toContain(title);
});

test("on a name no Site holds, a missing path, /home and the Site's not-found route answer the empty 404 and tell nothing", async () => {
  for (const path of [
    "/never-published",
    "/home",
    "/home/",
    "/help/site-not-found",
    "/help/site-not-found/",
    "/workers",
    "/admin",
    "/missionaries",
  ]) {
    const raw = await rawGet("no-site-here.localhost", path);
    expect(raw.status, path).toBe(404);
    expect(raw.body, path).toBe("");
    expect(raw.headers["cache-control"], path).toBe("no-store");
    expect(raw.headers["x-robots-tag"], path).toBe("noindex");
    expect(raw.headers.location, path).toBeUndefined();
  }
});

test("/home leads to the Site's home page only after admission, and still leads home on Core's name", async ({
  page,
}) => {
  for (const path of ["/home?from=mail", "/home/?from=mail"]) {
    const raw = await rawGet(world.host, path);
    expect(raw.status, path).toBe(308);

    const target = new URL(
      raw.headers.location ?? "",
      releaseOrigin(world.host),
    );

    expect(`${target.host}${target.pathname}${target.search}`, path).toBe(
      `${world.host}:${PUBLIC_RELEASE_PORT}/?from=mail`,
    );
  }

  const core = await rawGet("localhost", "/home");
  expect(core.status).toBe(308);
  expect(
    new URL(core.headers.location ?? "", releaseOrigin("localhost")).pathname,
  ).toBe("/");
  const response = await page.goto(at("/home"));
  expect(response?.status()).toBe(200);
  expect(new URL(page.url()).pathname).toBe("/");
  await expectHome(page);
});

test.describe("published pages on touch screens", () => {
  test.use({ hasTouch: true, isMobile: true });

  test("a long quotation stays on the page and the menu stays reachable", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(at("/about-us"));
    await expect(
      page.getByRole("blockquote").filter({ hasText: WORDS.quote }),
    ).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    expect
      .soft(await page.evaluate(() => document.documentElement.scrollWidth))
      .toBe(320);
    const trigger = page.getByRole("button", { name: "Open menu" });
    const box = requireValue(await trigger.boundingBox(), "menu button");
    expect.soft(box.x + box.width).toBeLessThanOrEqual(320);
    expect.soft(box.width).toBeGreaterThanOrEqual(44);
    await trigger.tap();
    const dialog = page.getByRole("dialog", { name: "Main navigation" });
    await waitForOverlayOpen(dialog);
    const close = dialog.getByRole("button", { name: "Close" });
    await expect(close).toBeVisible();
    expect(
      requireValue(await close.boundingBox(), "close button").width,
    ).toBeGreaterThanOrEqual(44);
    await close.tap();
    await expect(dialog).toBeHidden();
  });

  test("navigation fits the available space and keeps the title clear of the header", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.goto(at("/"));
    await expectHome(page);
    const nav = page.getByRole("navigation", { name: "Main navigation" });
    const heading = page.getByRole("heading", { level: 1 });
    const bar = requireValue(await nav.boundingBox(), "navigation bar");
    const title = requireValue(await heading.boundingBox(), "page title");
    expect.soft(title.y - bar.y - bar.height).toBeGreaterThanOrEqual(16);
    await page.evaluate(() => document.fonts.ready);
    const menuLink = nav.getByRole("link", { name: MENU_LABEL });
    await expect(menuLink).toBeVisible();
    expect(
      await menuLink.evaluate((link) => {
        const text = document.createRange();
        text.selectNodeContents(link);

        return text.getBoundingClientRect().width <= link.clientWidth + 1;
      }),
    ).toBe(true);
  });

  test("a crowded menu opens as a sheet and returns to inline links when all five fit", async ({
    page,
  }) => {
    const items = [
      { href: "/", label: "Home" },
      { href: "/about-us", label: MENU_LABEL },
      { href: "/worker-01", label: "Our workers" },
      { href: "/worker-02", label: "Worker stories" },
      { href: "/worker-03", label: "Contact our team" },
    ];

    await withTemporaryMenu(items, async () => {
      await page.setViewportSize({ width: 768, height: 1024 });
      await page.goto(at("/"));
      const trigger = page.getByRole("button", { name: "Open menu" });
      await trigger.tap();
      const sheet = page.getByRole("dialog", { name: "Main navigation" });
      await expect(sheet.getByRole("link")).toHaveCount(items.length);

      await page.setViewportSize({ width: 1280, height: 800 });
      await expect(sheet).toBeHidden();
      const nav = page.getByRole("navigation", { name: "Main navigation" });
      await expect(nav.getByRole("link")).toHaveCount(items.length + 1);
      await expect(trigger).toBeHidden();
      await page.setViewportSize({ width: 768, height: 1024 });
      await expect(trigger).toBeVisible();
    });
  });

  test("the footer shows the full organization name on a landscape tablet", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto(at("/"));

    const name = page
      .getByRole("contentinfo")
      .getByText(SITE_NAME, { exact: true });

    await expect(name).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    expect(
      await name.evaluate((node) => node.scrollWidth - node.clientWidth),
    ).toBeLessThanOrEqual(1);
  });

  test("missing media keeps the original descriptions and reserved space", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(at("/about-us"));
    const article = page.getByRole("article");

    for (const name of ["A team at work", "Workers in the field"]) {
      const photo = article.getByRole("img", { name });
      await photo.scrollIntoViewIfNeeded();
      await expect(photo).toHaveCSS("opacity", "0");
      const box = requireValue(await photo.boundingBox(), "missing photo");
      expect(Math.abs(box.height - (box.width * 9) / 16)).toBeLessThan(1);
    }

    await expect(article.getByText("Image unavailable")).toHaveCount(2);
  });

  test("long public calls to action wrap inside their cards", async ({
    page,
  }) => {
    const path = "/community";
    const label = "Read the full story of our community partners";

    const body = {
      ...aboutBody(randomUUID()),
      path,
      slug: path.slice(1),
      blocks: [
        {
          blockType: "hero",
          headline: "Our community",
          primaryCtaLabel: label,
          primaryCtaHref: "/about-us",
        },
        {
          blockType: "call-to-action",
          headline: "Our partners",
          buttonLabel: label,
          buttonHref: "/about-us",
        },
      ],
    };

    await insertRelease(db, world, {
      tenant: world.tenant,
      site: world.site,
      path,
      kind: "page",
      body,
    });
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(at(path));
    const actions = page.getByRole("link", { name: label });
    await expect(actions).toHaveCount(2);

    for (const action of await actions.all()) {
      expect
        .soft(
          await action.evaluate((link) => {
            const card = link.closest("section")?.getBoundingClientRect();
            const rect = link.getBoundingClientRect();

            return (
              card !== undefined &&
              rect.left >= card.left &&
              rect.right <= card.right &&
              link.scrollWidth <= link.clientWidth &&
              link.scrollHeight <= link.clientHeight
            );
          }),
        )
        .toBe(true);
    }

    await actions.last().tap();
    await expect(
      page.getByRole("heading", { level: 1, name: WORDS.aboutTitle }),
    ).toBeVisible();
  });
});

test("at phone width the menu opens from the keyboard as a dialog of plain links, with no menu roles, and passes axe with no serious or critical finding", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(at("/about-us"));
  const trigger = page.getByRole("button", { name: "Open menu" });
  await expect(trigger).toBeVisible();

  await tabUntilFocused(page, trigger, 6);

  await expect(trigger).toBeFocused();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Main navigation" });
  await expect(dialog).toBeVisible();
  await expect(page.locator('#mobile-menu [role="menu"]')).toHaveCount(0);
  await expect(page.locator('#mobile-menu [role="menuitem"]')).toHaveCount(0);
  await expect(dialog.getByRole("link", { name: MENU_LABEL })).toHaveAttribute(
    "href",
    "/about-us",
  );

  const scan = await new AxeBuilder({ page })
    .include("#mobile-menu")
    .withTags(["wcag2a", "wcag2aa"])
    .analyze();

  expect(
    scan.violations.filter(
      (violation) =>
        violation.impact === "critical" || violation.impact === "serious",
    ),
  ).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});

test("at short phone height a 12-link mobile menu scrolls so the last link is reachable", async ({
  page,
}) => {
  const twelveItems = Array.from({ length: 12 }, (_, index) => ({
    label: `Menu Item ${index + 1}`,
    href:
      index === 0 ? "/about-us" : `/worker-${String(index).padStart(2, "0")}`,
  }));

  await withTemporaryMenu(twelveItems, async () => {
    await page.setViewportSize({ width: 390, height: 600 });
    await page.goto(at("/about-us"));
    await page.getByRole("button", { name: "Open menu" }).click();
    const dialog = page.getByRole("dialog", { name: "Main navigation" });
    await expect(dialog).toBeVisible();
    const lastLink = dialog.getByRole("link", { name: "Menu Item 12" });
    await lastLink.scrollIntoViewIfNeeded();
    await expect(lastLink).toBeVisible();
    const box = await lastLink.boundingBox();
    expect(box).not.toBeNull();
    const resolvedBox = requireValue(box, "last menu link bounding box");
    expect(resolvedBox.y + resolvedBox.height).toBeLessThanOrEqual(600);
  });
});

test("clicking a link in an already-open browser drops a restricted worker's menu and a withdrawn home page's Site chrome on that navigation", async ({
  page,
}) => {
  const workerMenuLabel = "Meet Worker Restricted";
  const partyId = randomUUID();
  const workerId = randomUUID();

  const entity = requireValue(
    (
      await db.query<{ id: string }>(
        "SELECT id FROM public.legal_entities WHERE tenant_id = $1 ORDER BY name LIMIT 1",
        [world.tenant],
      )
    ).rows[0],
    "legal entity row",
  ).id;

  await db.query(
    `INSERT INTO public.parties (id, tenant_id, display_name, public_alias, security_level, security_level_source, do_not_publish)
     VALUES ($1, $2, 'Menu Worker', 'Partners in the valley', 'standard', 'manual', false)`,
    [partyId, world.tenant],
  );
  await db.query(
    `INSERT INTO public.missionaries (id, tenant_id, party_id, profile_id, legal_entity_id)
     VALUES ($1, $2, $3, null, $4)`,
    [workerId, world.tenant, partyId, entity],
  );
  await setMenu("withdrawn");

  const tempMenu = await insertRelease(
    db,
    { user: world.user, assignment: world.assignment },
    {
      tenant: world.tenant,
      site: world.site,
      path: null,
      kind: "navigation",
      workers: [workerId],
      body: {
        label: "Main",
        items: [
          { label: MENU_LABEL, href: "/about-us" },
          { label: workerMenuLabel, href: "/worker-01" },
        ],
      },
    },
  );

  const tempHeadId = requireValue(
    (
      await db.query<{ id: string }>(
        "SELECT id FROM public.site_release_heads WHERE release_id = $1",
        [tempMenu],
      )
    ).rows[0],
    "temp menu release head",
  ).id;

  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(at("/"));
    await expectHome(page);
    const banner = page.getByRole("banner");
    const footer = page.getByRole("contentinfo");
    await expect(banner).toContainText(SITE_NAME);
    await expect(banner).toContainText(workerMenuLabel);
    await expect(footer).toContainText(SITE_NAME);

    await db.query(
      "UPDATE public.parties SET security_level = 'restricted' WHERE tenant_id = $1 AND id = $2",
      [world.tenant, partyId],
    );
    await banner.getByRole("link", { name: MENU_LABEL }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: WORDS.aboutTitle }),
    ).toBeVisible();
    await expect(banner).not.toContainText(workerMenuLabel);
    await expect(banner).not.toContainText(MENU_LABEL);
    await expect(banner).toContainText(SITE_NAME);

    await withdrawPath(db, world, "/");
    await footer.getByRole("link", { name: "Privacy Policy" }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Privacy Policy" }),
    ).toBeVisible();
    await expect(banner).not.toContainText(SITE_NAME);
    await expect(footer).not.toContainText(SITE_NAME);
  } finally {
    await db.query(
      `UPDATE public.site_release_heads
          SET status = 'live', release_id = $4, withdrawal_cause = NULL,
              head_revision = head_revision + 1, updated_at = now()
        WHERE tenant_id = $1 AND site_id = $2 AND path = $3`,
      [world.tenant, world.site, "/", world.releases.home],
    );
    await db.query("DELETE FROM public.site_release_heads WHERE id = $1", [
      tempHeadId,
    ]);
    await setMenu("live");
    await db.query("DELETE FROM public.missionaries WHERE id = $1", [workerId]);
    await db.query("DELETE FROM public.parties WHERE id = $1", [partyId]);
  }
});

test("clicking a link to a cold body miss (notFound) after worker restriction clears the retained Site chrome in the already-open browser", async ({
  page,
}) => {
  const workerMenuLabel = "Meet Restricted Cold Worker";
  const coldPath = "/cold-miss-after-restrict";
  const coldMenuLabel = "Cold destination";
  const partyId = randomUUID();
  const workerId = randomUUID();

  const entity = requireValue(
    (
      await db.query<{ id: string }>(
        "SELECT id FROM public.legal_entities WHERE tenant_id = $1 ORDER BY name LIMIT 1",
        [world.tenant],
      )
    ).rows[0],
    "legal entity row",
  ).id;

  await db.query(
    `INSERT INTO public.parties (id, tenant_id, display_name, public_alias, security_level, security_level_source, do_not_publish)
     VALUES ($1, $2, 'Cold Menu Worker', 'Partners in the north', 'standard', 'manual', false)`,
    [partyId, world.tenant],
  );
  await db.query(
    `INSERT INTO public.missionaries (id, tenant_id, party_id, profile_id, legal_entity_id)
     VALUES ($1, $2, $3, null, $4)`,
    [workerId, world.tenant, partyId, entity],
  );

  const coldRelease = await publishPlainPage(
    db,
    world,
    coldPath,
    "Cold page title",
  );

  await setMenu("withdrawn");

  const tempMenu = await insertRelease(
    db,
    { user: world.user, assignment: world.assignment },
    {
      tenant: world.tenant,
      site: world.site,
      path: null,
      kind: "navigation",
      workers: [workerId],
      body: {
        label: "Main",
        items: [
          { label: coldMenuLabel, href: coldPath },
          { label: workerMenuLabel, href: "/worker-01" },
        ],
      },
    },
  );

  const tempHeadId = requireValue(
    (
      await db.query<{ id: string }>(
        "SELECT id FROM public.site_release_heads WHERE release_id = $1",
        [tempMenu],
      )
    ).rows[0],
    "temp cold release head",
  ).id;

  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(at("/"));
    await expectHome(page);
    const banner = page.getByRole("banner");
    const footer = page.getByRole("contentinfo");
    await expect(banner).toContainText(SITE_NAME);
    await expect(banner).toContainText(workerMenuLabel);
    await expect(footer).toContainText(SITE_NAME);

    await db.query(
      "UPDATE public.parties SET security_level = 'restricted' WHERE tenant_id = $1 AND id = $2",
      [world.tenant, partyId],
    );
    await withNoReleaseRow(db, async () => {
      await banner.getByRole("link", { name: coldMenuLabel }).click();
      await expect(
        page.getByRole("heading", { level: 1, name: "Page not found" }),
      ).toBeVisible();
      await expect(banner).not.toContainText(workerMenuLabel);
      await expect(banner).not.toContainText(coldMenuLabel);
      await expect(banner).not.toContainText(SITE_NAME);
      await expect(footer).not.toContainText(SITE_NAME);
    });
  } finally {
    await db.query("DELETE FROM public.site_release_heads WHERE id = $1", [
      tempHeadId,
    ]);
    await db.query(
      "DELETE FROM public.site_release_heads WHERE release_id = $1",
      [coldRelease],
    );
    await setMenu("live");
    await db.query("DELETE FROM public.missionaries WHERE id = $1", [workerId]);
    await db.query("DELETE FROM public.parties WHERE id = $1", [partyId]);
  }
});

test("at desktop width the menu's links keep their places when the fonts arrive", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });

  const {
    promise: fontsReleased,
    resolve: releaseFonts,
  }: PromiseWithResolvers<void> = Promise.withResolvers();

  await page.route("**/*.woff2", async (route) => {
    await fontsReleased;
    await route.continue();
  });

  try {
    await page.goto(at("/about-us"), { waitUntil: "domcontentloaded" });

    const links = page
      .getByRole("navigation", { name: "Main navigation", exact: true })
      .getByRole("link");

    await expect(links).toHaveCount(2);

    for (const link of await links.all()) {
      await expect(link).toBeVisible();
    }

    await expect
      .poll(() => page.evaluate(() => document.fonts.status))
      .toBe("loading");

    const before = await Promise.all(
      (await links.all()).map((link) => link.boundingBox()),
    );

    expect(before.every(Boolean)).toBe(true);
    releaseFonts();
    await page.evaluate(() => document.fonts.ready);

    const after = await Promise.all(
      (await links.all()).map((link) => link.boundingBox()),
    );

    expect(after.slice(1)).toEqual(before.slice(1));
  } finally {
    releaseFonts();
  }
});

test("a failed admission answers 503 with no-store, and the next request after it mends is served: the failure was not cached", async ({
  page,
}) => {
  expect((await page.goto(at("/about-us")))?.status()).toBe(200);
  await breakAdmission(db);

  try {
    const failed = await page.evaluate(async () => {
      const response = await fetch(window.location.href, {
        headers: { Accept: "text/html" },
        redirect: "error",
      });

      return {
        status: response.status,
        cacheControl: response.headers.get("cache-control"),
      };
    });

    expect(failed.status).toBe(503);
    expect(failed.cacheControl).toContain("no-store");
  } finally {
    await mendAdmission(db);
  }

  expect((await page.goto(at("/about-us")))?.status()).toBe(200);
  await expect(
    page.getByRole("heading", { level: 1, name: WORDS.aboutTitle }),
  ).toBeVisible();
});

test("the account checkout's way back, from the signed-in config of a giver with a donor assignment, to the Site the gift came from lands on the Site's home page", async ({
  page,
}) => {
  const host = await accountWayBackHost(db, giving);
  expect(host).toBe(world.host);
  const response = await page.goto(onLocalServer(`https://${host}`));
  expect(response?.status()).toBe(200);
  await expectHome(page);
});

test("Web Studio's View live page for the live home page opens the Site's home page", async ({
  page,
}) => {
  const head: DocumentReleaseHead = {
    id: randomUUID(),
    status: "live",
    path: "/",
    releaseId: world.releases.home,
    headRevision: 1,
    reach: "listed",
    sourceVersionId: null,
    sourceUpdatedAt: null,
    withdrawalCause: null,
    publishedAt: null,
    updatedAt: null,
  };

  const url = publishedPageURL(head, world.host);

  expect(url).toBe(`https://${world.host}/`);

  const response = await page.goto(
    onLocalServer(requireValue(url, "published home URL")),
  );

  expect(response?.status()).toBe(200);
  await expectHome(page);
});

test("a page whose address ends in a file extension's letters leaves the production server with no public or long-lived Cache-Control, answers 404 on the next request after its withdrawal, and a refused address so spelled is no-store", async () => {
  for (const path of EXTENSION_LIKE_PATHS) {
    const title = `A page at ${path.slice(1)}`;
    await publishPlainPage(db, world, path, title);
    const served = await rawGet(world.host, path);
    expect(served.status, path).toBe(200);
    expect(served.body, path).toContain(title);
    const kept = served.headers["cache-control"] ?? "";
    expect(kept, path).not.toMatch(/\bpublic\b|immutable/);
    expect(kept, path).not.toMatch(/max-age=[1-9]/);
    await withdrawPath(db, world, path);
    expect((await rawGet(world.host, path)).status, path).toBe(404);
    const refusedPath = `/never-published-${path.slice(1)}`;
    const refused = await rawGet(world.host, refusedPath);
    expect(refused.status, refusedPath).toBe(404);
    expect(refused.headers["cache-control"], refusedPath).toBe("no-store");
    await publishPlainPage(db, world, refusedPath, title);
    const published = await rawGet(world.host, refusedPath);
    expect(published.status, refusedPath).toBe(200);
    expect(published.body, refusedPath).toContain(title);
  }
});

test("transport URLs keep the published index prefix and encoded suffixes are refused", async () => {
  const title = "Distinct nested index page";
  await publishPlainPage(db, world, "/index/about-us", title);
  const flight = await rawGet(world.host, "/index/about-us.rsc");
  expect(flight.status).toBe(200);
  expect(flight.body).toContain(title);
  expect(flight.body).not.toContain(WORDS.aboutSummary);

  for (const path of [
    "/about-us%2ersc",
    "/about-us%2esegments/_tree.segment.rsc",
  ]) {
    const refused = await rawGet(world.host, path);
    expect(refused.status, path).toBe(404);
    expect(refused.body, path).toBe("");
  }
});

test("the canonical index serves home and encoded forms are refused before admission", async () => {
  for (const path of ["/index", "/index.rsc"]) {
    const answer = await rawGet(world.host, path);
    expect(answer.status, path).toBe(200);
    expect(answer.body, path).toContain(WORDS.homeHeadline);
  }

  const before = await databaseReads(db);

  for (const path of ["/%69ndex", "/%69ndex.rsc"]) {
    const answer = await rawGet(world.host, path);
    expect(answer.status, path).toBe(404);
    expect(answer.body, path).toHaveLength(0);
  }

  expect(await databaseReads(db)).toEqual(before);
});

test("a release read that finds no row runs the real cacheLife of a miss and shows not found, and keeps nothing: the next request after the row is back is served", async ({
  page,
}) => {
  const path = "/no-row-once";
  const title = "A page read again after a miss";
  await publishPlainPage(db, world, path, title);
  await withNoReleaseRow(db, async () => {
    const missed = await page.goto(at(path));
    expect(missed?.status()).toBe(200);
    await expect(
      page.getByRole("heading", { level: 1, name: "Page not found" }),
    ).toBeVisible();
    await expect(page.getByText(title)).toHaveCount(0);
  });
  const served = await page.goto(at(path));
  expect(served?.status()).toBe(200);
  await expect(
    page.getByRole("heading", { level: 1, name: title }),
  ).toBeVisible();
});

test("a release read that fails, as one that runs out of time does, shows the error page and never not found, and keeps nothing: the next request after it mends is served", async ({
  page,
}) => {
  const path = "/read-fails-once";
  const title = "A page read again after a failed read";
  await publishPlainPage(db, world, path, title);
  await withFailingReleaseRead(db, async () => {
    const failed = await page.goto(at(path));
    expect(failed?.status()).toBe(200);
    await expect(
      page.getByRole("heading", { level: 1, name: "This page couldn’t load" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Page not found" }),
    ).toHaveCount(0);
    await expect(page.getByText(title)).toHaveCount(0);
  });
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: title }),
  ).toBeVisible();
  const served = await page.goto(at(path));
  expect(served?.status()).toBe(200);
  await expect(
    page.getByRole("heading", { level: 1, name: title }),
  ).toBeVisible();
});

test("a withdrawn page answers 404 on the next request, its body still cached", async ({
  page,
}) => {
  const path = requireValue(world.workerPaths[0], "first worker path");
  expect((await page.goto(at(path)))?.status()).toBe(200);
  expect((await page.goto(at(path)))?.status()).toBe(200);
  await withdrawPath(db, world, path);
  expect((await page.goto(at(path)))?.status()).toBe(404);
});

test(`one restriction re-screens the seed's ${SEED_WORKER_PAGES + 3} live heads within ${RESTRICTION_BOUND_MS} ms, and the restricted worker's page answers 404 on the next request`, async ({
  page,
}) => {
  expect((await page.goto(at(world.restrictPath)))?.status()).toBe(200);
  await expect(
    page.getByRole("heading", { name: "Worker Restricted" }).first(),
  ).toBeVisible();
  const heads = await liveHeads(db, world.tenant);
  const elapsed = await restrictWorker(db, world);
  test.info().annotations.push({
    type: "restriction",
    description: `${heads} live heads re-screened in ${Math.round(elapsed)} ms`,
  });
  expect(elapsed).toBeLessThanOrEqual(RESTRICTION_BOUND_MS);
  expect((await page.goto(at(world.restrictPath)))?.status()).toBe(404);
});

test("soft navigation from the Site home page through the Site menu commits the loading shell under instant() and then shows the destination page", async ({
  page,
}) => {
  expect((await page.goto(at("/")))?.status()).toBe(200);

  const aboutLink = page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("link", { name: MENU_LABEL });

  await expect(aboutLink).toBeVisible();

  const loadingShell = page.getByRole("status", { name: "Loading page" });

  const destinationHeading = page.getByRole("heading", {
    level: 1,
    name: WORDS.aboutTitle,
  });

  const sentinel = `soft-nav-${Date.now()}`;
  await page.evaluate((value) => {
    window.__publicSoftNavSentinel = value;
  }, sentinel);

  await instant(
    page,
    async () => {
      await aboutLink.click();
      await expect(loadingShell).toBeVisible();
      await expect(destinationHeading).toHaveCount(0);
    },
    { baseURL: releaseOrigin(world.host) },
  );

  await expect(destinationHeading).toBeVisible();

  const survived = await page.evaluate(() => window.__publicSoftNavSentinel);

  expect(survived).toBe(sentinel);
});

test("two Sites serve their own names, footer credit settings, and clean metadata, moving a name to the other Site never serves the old cached page, and Core's host keeps its own identity", async ({
  page,
}) => {
  const DOMAIN_PROOFS =
    "control_proved_at, attached_at, routing_proved_at, https_proved_at, sign_in_ready_at, activation_proved_at";

  const siteBId = randomUUID();
  const movedHost = `site-move-${siteBId.slice(0, 8)}.localhost`;
  const siteBHost = `site-b-${siteBId.slice(0, 8)}.localhost`;
  const siteBName = "Beacon Field Fellowship";

  await db.query(
    "UPDATE public.sites SET footer_credit = false WHERE id = $1",
    [world.site],
  );
  await db.query(
    `INSERT INTO public.site_domains (host, tenant_id, site_id, surfaces, expected_project, ${DOMAIN_PROOFS})
     VALUES ($1, $2, $3, ARRAY['website']::text[], 'donor', now(), now(), now(), now(), now(), now())`,
    [movedHost, world.tenant, world.site],
  );
  await publishPlainPage(db, world, "/identity-move", "Harbor Light Identity");

  await db.query(
    `INSERT INTO public.sites (id, tenant_id, name, is_default, status, footer_credit)
     VALUES ($1, $2, $3, false, 'active', true)`,
    [siteBId, world.tenant, siteBName],
  );
  await db.query(
    `INSERT INTO public.site_domains (host, tenant_id, site_id, surfaces, expected_project, ${DOMAIN_PROOFS})
     VALUES ($1, $2, $3, ARRAY['website']::text[], 'donor', now(), now(), now(), now(), now(), now())`,
    [siteBHost, world.tenant, siteBId],
  );
  await db.query("UPDATE public.sites SET primary_domain = $2 WHERE id = $1", [
    siteBId,
    siteBHost,
  ]);
  const worldB: ReleaseWorld = { ...world, site: siteBId, host: siteBHost };
  await publishPlainPage(db, worldB, "/", "Beacon Field Home");
  await publishPlainPage(db, worldB, "/identity-move", "Beacon Field Identity");

  const movedOrigin = (path: string) => `${releaseOrigin(movedHost)}${path}`;
  const siteBOrigin = (path: string) => `${releaseOrigin(siteBHost)}${path}`;

  expect((await page.goto(movedOrigin("/identity-move")))?.status()).toBe(200);
  await expect(
    page.getByRole("heading", { level: 1, name: "Harbor Light Identity" }),
  ).toBeVisible();
  await expect(page.getByRole("banner")).toContainText(SITE_NAME);
  await expect(
    page.getByRole("contentinfo").locator('a[href="https://asymmetric.al/"]'),
  ).toHaveCount(0);

  const rawA = await rawGet(movedHost, "/identity-move");
  expect(rawA.body).toContain(
    `<meta name="application-name" content="${SITE_NAME}"/>`,
  );
  expect(rawA.body).not.toContain("og-image.png");
  expect(rawA.body).not.toContain('name="keywords"');
  expect(rawA.body).not.toContain('name="twitter:creator"');
  expect(rawA.body).not.toContain('name="msvalidate.01"');
  expect(rawA.body).not.toContain('rel="manifest"');

  const rawOrgPrivacy = await rawGet(movedHost, "/privacy");
  expect(rawOrgPrivacy.status).toBe(200);
  expect(rawOrgPrivacy.body).not.toContain("og-image.png");
  expect(rawOrgPrivacy.body).not.toContain('name="twitter:creator"');

  expect((await page.goto(siteBOrigin("/identity-move")))?.status()).toBe(200);
  await expect(
    page.getByRole("heading", { level: 1, name: "Beacon Field Identity" }),
  ).toBeVisible();
  await expect(page.getByRole("banner")).toContainText(siteBName);
  await expect(
    page.getByRole("contentinfo").locator('a[href="https://asymmetric.al/"]'),
  ).toBeVisible();

  await db.query("BEGIN");

  try {
    await db.query(
      "DELETE FROM public.site_domains WHERE tenant_id = $1 AND host = $2",
      [world.tenant, movedHost],
    );
    await db.query(
      `INSERT INTO public.site_domains (host, tenant_id, site_id, surfaces, expected_project, ${DOMAIN_PROOFS})
       VALUES ($1, $2, $3, ARRAY['website']::text[], 'donor', now(), now(), now(), now(), now(), now())`,
      [movedHost, world.tenant, siteBId],
    );
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }

  expect((await page.goto(movedOrigin("/identity-move")))?.status()).toBe(200);
  await expect(
    page.getByRole("heading", { level: 1, name: "Beacon Field Identity" }),
  ).toBeVisible();
  await expect(page.getByText("Harbor Light Identity")).toHaveCount(0);
  await expect(page.getByRole("banner")).toContainText(siteBName);
  await expect(
    page.getByRole("contentinfo").locator('a[href="https://asymmetric.al/"]'),
  ).toBeVisible();

  const coreHost = "localhost";
  expect(
    (await page.goto(`${releaseOrigin(coreHost)}/privacy`))?.status(),
  ).toBe(200);
  await expect(
    page.getByRole("contentinfo").locator('a[href="https://asymmetric.al/"]'),
  ).toBeVisible();
  const rawCore = await rawGet(coreHost, "/privacy");
  expect(rawCore.body).toContain("og-image.png");
  expect(rawCore.body).toContain('name="twitter:creator"');
  expect(rawCore.body).toContain('name="application-name"');
});

test("a renamed page keeps the query on one private redirect and every ineligible target has the usual 404 body", async ({
  page,
}) => {
  const suffix = randomUUID().slice(0, 8);
  const original = `/former-partners-${suffix}`;
  const path = `/current-partners-${suffix}`;
  const title = "Our current partners";
  const query = "?via=a%20b&go=%2f&flag&via=b+c&blank=";
  const first = await publishPlainPage(db, world, original, title);

  const owners = await db.query<{ doc_id: string }>(
    "select doc_id from public.site_release_heads where tenant_id=$1 and release_id=$2",
    [world.tenant, first],
  );

  const pageId = requireValue(owners.rows[0], "page").doc_id;

  const move = (reach: "listed" | "link_only", heading = title) =>
    insertRelease(db, world, {
      tenant: world.tenant,
      site: world.site,
      pageId,
      kind: "page",
      path,
      reach,
      body: pageBody({ title: heading, path, blocks: [] }),
    });

  await move("listed");
  const local = `http://127.0.0.1:${PUBLIC_RELEASE_PORT}${original}`;
  const headers = { host: new URL(at(original)).host };

  for (const port of [99_999, 8443]) {
    const result = await page.request.get(local, {
      headers: { host: `${world.host}:${port}`, "x-forwarded-proto": "https" },
      maxRedirects: 0,
    });

    expect(result.status()).toBe(308);
    expect(result.headers().location).toBe(path);
  }

  const answer = await rawGet(world.host, original + query);
  expect(answer.status).toBe(308);
  expect(answer.headers["cache-control"]).toBe("private, no-store");
  const location = requireValue(answer.headers.location, "redirect");
  expect(location.split("?")[0]).toBe(path);

  const expectQuery = (url: URL) => {
    const expected = new URLSearchParams(query);
    expected.sort();
    url.searchParams.sort();
    expect([...url.searchParams]).toEqual([...expected]);
  };

  expectQuery(new URL(location, at("/")));

  const head = await page.request.head(local + query, {
    headers,
    maxRedirects: 0,
  });

  expect(head.status()).toBe(308);
  expect(head.headers().location).toBe(location);
  expect(head.headers()["cache-control"]).toBe("private, no-store");
  const post = await page.request.post(local, { headers, maxRedirects: 0 });
  expect(post.headers().location).toBeUndefined();

  const source = `/directory-${suffix}`;

  await insertRelease(db, world, {
    tenant: world.tenant,
    site: world.site,
    kind: "page",
    path: source,
    body: pageBody({
      path: source,
      title: "Directory",
      blocks: [
        {
          blockType: "call-to-action",
          headline: "Meet our partners",
          buttonLabel: "Our partners",
          buttonHref: original + query,
          openInNewTab: false,
        },
      ],
    }),
  });

  await page.goto(at(source));
  await page.getByRole("link", { name: "Our partners" }).click();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  const landed = new URL(page.url());
  expect(landed.origin + landed.pathname).toBe(at(path));
  expectQuery(landed);

  const notFoundBytes = async (requested: string) => {
    const direct = await rawGet(world.host, requested);
    expect(direct.status).toBe(404);
    expect(direct.headers.location).toBeUndefined();
    const response404 = await page.goto(at(requested));
    expect(response404?.status()).toBe(404);
    expect(response404?.headers().location).toBeUndefined();
    expect(response404?.headers()["cache-control"]).toBe("no-store");
    expect(response404?.headers()["x-robots-tag"]).toBe("noindex");

    const main = page.locator("#main-content");
    await expect(
      main.getByRole("heading", { name: "Page not found" }),
    ).toBeVisible();

    return Buffer.from(await main.innerHTML());
  };

  const unknown = await notFoundBytes("/never-here");
  await move("link_only");
  await expect(notFoundBytes(original)).resolves.toEqual(unknown);
  await move("listed");
  expect((await rawGet(world.host, original)).status).toBe(308);
  await withdrawPath(db, world, path);
  await expect(notFoundBytes(original)).resolves.toEqual(unknown);

  const entity = await db.query<{ legal_entity_id: string }>(
    "select legal_entity_id from public.missionaries where tenant_id=$1 and id=$2",
    [world.tenant, world.restrictWorker],
  );

  const name = `Partner ${suffix}`;

  const { party } = await seedWorker(
    db,
    world.tenant,
    requireValue(entity.rows[0], "worker").legal_entity_id,
    name,
    "Partners",
  );

  await move("listed", name);
  expect((await rawGet(world.host, original)).status).toBe(308);

  const restricted = await db.query(
    "update public.parties set security_level='restricted' where tenant_id=$1 and id=$2",
    [world.tenant, party],
  );

  expect(restricted.rowCount).toBe(1);
  await expect(notFoundBytes(original)).resolves.toEqual(unknown);
  await move("listed");

  const finalPath = `/new-partners-${suffix}`;

  await insertRelease(db, world, {
    tenant: world.tenant,
    site: world.site,
    pageId,
    kind: "page",
    path: finalPath,
    reach: "listed",
    body: pageBody({ title, path: finalPath, blocks: [] }),
  });

  for (const former of [original, path]) {
    const redirect = await rawGet(world.host, former);
    expect(redirect.status).toBe(308);
    expect(redirect.headers.location).toBe(finalPath);
  }

  await db.query("delete from public.site_release_heads where doc_id=$1", [
    pageId,
  ]);
  await expect(notFoundBytes(path)).resolves.toEqual(unknown);
});

const longWord = "Welcome".repeat(8);

async function withBothMenus(
  inspect: () => Promise<void>,
  main: Parameters<typeof withTemporaryMenu>[0] = [
    { label: "About", items: [{ label: "Our story", href: "/about-us" }] },
    { label: "More", items: [{ label: longWord, href: "/privacy" }] },
    { label: "Give", prominent: true, href: "/#support-our-ministry" },
  ],
) {
  const footer = await insertRelease(db, world, {
    tenant: world.tenant,
    site: world.site,
    path: null,
    kind: "navigation",
    menuPurpose: "footer",
    body: {
      label: "Footer",
      schemaVersion: 2,
      purpose: "footer",
      items: [
        { label: "Start here", href: "/" },
        { label: "Our work", items: [{ label: longWord, href: "/about-us" }] },
      ],
    },
  });

  try {
    await withTemporaryMenu(main, inspect);
  } finally {
    await db.query(
      "DELETE FROM public.site_release_heads WHERE release_id = $1",
      [footer],
    );
  }
}

async function checkContrastAndStructure(page: Page, scope: string) {
  const scan = await new AxeBuilder({ page })
    .include(scope)
    .withTags(["wcag2a", "wcag2aa"])
    .analyze();

  expect(
    scan.violations.filter(
      ({ impact }) => impact === "serious" || impact === "critical",
    ),
  ).toEqual([]);
}

async function switchGroup(page: Page, main: Locator, story: Locator) {
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(main.getByText("More", { exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(main.getByText("More", { exact: true })).toBeFocused();
  await expect(story).toBeHidden();
  await expect(main.getByRole("link", { name: longWord })).toBeVisible();
  await page.keyboard.press("Escape");
}

test("clicking a plain page heading closes the menu and returns focus to its label", async ({
  page,
}) => {
  await withBothMenus(async () => {
    await page.goto(at("/"));
    await expectHome(page);
    const main = page.getByRole("navigation", { name: "Main navigation" });
    const summary = main.getByText("About", { exact: true });
    const story = main.getByRole("link", { name: "Our story" });
    await summary.click();
    await expect(story).toBeVisible();
    await page.getByRole("heading", { name: WORDS.homeHeadline }).click();
    await expect(story).toBeHidden();
    await expect(summary).toBeFocused();
  });
});

test("clicking a checkout field closes a menu group without taking focus from the field", async ({
  page,
}) => {
  await withBothMenus(async () => {
    await page.goto(at(`/checkout?fund_id=${giving.funds.A1}`));
    const main = page.getByRole("navigation", { name: "Main navigation" });
    const story = main.getByRole("link", { name: "Our story" });
    const amount = page.getByLabel("Amount (USD)");
    await expect(amount).toBeVisible();
    await main.getByText("About", { exact: true }).click();
    await expect(story).toBeVisible();
    await amount.click();
    await expect(story).toBeHidden();
    await expect(amount).toBeFocused();
  });
});

for (const width of [390, 820, 1440]) {
  test(`both menus work by keyboard at ${width}`, async ({ page }, info) => {
    await withBothMenus(async () => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(at("/"));
      await expectHome(page);
      const main = page.getByRole("navigation", { name: "Main navigation" });

      const footer = page.getByRole("navigation", {
        name: "Footer navigation",
      });

      await expect(
        footer.getByRole("heading", { name: "Our work" }),
      ).toBeVisible();
      await expect(page.getByText(/Explore missionary profiles/)).toHaveCount(
        0,
      );
      const trigger = main.getByRole("button", { name: "Open menu" });
      const summary = main.getByText("About", { exact: true });
      const mobile = width === 390;
      const opener = mobile ? trigger : summary;
      await tabUntilFocused(page, opener, 6);
      await expect(opener).toBeFocused();
      await page.keyboard.press("Enter");

      const menu = mobile
        ? page.getByRole("dialog", { name: "Main navigation" })
        : main;

      await expect(
        menu.getByRole("link", { name: "Give", exact: true }),
      ).toHaveAttribute("href", "/#support-our-ministry");
      const story = menu.getByRole("link", { name: "Our story" });
      await expect(story).toBeVisible();
      await tabUntilFocused(page, story, 5);
      await expect(story).toBeFocused();
      await page.screenshot({
        path: info.outputPath("main.png"),
        fullPage: true,
      });
      await checkContrastAndStructure(
        page,
        mobile ? "#mobile-menu" : "[data-site-header]",
      );
      await page.keyboard.press("Escape");
      await expect(opener).toBeFocused();

      if (!mobile) {
        await switchGroup(page, main, story);
      }

      const bottom = footer.getByRole("link", { name: longWord });
      await tabUntilFocused(page, bottom, 30);
      await expect(bottom).toBeFocused();
      await checkContrastAndStructure(
        page,
        'nav[aria-label="Footer navigation"]',
      );
      await page.screenshot({
        path: info.outputPath("footer.png"),
        fullPage: true,
      });
      await page.keyboard.press("Enter");
      await expect(
        page.getByRole("heading", { name: WORDS.aboutTitle }),
      ).toBeVisible();
    });
  });

  test.describe(`200 percent zoom at ${width}`, () => {
    test.use({
      viewport: { width: width / 2, height: 450 },
      deviceScaleFactor: 2,
    });

    test("both menus fit and the last of six long groups is reachable", async ({
      page,
    }, info) => {
      const groups = Array.from({ length: 6 }, (_, index) => ({
        label: `${longWord} ${index + 1}`,
        items: [
          { label: `Story ${index + 1}`, href: `/about-us?story=${index + 1}` },
        ],
      }));

      await withBothMenus(async () => {
        await page.goto(at("/"));
        await expectHome(page);
        expect(await page.evaluate(() => window.innerWidth)).toBe(width / 2);
        expect(await page.evaluate(() => window.devicePixelRatio)).toBe(2);
        const trigger = page.getByRole("button", { name: "Open menu" });
        await expect(trigger).toBeInViewport({ ratio: 1 });
        await tabUntilFocused(page, trigger, 6);
        await expect(trigger).toBeFocused();
        await page.keyboard.press("Enter");
        const menu = page.getByRole("dialog", { name: "Main navigation" });
        await expect(
          menu.getByRole("heading", { level: 2, name: /Welcome/ }),
        ).toHaveCount(6);
        const last = menu.getByRole("link", { name: "Story 6" });
        await tabUntilFocused(page, last, 10);
        await expect(last).toBeFocused();
        await expect(last).toBeInViewport({ ratio: 1 });
        expect(
          await menu.evaluate((node) => node.scrollWidth <= node.clientWidth),
        ).toBe(true);
        await page.screenshot({ path: info.outputPath("zoom-menu.png") });
        await page.keyboard.press("Escape");
        await expect(trigger).toBeFocused();

        const footer = page.getByRole("navigation", {
          name: "Footer navigation",
        });

        const link = footer.getByRole("link", { name: longWord });
        await link.scrollIntoViewIfNeeded();
        await expect(link).toBeInViewport();
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth,
          ),
        ).toBe(true);
        await page.screenshot({ path: info.outputPath("zoom-footer.png") });
      }, groups);
    });
  });
}

test.describe("without scripts", () => {
  test.use({ javaScriptEnabled: false });

  for (const width of [390, 1440]) {
    test(`both menus surround the article at ${width}`, async ({
      page,
    }, info) => {
      await withBothMenus(async () => {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(at("/"));
        const main = page.getByRole("navigation", { name: "Main navigation" });
        const bottom = page.getByRole("contentinfo");

        const footer = bottom.getByRole("navigation", {
          name: "Footer navigation",
        });

        const title = page.getByRole("heading", { name: WORDS.homeHeadline });
        const brand = bottom.getByText(SITE_NAME, { exact: true });
        await expect(main).toBeVisible();
        await expect(title).toBeVisible();
        await expect(page.getByRole("main")).toMatchAriaSnapshot(`
          - article:
            - heading "${WORDS.homeHeadline}"
        `);
        await expect(page.getByText(SITE_NAME, { exact: true })).toHaveCount(2);
        await expect(brand).toBeVisible();
        await expect(footer).toBeVisible();
        await expect(
          bottom.getByRole("link", { name: "Privacy Policy" }),
        ).toBeVisible();

        const top = (loc: Locator) =>
          loc.evaluate((el) => el.getBoundingClientRect().top);

        expect(await top(main)).toBeLessThan(await top(title));

        const givingHeading = bottom.getByRole("heading", {
          name: "Giving",
          exact: true,
        });

        expect(await top(title)).toBeLessThan(await top(brand));
        expect(await top(brand)).toBeLessThan(await top(footer));
        expect(await top(footer)).toBeLessThanOrEqual(await top(givingHeading));
        const summary = main.getByText("About", { exact: true });
        await tabUntilFocused(page, summary, 5);
        await expect(summary).toBeFocused();
        await page.keyboard.press("Enter");
        await page.keyboard.press("Tab");
        await expect(
          main.getByRole("link", { name: "Our story" }),
        ).toBeFocused();
        await page.screenshot({
          path: info.outputPath("no-scripts.png"),
          fullPage: true,
        });
        await page.keyboard.press("Enter");
        await expect(
          page.getByRole("heading", { name: WORDS.aboutTitle }),
        ).toBeVisible();
        const home = footer.getByRole("link", { name: "Start here" });
        await tabUntilFocused(page, home, 30);
        await expect(home).toBeFocused();
        await page.keyboard.press("Enter");
        await expectHome(page);
      });
    });
  }

  test("the line of links stands above the page it leads to", async ({
    page,
  }, info) => {
    const rootPath = `/plain-trail-${randomUUID().slice(0, 8)}`;
    const leafPath = `${rootPath}/team`;

    for (const [path, title] of [
      [rootPath, "About us"],
      [leafPath, "Our team"],
    ] as const) {
      await insertRelease(db, world, {
        tenant: world.tenant,
        site: world.site,
        kind: "page",
        path,
        reach: "listed",
        body: pageBody({ title, path, blocks: [] }),
      });
    }

    await page.goto(at(leafPath));
    const trail = page.getByRole("navigation", { name: "Breadcrumb" });
    await expect(trail.getByText("Our team")).toBeVisible();
    await expect(page.getByRole("main")).toMatchAriaSnapshot(`
      - navigation "Breadcrumb"
      - article:
        - heading "Our team" [level=1]
    `);
    const above = await trail.boundingBox();

    const title = await page
      .getByRole("heading", { level: 1, name: "Our team" })
      .boundingBox();

    assert.ok(above && title);
    expect(above.y + above.height).toBeLessThanOrEqual(title.y);
    await page.screenshot({
      path: info.outputPath("trail-without-scripts.png"),
      fullPage: true,
    });
    await trail.getByRole("link", { name: "About us" }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "About us" }),
    ).toBeVisible();
  });
});

test("nested public pages render a live breadcrumb trail, reflect renames and withdrawals, and avoid layout shift", async ({
  page,
}, info: TestInfo) => {
  const suffix = randomUUID().slice(0, 8);
  const rootPath = `/trail-about-${suffix}`;
  const midPath = `${rootPath}/ministry`;
  const leafPath = `${midPath}/team`;

  const rootRelease = await insertRelease(db, world, {
    tenant: world.tenant,
    site: world.site,
    kind: "page",
    path: rootPath,
    reach: "listed",
    body: pageBody({ title: "About us", path: rootPath, blocks: [] }),
  });

  const rootDocRow = await db.query<{ doc_id: string }>(
    "select doc_id from public.site_releases where id = $1",
    [rootRelease],
  );

  const rootId = requireValue(rootDocRow.rows[0], "root page doc id").doc_id;

  await insertRelease(db, world, {
    tenant: world.tenant,
    site: world.site,
    kind: "page",
    path: midPath,
    reach: "listed",
    body: pageBody({ title: "Ministry", path: midPath, blocks: [] }),
  });

  await insertRelease(db, world, {
    tenant: world.tenant,
    site: world.site,
    kind: "page",
    path: leafPath,
    reach: "listed",
    body: pageBody({ title: "Our team", path: leafPath, blocks: [] }),
  });

  await page.addInitScript(() => {
    window.__pageTrailShifts = [];

    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        window.__pageTrailShifts?.push(JSON.stringify(entry));
      }
    });

    observer.observe({ type: "layout-shift", buffered: true });
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  const response = await page.goto(at(leafPath));
  expect(response?.status()).toBe(200);

  const nav = page.getByRole("navigation", { name: "Breadcrumb" });
  await expect(nav).toBeVisible();
  await expect(nav.getByRole("link", { name: "About us" })).toHaveAttribute(
    "href",
    rootPath,
  );
  await expect(nav.getByRole("link", { name: "Ministry" })).toHaveAttribute(
    "href",
    midPath,
  );
  await expect(nav.getByText("Our team")).toHaveAttribute(
    "aria-current",
    "page",
  );

  const cls = measureLayoutShift(
    await page.evaluate(() => window.__pageTrailShifts ?? []),
  );

  expect(cls).toBeGreaterThanOrEqual(0);
  expect(cls).toBeLessThan(0.1);
  saveOptionalTrailMetric(
    "public-page-trail-cls.txt",
    `CLS=${cls.toFixed(4)}\n`,
  );
  await info.attach("public-page-trail-cls.txt", {
    body: `CLS=${cls.toFixed(4)}`,
    contentType: "text/plain",
  });

  const scan = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();

  expect(scan.violations.map(({ id, impact }) => ({ id, impact }))).toEqual([]);

  await saveOptionalTrailShot(page, "10-public-visitor-breadcrumb.png");

  await page.setViewportSize({ width: 390, height: 844 });

  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );

  expect(overflow).toBeLessThanOrEqual(2);
  await saveOptionalTrailShot(page, "11-public-visitor-breadcrumb-390px.png");

  await page.setViewportSize({ width: 1440, height: 900 });
  await nav.getByRole("link", { name: "Ministry" }).click();
  await expect(
    page.getByRole("heading", { name: "Ministry", level: 1 }),
  ).toBeVisible();

  await insertRelease(db, world, {
    tenant: world.tenant,
    site: world.site,
    pageId: rootId,
    kind: "page",
    path: rootPath,
    reach: "listed",
    body: pageBody({ title: "Who we are", path: rootPath, blocks: [] }),
  });

  await page.goto(at(leafPath));
  await expect(nav.getByRole("link", { name: "Who we are" })).toHaveAttribute(
    "href",
    rootPath,
  );

  await withdrawPath(db, world, midPath);
  await page.goto(at(leafPath));
  await expect(nav.getByRole("link", { name: "Who we are" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Ministry" })).toHaveCount(0);
  await expect(nav.getByText("Our team")).toHaveAttribute(
    "aria-current",
    "page",
  );
});

test("a repair and a withdrawal lead straight to the live page only on public reads", async ({
  page,
}) => {
  const suffix = randomUUID().slice(0, 8);
  const legacy = `/old-camp-${suffix}`;
  const source = `/closed-camp-${suffix}`;
  const destination = `/camp-guide-${suffix}`;
  const current = await publishPlainPage(db, world, source, "Camp");
  const target = await publishPlainPage(db, world, destination, "Guide");

  const heads = await db.query<{ doc_id: string }>(
    "select doc_id from public.site_release_heads where tenant_id=$1 and site_id=$2 and release_id=$3",
    [world.tenant, world.site, current],
  );

  const doc = requireValue(heads.rows[0], "camp").doc_id;
  const run = keepAs(db, { user: world.user });

  const publisher = {
    sub: "user",
    headers: {
      "x-asym-tenant": world.tenant,
      "x-asym-assignment": world.assignment,
    },
  };

  const scope = `${lit(world.tenant)},${lit(world.site)}`;
  await db.query("begin");

  try {
    await db.query("delete from authz.memberships where user_id=$1", [
      world.user,
    ]);
    await db.query(
      "insert into authz.memberships(id,user_id,tenant_id,role,staff_role,is_active) values ($1,$2,$3,'staff','development',true)",
      [world.assignment, world.user, world.tenant],
    );

    for (const command of [
      `repair_site_address(${scope},${lit(legacy)},${lit(target)},null,${lit(randomUUID())})`,
      `withdraw_site_page_to(${scope},${lit(doc)},'Season ended',${lit(current)},${lit(target)})`,
    ]) {
      const answer = await run(
        "authenticated",
        publisher,
        `select public.${command}`,
      );

      expect(answer.code, answer.message).toBeNull();
    }

    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }

  const query = "?next=%2Felsewhere&via=church&via=camp";
  const headers = { host: new URL(at(source)).host };

  for (const path of [legacy, source]) {
    const url = `http://127.0.0.1:${PUBLIC_RELEASE_PORT}${path}${query}`;
    const get = await rawGet(world.host, path + query);
    expect(get.status).toBe(308);
    expect(get.headers.location).toBe(destination + query);
    expect(get.headers["cache-control"]).toBe("private, no-store");
    const head = await page.request.head(url, { headers, maxRedirects: 0 });
    expect(head.status()).toBe(308);
    expect(head.headers().location).toBe(destination + query);
    expect(head.headers()["cache-control"]).toBe("private, no-store");
    const post = await page.request.post(url, { headers, maxRedirects: 0 });
    expect(post.headers().location).toBeUndefined();
  }

  await withdrawPath(db, world, destination);

  for (const path of [legacy, source]) {
    const response = await page.goto(at(path));
    expect(response?.status()).toBe(404);
    expect(response?.headers().location).toBeUndefined();
    await expect(
      page.getByRole("heading", { name: "Page not found" }),
    ).toBeVisible();
  }
});
