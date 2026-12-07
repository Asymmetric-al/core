import { randomUUID } from "node:crypto";

import { expect, test } from "@playwright/test";
import pg from "pg";

import {
  createGivingWorld,
  journeyAccounts,
  removeGivingWorld,
  type GivingWorld,
} from "./helpers/guest-giving";
import {
  PUBLIC_RELEASE_PORT,
  publishPlainPage,
  rawGet,
  releaseOrigin,
  seedReleaseWorld,
  type ReleaseWorld,
} from "./helpers/public-release";

const DB_URL = process.env.PUBLIC_RELEASE_E2E_DB_URL ?? "";
const SITE_A_NAME = "Harbor Light Mission";
const SITE_B_NAME = "Beacon Field Fellowship";

let db: pg.Client;
let giving: GivingWorld;
let world: ReleaseWorld;
let siteBId: string;
let siteBHost: string;

const at = (host: string, path: string) => `${releaseOrigin(host)}${path}`;

test.beforeAll(async () => {
  if (!DB_URL) {
    throw new Error(
      "PUBLIC_RELEASE_E2E_DB_URL is not set: run this through `bun run test:e2e:public-release`, which reads it from the local Supabase stack.",
    );
  }
  db = new pg.Client({ connectionString: DB_URL });
  await db.connect();
  giving = await createGivingWorld(db, journeyAccounts());
  world = await seedReleaseWorld(db, giving, 0);

  await db.query(
    "UPDATE public.sites SET name = $2, footer_credit = false WHERE id = $1",
    [world.site, SITE_A_NAME],
  );
  await publishPlainPage(db, world, "/identity-check", "Harbor Light About");

  siteBId = randomUUID();
  siteBHost = `site-b-${siteBId.slice(0, 8)}.localhost`;
  await db.query(
    `INSERT INTO public.sites (id, tenant_id, name, is_default, status, primary_domain, footer_credit)
     VALUES ($1, $2, $3, false, 'active', $4, true)`,
    [siteBId, world.tenant, SITE_B_NAME, siteBHost],
  );
  await db.query(
    `INSERT INTO public.site_domains (tenant_id, site_id, host, surfaces, state, is_home)
     VALUES ($1, $2, $3, ARRAY['website']::text[], 'active', false)`,
    [world.tenant, siteBId, siteBHost],
  );

  const worldB: ReleaseWorld = { ...world, site: siteBId, host: siteBHost };
  await publishPlainPage(db, worldB, "/", "Beacon Field Home");
  await publishPlainPage(db, worldB, "/identity-check", "Beacon Field About");
});

test.afterAll(async () => {
  if (giving) await removeGivingWorld(db, giving);
  if (world) {
    await db.query("DELETE FROM auth.users WHERE id = $1", [world.user]);
  }
  await db?.end();
});

test("two Sites serve their own names, footer credit settings, and clean organization metadata with no manifest", async ({
  page,
}) => {
  const responseA = await page.goto(at(world.host, "/identity-check"));
  expect(responseA?.status()).toBe(200);
  await expect(
    page.getByRole("heading", { level: 1, name: "Harbor Light About" }),
  ).toBeVisible();
  await expect(page.getByRole("banner")).toContainText(SITE_A_NAME);
  await expect(page.getByRole("contentinfo")).toContainText(SITE_A_NAME);
  await expect(
    page.getByRole("contentinfo").locator('a[href="https://asymmetric.al/"]'),
  ).toHaveCount(0);

  const rawA = await rawGet(world.host, "/identity-check");
  expect(rawA.body).toContain(
    `<meta name="application-name" content="${SITE_A_NAME}"/>`,
  );
  expect(rawA.body).not.toContain("og-image.png");
  expect(rawA.body).not.toContain('name="keywords"');
  expect(rawA.body).not.toContain('name="twitter:creator"');
  expect(rawA.body).not.toContain('name="msvalidate.01"');
  expect(rawA.body).not.toContain('rel="manifest"');

  const responseB = await page.goto(at(siteBHost, "/identity-check"));
  expect(responseB?.status()).toBe(200);
  await expect(
    page.getByRole("heading", { level: 1, name: "Beacon Field About" }),
  ).toBeVisible();
  await expect(page.getByRole("banner")).toContainText(SITE_B_NAME);
  await expect(page.getByRole("contentinfo")).toContainText(SITE_B_NAME);
  await expect(
    page.getByRole("contentinfo").locator('a[href="https://asymmetric.al/"]'),
  ).toBeVisible();

  const rawB = await rawGet(siteBHost, "/identity-check");
  expect(rawB.body).toContain(
    `<meta name="application-name" content="${SITE_B_NAME}"/>`,
  );
  expect(rawB.body).not.toContain("og-image.png");
  expect(rawB.body).not.toContain('rel="manifest"');
});

test("moving a name to the other Site serves the new Site's name, credit, and page with no old cached page", async ({
  page,
}) => {
  expect((await page.goto(at(world.host, "/identity-check")))?.status()).toBe(
    200,
  );
  await expect(
    page.getByRole("heading", { level: 1, name: "Harbor Light About" }),
  ).toBeVisible();

  await db.query("BEGIN");
  try {
    await db.query(
      "UPDATE public.sites SET primary_domain = NULL WHERE id = $1",
      [world.site],
    );
    await db.query(
      "DELETE FROM public.site_domains WHERE tenant_id = $1 AND host = $2",
      [world.tenant, world.host],
    );
    await db.query(
      `INSERT INTO public.site_domains (tenant_id, site_id, host, surfaces, state, is_home)
       VALUES ($1, $2, $3, ARRAY['website']::text[], 'active', false)`,
      [world.tenant, siteBId, world.host],
    );
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }

  const moved = await page.goto(at(world.host, "/identity-check"));
  expect(moved?.status()).toBe(200);
  await expect(
    page.getByRole("heading", { level: 1, name: "Beacon Field About" }),
  ).toBeVisible();
  await expect(page.getByText("Harbor Light About")).toHaveCount(0);
  await expect(page.getByRole("banner")).toContainText(SITE_B_NAME);
  await expect(
    page.getByRole("contentinfo").locator('a[href="https://asymmetric.al/"]'),
  ).toBeVisible();
});

test("Core's own host keeps its own brand, footer credit, and metadata defaults", async ({
  page,
}) => {
  const coreHost = `localhost:${PUBLIC_RELEASE_PORT}`;
  const response = await page.goto(`http://${coreHost}/privacy`);
  expect(response?.status()).toBe(200);
  await expect(
    page.getByRole("contentinfo").locator('a[href="https://asymmetric.al/"]'),
  ).toBeVisible();
  const raw = await rawGet(coreHost, "/privacy");
  expect(raw.body).toContain("og-image.png");
  expect(raw.body).toContain('name="twitter:creator"');
  expect(raw.body).toContain('name="application-name"');
});
