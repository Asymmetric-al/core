import { randomUUID } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";
import pg from "pg";

import { publishedPageURL } from "../../apps/admin/src/cms-ui/web-studio/collections/shared/document-workspace/use-published-page-url";
import {
  createGivingWorld,
  journeyAccounts,
  removeGivingWorld,
  type GivingWorld,
} from "./helpers/guest-giving";
import {
  breakAdmission,
  databaseReads,
  EXTENSION_LIKE_PATHS,
  liveHeads,
  mendAdmission,
  onLocalServer,
  publishPlainPage,
  rawGet,
  releaseOrigin,
  restrictWorker,
  SEED_WORKER_PAGES,
  seedReleaseWorld,
  wayBackHost,
  withdrawPath,
  withFailingReleaseRead,
  withNoReleaseRow,
  WORDS,
  type ReleaseWorld,
} from "./helpers/public-release";

const RESTRICTION_BOUND_MS = 2_000;
const DB_URL = process.env.PUBLIC_RELEASE_E2E_DB_URL ?? "";

let db: pg.Client;
let giving: GivingWorld;
let world: ReleaseWorld;

const at = (path: string) => `${releaseOrigin(world.host)}${path}`;

async function expectHome(page: Page) {
  await expect(
    page.getByRole("heading", { name: WORDS.homeHeadline }),
  ).toBeVisible();
}

test.beforeAll(async () => {
  if (!DB_URL)
    throw new Error(
      "PUBLIC_RELEASE_E2E_DB_URL is not set: run this through `bun run test:e2e:public-release`, which reads it from the local Supabase stack.",
    );
  db = new pg.Client({ connectionString: DB_URL });
  await db.connect();
  giving = await createGivingWorld(db, journeyAccounts());
  world = await seedReleaseWorld(db, giving);
});

test.afterAll(async () => {
  if (giving) await removeGivingWorld(db, giving);
  if (world)
    await db.query("DELETE FROM auth.users WHERE id = $1", [world.user]);
  await db?.end();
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

test("a page renders its seven blocks through the registry: stored markup stays text, links come from the parse step, images are refused and an unknown block is dropped", async ({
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
  ])
    await expect(main.getByRole("heading", { name: heading })).toBeVisible();
  await expect(main.getByText(WORDS.richParagraph)).toBeVisible();
  await expect(main.getByText(WORDS.faqAnswer)).toBeVisible();
  await expect(main.getByText(WORDS.statLabel)).toBeVisible();
  await expect(main.getByText(WORDS.quote)).toBeVisible();
  expect(
    await page.evaluate(
      () => (window as { __releaseMarkup?: number }).__releaseMarkup,
    ),
  ).toBeUndefined();
  await expect(main.locator("b, iframe, img")).toHaveCount(0);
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
  const passed: { path: string; prefetch: boolean }[] = [];
  await page.route(`${releaseOrigin(world.host)}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith("/_next/")) return route.continue();
    if (
      url.pathname !== "/" &&
      url.pathname !== "/privacy" &&
      !url.pathname.startsWith("/about-us")
    )
      return route.abort();
    passed.push({
      path: url.pathname,
      prefetch: route.request().headers()["next-router-prefetch"] === "1",
    });
    return route.continue();
  });
  const reached = (path: string) =>
    passed.filter((request) => request.path.startsWith(path));
  const readsSince = async (before: { admit_public_request: number }) =>
    (await databaseReads(db)).admit_public_request -
    before.admit_public_request;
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
  await page.waitForLoadState("networkidle");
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
  await page.waitForLoadState("networkidle");
  await expect
    .poll(() => readsSince(before), {
      message: `requests that reached the Site: ${JSON.stringify(passed)}`,
    })
    .toBe(passed.length);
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
  for (const path of ["/maplibre/about-us", "/og-image.png"]) {
    const forged = await rawGet(world.host, path, {
      "x-asym-release-id": world.releases.about,
    });
    expect(forged.body, path).not.toContain(WORDS.aboutSummary);
  }
  expect(await databaseReads(db)).toEqual(before);
});

test("a root file name no file holds runs the proxy as any page path does: sent with a forged live release ID, it answers the empty 404 and reads no body", async () => {
  const before = await databaseReads(db);
  const forged = await rawGet(world.host, "/about-us.json", {
    "x-asym-release-id": world.releases.about,
  });
  expect(forged.status).toBe(404);
  expect(forged.body).toBe("");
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
  await expect(page).toHaveTitle("Not Found | Give Hope");
  const main = page.getByRole("main");
  await expect(
    main.getByRole("heading", { level: 1, name: "Page not found" }),
  ).toBeVisible();
  await expect(
    main.getByRole("link", { name: "Go to the home page" }),
  ).toHaveAttribute("href", "/");
  await expect(page.locator("#__next_error__")).toHaveCount(0);
});

test("a failed admission answers 503 with no-store, and the next request after it mends is served: the failure was not cached", async ({
  page,
}) => {
  expect((await page.goto(at("/about-us")))?.status()).toBe(200);
  await breakAdmission(db);
  try {
    const failed = await page.goto(at("/about-us"));
    expect(failed?.status()).toBe(503);
    expect(failed?.headers()["cache-control"]).toContain("no-store");
  } finally {
    await mendAdmission(db);
  }
  expect((await page.goto(at("/about-us")))?.status()).toBe(200);
  await expect(
    page.getByRole("heading", { level: 1, name: WORDS.aboutTitle }),
  ).toBeVisible();
});

test("checkout's way back from the organization's home to the Site the gift came from lands on the Site's home page", async ({
  page,
}) => {
  const host = await wayBackHost(db, giving);
  expect(host).toBe(world.host);
  const response = await page.goto(onLocalServer(`https://${host}`));
  expect(response?.status()).toBe(200);
  await expectHome(page);
});

test("Web Studio's View live page for the live home page opens the Site's home page", async ({
  page,
}) => {
  const url = publishedPageURL(
    {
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
    },
    world.host,
  );
  expect(url).toBe(`https://${world.host}/`);
  const response = await page.goto(onLocalServer(url!));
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

test("the reserved index address cannot serve a legacy page or a soft not-found", async () => {
  const legacy = "Legacy page at the transport address";
  await publishPlainPage(db, world, "/index", legacy);
  for (const path of ["/index", "/%69ndex", "/index.rsc", "/%69ndex.rsc"]) {
    const answer = await rawGet(world.host, path);
    expect.soft(answer.body.includes(legacy), path).toBe(false);
    if (path === "/index" || path === "/index.rsc") {
      expect.soft(answer.status, path).toBe(200);
      expect.soft(answer.body.includes(WORDS.homeHeadline), path).toBe(true);
    } else {
      expect.soft(answer.status, path).toBe(404);
      expect.soft(answer.body.length, path).toBe(0);
    }
  }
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
      page.getByRole("heading", { level: 1, name: "Something went wrong" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Page not found" }),
    ).toHaveCount(0);
    await expect(page.getByText(title)).toHaveCount(0);
  });
  const served = await page.goto(at(path));
  expect(served?.status()).toBe(200);
  await expect(
    page.getByRole("heading", { level: 1, name: title }),
  ).toBeVisible();
});

test("a withdrawn page answers 404 on the next request, its body still cached", async ({
  page,
}) => {
  const path = world.workerPaths[0]!;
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
