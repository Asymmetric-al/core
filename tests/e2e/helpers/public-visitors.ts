import { createHash, randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";
import { Client } from "pg";
import sharp from "sharp";
import { z } from "zod";
import { authMailPorts } from "../../../scripts/e2e/auth-mail-ports.mjs";
import { localDatabase } from "../../../scripts/e2e/server-env.mjs";
import { insertRelease } from "../../unit/acceptance/issue-2680/public-admission-fixture";
import { sessionAccessToken, sessionCookies } from "./auth-mail";
import {
  createDonorLogin,
  createGivingWorld,
  journeyAccounts,
  JOURNEY_INTERNAL_FUND_NOTE,
  linkNamedDonor,
  removeDonorLogin,
  removeGivingWorld,
} from "./guest-giving";
import type { GivingWorld } from "./guest-giving";
import {
  firstRow,
  pageBody,
  pageHolding,
  releaseOrigin,
  withdrawPath,
} from "./public-release";
import { requireValue } from "./require-value";

const ports = authMailPorts();
export const adminOrigin = `http://localhost:${ports.admin}`;
export const core = releaseOrigin("localhost");
export const draft = "Juniper & Finch <private draft>";
export const HOST_PREFIX = "__Host-";

export const privateWords = [
  "Journey legal name",
  "Field Team Hidden",
  JOURNEY_INTERNAL_FUND_NOTE,
  "79461382",
  "794613.82",
  "794,613.82",
  "79,461,382",
  "Hidden Internal Fund",
  draft,
  "visitor-private-",
  "inert-visitor",
  "data-tenant-assignment",
  "data-tenant-scope",
];

export const digest = (bytes: Buffer | string) =>
  createHash("sha256").update(bytes).digest("hex");

function storageFixture() {
  const url = new URL(
    "/storage/v1/object/cms-media",
    process.env.NEXT_PUBLIC_SUPABASE_URL,
  );

  const key = requireValue(
    process.env.SUPABASE_SERVICE_ROLE_KEY,
    "local Storage key",
  );

  if (
    url.protocol !== "http:" ||
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  ) {
    throw new Error("Public images require local Storage.");
  }

  return {
    url: url.href,
    headers: { apikey: key, Authorization: `Bearer ${key}` },
  };
}

function localClient(url: string | undefined) {
  return new Client({
    connectionString: requireValue(localDatabase(url), "loopback database"),
  });
}

function siteFixture(giving: GivingWorld, side: "A" | "B") {
  const name = side === "A" ? "Cedarfield" : "Roseharbor";
  const tenant = giving.tenants[side];
  const asset = randomUUID();

  return {
    marker: name,
    tenant,
    site: giving.sites[`site${side}`],
    host: giving.hosts[`site${side}`],
    title: `About ${name}`,
    summary: `How ${name} serves families`,
    menu: `${name} stories`,
    asset,
    key: `${tenant}/${asset}/w960.png`,
    src: `/api/media/${asset}?variant=w960`,
    color: side === "A" ? "#275b7b" : "#8f422a",
    user: randomUUID(),
    assignment: randomUUID(),
    imageHash: "",
  };
}

export type Site = ReturnType<typeof siteFixture>;

async function installSite(db: Client, site: Site) {
  const { url, headers } = storageFixture();
  const width = 960;
  const height = 540;

  const png = await sharp({
    create: { width, height, channels: 3, background: site.color },
  })
    .png()
    .toBuffer();

  const uploaded = await fetch(`${url}/${site.key}`, {
    method: "POST",
    redirect: "error",
    headers: { ...headers, "Content-Type": "image/png" },
    body: png,
  });

  expect(uploaded.status).toBe(200);
  site.imageHash = digest(png);

  await db.query("insert into auth.users (id,email) values ($1,$2)", [
    site.user,
    `visitor-private-${site.user}@example.test`,
  ]);
  await db.query("update public.sites set name=$1 where id=$2", [
    site.marker,
    site.site,
  ]);

  const variants = {
    w960: {
      key: site.key,
      width,
      height,
      byte_size: png.length,
      mime_type: "image/png",
    },
  };

  await db.query(
    `insert into public.media_assets
    (id,tenant_id,status,declared_byte_size,declared_mime_type,mime_type,content_hash,master_key,byte_size,width,height,variants,created_by)
    values ($1,$2,'ready',$3,'image/png','image/png',$4,$5,$3,$8,$9,$6::jsonb,$7)`,
    [
      site.asset,
      site.tenant,
      png.length,
      site.imageHash,
      site.key,
      JSON.stringify(variants),
      site.user,
      width,
      height,
    ],
  );
  await insertRelease(db, site, {
    ...site,
    path: "/",
    kind: "page",
    body: pageBody({ title: site.marker, path: "/", blocks: [] }),
  });
  await insertRelease(db, site, {
    ...site,
    path: null,
    kind: "navigation",
    body: { label: "Main", items: [{ label: site.menu, href: "/about" }] },
  });
}

export async function releaseAbout({ db, studio }: Visitors, site: Site) {
  const path = "/about";
  await withdrawPath(db, site, path);

  const body = pageBody({
    title: site.title,
    path,
    summary: site.summary,
    blocks: [
      {
        blockType: "media-feature",
        title: `Meet ${site.marker}`,
        body: `${site.marker} works with local churches.`,
        mediaId: site.asset,
        mediaAlt: `${site.marker} team`,
      },
    ],
  });

  const release = await insertRelease(db, site, {
    ...site,
    ...(await pageHolding(db, site, path)),
    kind: "page",
    path,
    body,
  });

  await db.query(
    "insert into public.media_uses(tenant_id,asset_id,release_id,created_by) values ($1,$2,$3,$4)",
    [site.tenant, site.asset, release, site.user],
  );

  const id = firstRow(
    (
      await db.query<{ doc_id: string }>(
        "select doc_id from public.site_releases where id=$1",
        [release],
      )
    ).rows,
    "about page",
  ).doc_id;

  await studio.query("delete from cms.pages where site_id=$1 and tenant=$2", [
    site.site,
    site.tenant,
  ]);
  await studio.query(
    "insert into cms.pages(id,tenant,site_id,slug,title,_status) values ($1,$2,$3,'about',$4,'draft')",
    [id, site.tenant, site.site, draft],
  );

  return id;
}

export async function createVisitors() {
  const db = localClient(process.env.PUBLIC_RELEASE_E2E_DB_URL);

  const studio = localClient(
    localDatabase(process.env.PUBLIC_RELEASE_REPLAY_DB_URL) ??
      localDatabase(process.env.PAYLOAD_DATABASE_URI) ??
      process.env.PUBLIC_RELEASE_E2E_DB_URL,
  );

  await studio.connect();

  const tables = await studio.query<{ presentations: string | null }>(
    "select to_regclass('cms.site_presentations') as presentations",
  );

  if (!tables.rows[0]?.presentations) {
    await studio.end();
    throw new Error(
      "Run bun run cms:migrate on the local Payload database before testing public visitors.",
    );
  }

  await db.connect();
  const giving = await createGivingWorld(db, journeyAccounts());
  const a = siteFixture(giving, "A");
  const b = siteFixture(giving, "B");
  const logins: string[] = [];
  const credentials: string[] = [];

  async function close() {
    try {
      const { url, headers } = storageFixture();

      const removed = await fetch(url, {
        method: "DELETE",
        redirect: "error",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ prefixes: [a.key, b.key] }),
      });

      expect(removed.ok).toBe(true);
    } finally {
      try {
        await studio.query(
          "delete from cms.pages where site_id=any($1::uuid[])",
          [[a.site, b.site]],
        );
        await studio.query(
          "delete from cms.site_presentations where id=any($1::uuid[])",
          [[a.site, b.site]],
        );
        await studio.query(
          "delete from cms.principal_links where id=any($1::uuid[])",
          [logins],
        );
      } finally {
        await studio.end();
      }

      await removeGivingWorld(db, giving);
      await db.query("delete from auth.users where id=any($1::uuid[])", [
        [a.user, b.user],
      ]);

      for (const id of logins) {
        await removeDonorLogin(id);
      }

      await db.end();
    }
  }

  try {
    for (const site of [a, b]) {
      await installSite(db, site);
      await studio.query(
        "insert into cms.site_presentations(id,tenant) values ($1,$2)",
        [site.site, site.tenant],
      );
    }

    await db.query(
      "insert into public.donations(tenant_id, amount, intake_format) values ($1,79461382,'legacy_header')",
      [a.tenant],
    );

    return { a, b, db, studio, logins, credentials, close };
  } catch (error) {
    await close();
    throw error;
  }
}

export type Visitors = Awaited<ReturnType<typeof createVisitors>>;

export type Identity =
  | "donor"
  | "missionary"
  | "staff A"
  | "staff B"
  | "expired";

export async function proveIdentity(
  page: Page,
  world: Visitors,
  identity: Identity,
) {
  const email = `visitor-private-${randomUUID()}@example.test`;
  const password = `Private-${randomUUID()}!`;
  const id = await createDonorLogin(email, password);
  world.logins.push(id);

  const role =
    identity === "donor" || identity === "missionary" ? identity : "staff";

  const origin = role === "staff" ? adminOrigin : core;

  const tenant = identity === "staff B" ? world.b.tenant : world.a.tenant;
  await world.db.query(
    "insert into authz.memberships(user_id,tenant_id,role,staff_role,is_tenant_admin) values ($1,$2,$3,$4,$5)",
    [
      id,
      tenant,
      role,
      role === "staff" ? "development" : null,
      role === "staff",
    ],
  );

  if (identity === "donor") {
    await linkNamedDonor(world.db, id, tenant, email, "Visitor-private-donor");
  }

  const signedIn = await page.request.post(`${origin}/api/auth/sign-in`, {
    data: { email, password },
    headers: { origin },
    timeout: 120_000,
  });

  expect(signedIn.status(), identity).toBe(200);
  const stored = await sessionCookies(page);
  const token = sessionAccessToken(stored);

  const cookies = stored.map(({ name, value }) => ({
    name: name.replace(HOST_PREFIX, ""),
    value,
  }));

  world.credentials.push(token, ...cookies.map(({ value }) => value));

  const answer = await page.request.get(`${origin}/api/auth/session`, {
    timeout: 120_000,
  });

  expect(answer.status()).toBe(200);

  const session = z
    .object({ user: z.object({ id: z.uuid() }) })
    .parse(await answer.json());

  expect(session.user.id).toBe(id);

  if (identity === "expired") {
    const aged = await world.db.query(
      "update auth.sessions set created_at=clock_timestamp()-interval '13 hours' where user_id=$1",
      [id],
    );

    expect(aged.rowCount).toBe(1);

    const expired = await page.request.get(`${origin}/${tenant}/dashboard`, {
      maxRedirects: 0,
    });

    expect(expired.status()).toBe(307);
    expect(expired.headers().location).toContain("/login");
  }

  return { id, cookies, token };
}
