import { randomUUID } from "node:crypto";
import type { UUID } from "node:crypto";
import http from "node:http";

import type pg from "pg";
import { z } from "zod";

import {
  serializeNavigationForPublish,
  serializePageForPublish,
} from "../../../apps/admin/src/cms/publish-serializer";
import { findPageStarter } from "../../../apps/admin/src/cms/starters";
import { insertRelease } from "../../unit/acceptance/issue-2680/public-admission-fixture";
import type { GivingWorld } from "./guest-giving";

type ReleaseExtra = Partial<
  Omit<
    Parameters<typeof insertRelease>[2],
    "tenant" | "site" | "path" | "kind" | "body"
  >
>;

function firstRow<T>(rows: readonly T[], label: string): T {
  const row = rows[0];

  if (row === undefined) {
    throw new Error(`Expected row for ${label}.`);
  }

  return row;
}

export const PUBLIC_RELEASE_PORT = Number(
  process.env.PUBLIC_RELEASE_DONOR_PORT || 3168,
);

export const releaseOrigin = (host: string) =>
  `http://${host}:${PUBLIC_RELEASE_PORT}`;

export const SEED_WORKER_PAGES = 24;

export const WORDS = {
  homeHeadline: "Serving the nations together",
  homeAction: "Read about us",
  aboutTitle: "About our ministry",
  aboutSummary: "Who we are and how we serve.",
  aboutHero: "Who we are",
  richHeading: "Our story",
  richParagraph: "We began with a handful of families.",
  outsideLink: "our partner network",
  scriptLink: "a link that must not run",
  ctaHeadline: "Join the work",
  ctaLabel: "Give today",
  faqQuestion: "How are gifts used?",
  faqAnswer: "Every gift goes to the work it names.",
  statValue: "42",
  statLabel: "Families sent",
  quote: "<b>Bold claim</b><script>window.__releaseMarkup = 1</script>",
  attribution: "A ministry partner",
  featureTitle: "Field work",
  linkOnlyHeadline: "A page shared by link",
} as const;

const text = (value: string) => ({
  type: "text",
  text: value,
  format: 0,
  version: 1,
});

const paragraph = (...children: unknown[]) => ({
  type: "paragraph",
  children,
  version: 1,
});

const link = (url: string, label: string, newTab = false) => ({
  type: "link",
  fields: { linkType: "custom", url, newTab },
  children: [text(label)],
  version: 1,
});

const richText = (...children: unknown[]) => ({
  root: { type: "root", children, version: 1 },
});

function pageBody(input: {
  title: string;
  path: string;
  summary?: string | null;
  blocks: unknown[];
  family?: "standard" | "missionary" | "project";
  missionaryId?: string | null;
  fundId?: string | null;
}) {
  return {
    schemaVersion: 1,
    family: input.family ?? "standard",
    title: input.title,
    slug: input.path === "/" ? "home" : input.path.slice(1),
    path: input.path,
    summary: input.summary ?? null,
    seoDescription: input.summary ?? null,
    missionaryId: input.missionaryId ?? null,
    fundId: input.fundId ?? null,
    blocks: input.blocks,
    content: null,
    legacyContentFallback: false,
  };
}

export const HOME_BODY = pageBody({
  title: "Home",
  path: "/",
  summary: "A sending organization's home page.",
  blocks: [
    {
      blockType: "hero",
      eyebrow: "Welcome",
      headline: WORDS.homeHeadline,
      subheading: "Sending and caring for workers since 1990.",
      backgroundImageId: null,
      backgroundImageAlt: null,
      primaryCtaLabel: WORDS.homeAction,
      primaryCtaHref: "https:about-us",
    },
  ],
});

export function aboutBody(mediaId: string) {
  return pageBody({
    title: WORDS.aboutTitle,
    path: "/about-us",
    summary: WORDS.aboutSummary,
    blocks: [
      {
        blockType: "hero",
        eyebrow: null,
        headline: WORDS.aboutHero,
        subheading: null,
        backgroundImageId: mediaId,
        backgroundImageAlt: "A team at work",
        primaryCtaLabel: null,
        primaryCtaHref: null,
      },
      {
        blockType: "rich-text",
        heading: WORDS.richHeading,
        body: richText(
          {
            type: "heading",
            tag: "h1",
            children: [text("Authored story heading")],
            version: 1,
          },
          paragraph(text(WORDS.richParagraph)),
          paragraph(
            text("Read about "),
            link("https://example.org/partners", WORDS.outsideLink, true),
            text(" and "),
            link(["javascript", "alert(1)"].join(":"), WORDS.scriptLink),
            text("."),
          ),
        ),
      },
      {
        blockType: "media-feature",
        title: WORDS.featureTitle,
        body: "Workers in the field.",
        mediaId,
        mediaAlt: "Workers in the field",
        mediaCaption: "In the field",
      },
      {
        blockType: "call-to-action",
        headline: WORDS.ctaHeadline,
        copy: "Your gift sends workers.",
        buttonLabel: WORDS.ctaLabel,
        buttonHref: "/checkout?fund=general",
        openInNewTab: false,
      },
      {
        blockType: "faq",
        heading: "Questions",
        items: [{ question: WORDS.faqQuestion, answer: WORDS.faqAnswer }],
      },
      {
        blockType: "impact-stats",
        heading: "Our reach",
        items: [
          {
            label: WORDS.statLabel,
            value: WORDS.statValue,
            description: "Since we began.",
          },
        ],
      },
      {
        blockType: "testimonial",
        quote: WORDS.quote,
        attribution: WORDS.attribution,
        role: "Pastor",
      },
      {
        blockType: "unknown-widget",
        html: "<iframe src='https://example.org'></iframe>",
      },
    ],
  });
}

const LINK_ONLY_BODY = pageBody({
  title: "Shared by link",
  path: "/shared-by-link",
  blocks: [
    {
      blockType: "hero",
      eyebrow: null,
      headline: WORDS.linkOnlyHeadline,
      subheading: null,
      backgroundImageId: null,
      backgroundImageAlt: null,
      primaryCtaLabel: null,
      primaryCtaHref: null,
    },
  ],
});

function workerBody(path: string, name: string, worker: string) {
  return pageBody({
    title: name,
    path,
    family: "missionary",
    missionaryId: worker,
    summary: `${name} serves in the field.`,
    blocks: [
      {
        blockType: "hero",
        eyebrow: "Worker",
        headline: name,
        subheading: null,
        backgroundImageId: null,
        backgroundImageAlt: null,
        primaryCtaLabel: "Give",
        primaryCtaHref: `/checkout?missionary=${worker}`,
      },
      {
        blockType: "rich-text",
        heading: "News",
        body: richText(
          paragraph(text(`${name} writes about the year's work.`)),
          paragraph(link("/about-us", "About the ministry")),
        ),
      },
    ],
  });
}

export type ReleaseWorld = {
  user: UUID;
  site: string;
  host: string;
  tenant: string;
  releases: { home: string; about: string; linkOnly: string; restrict: string };
  restrictParty: string;
  restrictWorker: string;
  restrictPath: string;
  workerPaths: string[];
  assignment: UUID;
};

export const EXTENSION_LIKE_PATHS = [
  "/mexico",
  "/team-js",
  "/updates-woff2",
] as const;

export function publishPlainPage(
  db: pg.Client,
  world: ReleaseWorld,
  path: string,
  title: string,
) {
  return insertRelease(
    db,
    { user: world.user, assignment: world.assignment },
    {
      tenant: world.tenant,
      site: world.site,
      path,
      kind: "page",
      body: pageBody({ title, path, blocks: [] }),
    },
  );
}

async function seedWorker(
  db: pg.Client,
  tenant: string,
  entity: string,
  name: string,
) {
  const party = randomUUID();
  const worker = randomUUID();
  await db.query(
    `INSERT INTO public.parties (id, tenant_id, display_name, public_alias, security_level, security_level_source, do_not_publish)
     VALUES ($1, $2, $3, $3, 'standard', 'manual', false)`,
    [party, tenant, name],
  );
  await db.query(
    `INSERT INTO public.missionaries (id, tenant_id, party_id, profile_id, legal_entity_id)
     VALUES ($1, $2, $3, null, $4)`,
    [worker, tenant, party, entity],
  );

  return { party, worker };
}

export async function seedReleaseWorld(
  db: pg.Client,
  giving: GivingWorld,
  workerPages = SEED_WORKER_PAGES,
): Promise<ReleaseWorld> {
  const tenant = giving.tenants.A;
  const site = giving.sites.siteA;
  const host = giving.hosts.siteA;
  const user = randomUUID();
  const ids = { user, assignment: randomUUID() };

  const entity = firstRow(
    (
      await db.query<{ id: string }>(
        "SELECT id FROM public.legal_entities WHERE tenant_id = $1 ORDER BY name LIMIT 1",
        [tenant],
      )
    ).rows,
    "legal_entities",
  ).id;

  await db.query("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [
    user,
    `public-release-${user.slice(0, 8)}@example.test`,
  ]);

  const page = (path: string, body: unknown, extra: ReleaseExtra = {}) =>
    insertRelease(db, ids, {
      tenant,
      site,
      path,
      kind: "page",
      body,
      ...extra,
    });

  const home = await page("/", HOME_BODY);
  const about = await page("/about-us", aboutBody(randomUUID()));

  const linkOnly = await page("/shared-by-link", LINK_ONLY_BODY, {
    reach: "link_only",
  });

  const workerPaths: string[] = [];

  for (let index = 1; index <= workerPages; index += 1) {
    const name = `Worker ${String(index).padStart(2, "0")}`;
    const path = `/worker-${String(index).padStart(2, "0")}`;
    const { worker } = await seedWorker(db, tenant, entity, name);
    await page(path, workerBody(path, name, worker), {
      subject: { kind: "missionary", worker },
    });
    workerPaths.push(path);
  }

  const restrictPath = "/worker-to-restrict";
  const restricted = await seedWorker(db, tenant, entity, "Worker Restricted");

  const restrict = await page(
    restrictPath,
    workerBody(restrictPath, "Worker Restricted", restricted.worker),
    { subject: { kind: "missionary", worker: restricted.worker } },
  );

  return {
    user,
    site,
    host,
    tenant,
    releases: { home, about, linkOnly, restrict },
    restrictParty: restricted.party,
    restrictWorker: restricted.worker,
    restrictPath,
    workerPaths,
    assignment: ids.assignment,
  };
}

export async function liveHeads(db: pg.Client, tenant: string) {
  return firstRow(
    (
      await db.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM public.site_release_heads WHERE tenant_id = $1 AND status = 'live'",
        [tenant],
      )
    ).rows,
    "site_release_heads count",
  ).count;
}

export async function withdrawPath(
  db: pg.Client,
  world: ReleaseWorld,
  path: string,
) {
  await db.query(
    `UPDATE public.site_release_heads
        SET status = 'withdrawn', release_id = NULL, withdrawal_cause = 'manual',
            head_revision = head_revision + 1, updated_at = now()
      WHERE tenant_id = $1 AND site_id = $2 AND path = $3 AND status = 'live'`,
    [world.tenant, world.site, path],
  );
}

export async function restrictWorker(db: pg.Client, world: ReleaseWorld) {
  const started = performance.now();
  await db.query(
    "UPDATE public.parties SET security_level = 'restricted' WHERE tenant_id = $1 AND id = $2",
    [world.tenant, world.restrictParty],
  );

  return performance.now() - started;
}

export async function publicReadCounts<F extends string>(
  db: pg.Client,
  names: readonly [F, ...F[]],
): Promise<Record<F, number>> {
  const { rows } = await db.query<{ fn: F; calls: number }>(
    `SELECT fn, COALESCE(sum(s.calls), 0)::int AS calls
       FROM unnest($1::text[]) AS fn
       LEFT JOIN extensions.pg_stat_statements AS s
         ON s.query LIKE '%' || fn || '%'
        AND s.dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
        AND s.query NOT LIKE '%pg_stat_statements%'
      GROUP BY fn`,
    [names],
  );

  const byName = new Map(rows.map((row) => [row.fn, row.calls]));

  return z
    .record(z.enum(names), z.number())
    .parse(
      Object.fromEntries(names.map((name) => [name, byName.get(name) ?? 0])),
    );
}

export async function databaseReads(db: pg.Client) {
  return await publicReadCounts(db, [
    "admit_public_request",
    "read_public_release",
  ]);
}

export async function breakAdmission(db: pg.Client) {
  await db.query(
    "REVOKE EXECUTE ON FUNCTION public.admit_public_request_v2(text, text) FROM anon",
  );
}

export async function mendAdmission(db: pg.Client) {
  await db.query(
    "GRANT EXECUTE ON FUNCTION public.admit_public_request_v2(text, text) TO anon",
  );
}

const RELEASE_READ = "public.read_public_release(text, text, uuid)";

export async function withNoReleaseRow<T>(
  db: pg.Client,
  run: () => Promise<T>,
): Promise<T> {
  const original = firstRow(
    (
      await db.query<{ definition: string }>(
        `SELECT pg_get_functiondef('${RELEASE_READ}'::regprocedure) AS definition`,
      )
    ).rows,
    "read_public_release definition",
  ).definition;

  await db.query(
    `CREATE OR REPLACE FUNCTION public.read_public_release(p_host text, p_path text, p_release_id uuid)
     RETURNS TABLE (body jsonb)
     LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
       SELECT NULL::jsonb WHERE false;
     $$`,
  );

  try {
    return await run();
  } finally {
    await db.query(original);
  }
}

export async function withFailingReleaseRead<T>(
  db: pg.Client,
  run: () => Promise<T>,
): Promise<T> {
  await db.query(`REVOKE EXECUTE ON FUNCTION ${RELEASE_READ} FROM anon`);

  try {
    return await run();
  } finally {
    await db.query(`GRANT EXECUTE ON FUNCTION ${RELEASE_READ} TO anon`);
  }
}

export async function accountWayBackHost(db: pg.Client, giving: GivingWorld) {
  const user = randomUUID();
  const email = `way-back-${user.slice(0, 8)}@example.test`;
  await db.query("BEGIN");

  try {
    await db.query(
      "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
      [user, email],
    );
    await db.query(
      `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active)
       VALUES ($1, $2, 'donor', true)`,
      [user, giving.tenants.A],
    );
    await db.query(
      "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
    );
    await db.query("SET LOCAL ROLE service_role");

    const { rows } = await db.query<{ way_back_host: string | null }>(
      `SELECT public.signed_in_gift_for_fund($1::uuid, 'config', $2::jsonb) ->> 'way_back_host' AS way_back_host`,
      [
        giving.funds.A1,
        JSON.stringify({
          actor: { user_id: user, email, email_confirmed: true },
          targets: [{ fund_id: giving.funds.A1 }],
          source_site: giving.sites.siteA,
        }),
      ],
    );

    return rows[0]?.way_back_host ?? null;
  } finally {
    await db.query("ROLLBACK");
  }
}

export function onLocalServer(href: string) {
  const url = new URL(href);

  return `${releaseOrigin(url.hostname)}${url.pathname}${url.search}`;
}

export type RawAnswer = {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
};

export function rawGet(
  host: string,
  path: string,
  headers: Record<string, string> = {},
): Promise<RawAnswer> {
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: "127.0.0.1",
        port: PUBLIC_RELEASE_PORT,
        path,
        method: "GET",
        headers: { ...headers, host: `${host}:${PUBLIC_RELEASE_PORT}` },
      },
      (response) => {
        let body = "";
        response.setEncoding("utf-8");
        response.on("data", (chunk: string) => {
          body += chunk;
        });
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body,
          }),
        );
      },
    );

    request.on("error", reject);
    request.end();
  });
}

export const FRAME_WORDS = {
  alias: "Hill Country Team",
  legalName: "Frames Legal Person",
  workerTitle: "Our work in the hills",
  tagline: "Water for every village",
  story: "We dig wells with local teams.",
  updateTitle: "The well is finished",
  updateText: "Thank you for praying.",
  updateLink: "a link in an update",
  partnersUpdate: "An update partners alone may read",
  projectTitle: "The water project",
  projectFund: "Water fund of Frames Legal Person",
  projectNote: "Wells for three villages.",
  restrictedTitle: "Partners in the north",
  restrictedAlias: "North Field Partners",
  restrictedLegalName: "Restricted Legal Person",
  restrictedUpdate: "A restricted worker's update",
  restrictTitle: "The valley team",
  restrictAlias: "Valley Team",
  orgFund: "Mission Fund",
  orgNote: "Where help is needed most.",
  unboundFund: "Unbound Fund",
} as const;

export type FrameWorld = {
  user: UUID;
  tenant: string;
  site: string;
  host: string;
  worker: string;
  restrictedWorker: string;
  restrictWorkerId: string;
  restrictParty: string;
  funds: { project: string; org: string; unbound: string };
  futureHost: string;
  paths: {
    worker: string;
    project: string;
    organization: string;
    futureDomain: string;
    restricted: string;
    restrict: string;
  };
};

async function frameWorker(
  db: pg.Client,
  tenant: string,
  entity: string,
  person: {
    legalName: string;
    alias: string;
    level: "standard" | "restricted";
  },
) {
  const party = randomUUID();
  const worker = randomUUID();
  await db.query(
    `INSERT INTO public.parties (id, tenant_id, display_name, public_alias, security_level, security_level_source, do_not_publish)
     VALUES ($1, $2, $3, $4, $5, 'manual', false)`,
    [party, tenant, person.legalName, person.alias, person.level],
  );
  await db.query(
    `INSERT INTO public.missionaries (id, tenant_id, party_id, profile_id, legal_entity_id)
     VALUES ($1, $2, $3, null, $4)`,
    [worker, tenant, party, entity],
  );

  return { party, worker };
}

async function frameStories(
  db: pg.Client,
  input: {
    tenant: string;
    user: string;
    worker: string;
    restrictedWorker: string;
  },
) {
  const post = (
    worker: string,
    title: string,
    content: string,
    visibility: string,
    minutesAgo: number,
  ) =>
    db.query(
      `INSERT INTO public.posts
         (id, tenant_id, ministry_assignment_id, title, content, status, visibility,
          review_state, worker_withheld, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, 'published', $5, 'approved', false,
               now() - make_interval(mins => $6), now() - make_interval(mins => $6))`,
      [input.tenant, worker, title, content, visibility, minutesAgo],
    );

  await db.query("BEGIN");

  try {
    await db.query("SET LOCAL session_replication_role = replica");
    await db.query(
      `INSERT INTO public.ministry_profile_revisions
         (tenant_id, ministry_assignment_id, author_user_id, story, tagline, display_name, review_state)
       VALUES ($1, $2, $3, $4, $5, null, 'approved')`,
      [
        input.tenant,
        input.worker,
        input.user,
        FRAME_WORDS.story,
        FRAME_WORDS.tagline,
      ],
    );
    await post(
      input.worker,
      FRAME_WORDS.updateTitle,
      `<p>${FRAME_WORDS.updateText}</p><img src="x" onerror="window.__frameMarkup = 1"><a href="https://example.org">${FRAME_WORDS.updateLink}</a>`,
      "public",
      2,
    );
    await post(
      input.worker,
      FRAME_WORDS.partnersUpdate,
      "For partners.",
      "partners_only",
      1,
    );
    await post(
      input.restrictedWorker,
      FRAME_WORDS.restrictedUpdate,
      "Not for the public.",
      "public",
      1,
    );
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

export async function seedFrameWorld(
  db: pg.Client,
  giving: GivingWorld,
): Promise<FrameWorld> {
  const tenant = giving.tenants.A;
  const site = giving.sites.siteA;
  const host = giving.hosts.siteA;
  const user = randomUUID();
  const ids = { user, assignment: randomUUID() };

  const entity = firstRow(
    (
      await db.query<{ legal_entity_id: string }>(
        "SELECT legal_entity_id FROM public.funds WHERE id = $1",
        [giving.funds.A1],
      )
    ).rows,
    "funds legal_entity_id",
  ).legal_entity_id;

  await db.query("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [
    user,
    `public-frames-${user.slice(0, 8)}@example.test`,
  ]);

  const shown = await frameWorker(db, tenant, entity, {
    legalName: FRAME_WORDS.legalName,
    alias: FRAME_WORDS.alias,
    level: "standard",
  });

  const restricted = await frameWorker(db, tenant, entity, {
    legalName: FRAME_WORDS.restrictedLegalName,
    alias: FRAME_WORDS.restrictedAlias,
    level: "restricted",
  });

  const restrict = await frameWorker(db, tenant, entity, {
    legalName: "Valley Legal Person",
    alias: FRAME_WORDS.restrictAlias,
    level: "standard",
  });

  await frameStories(db, {
    tenant,
    user,
    worker: shown.worker,
    restrictedWorker: restricted.worker,
  });

  const funds = {
    project: randomUUID(),
    org: randomUUID(),
    unbound: randomUUID(),
  };

  const unboundEntity = randomUUID();
  await db.query(
    `INSERT INTO public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
     VALUES ($1, $2, 'Entity with no account', 'US', 'usd', 'Entity with no account Inc.')`,
    [unboundEntity, tenant],
  );
  await db.query(
    `INSERT INTO public.funds (id, tenant_id, legal_entity_id, name, missionary_id, fund_kind, public_visibility, public_note)
     VALUES ($1, $2, $3, $4, $5, 'missionary', 'direct_link_only', $6)`,
    [
      funds.project,
      tenant,
      entity,
      FRAME_WORDS.projectFund,
      shown.worker,
      FRAME_WORDS.projectNote,
    ],
  );
  await db.query(
    `INSERT INTO public.funds (id, tenant_id, legal_entity_id, name, fund_kind, public_visibility, public_note)
     VALUES ($1, $2, $3, $4, 'organization', 'listed', $5),
            ($6, $2, $7, $8, 'organization', 'listed', null)`,
    [
      funds.org,
      tenant,
      entity,
      FRAME_WORDS.orgFund,
      FRAME_WORDS.orgNote,
      funds.unbound,
      unboundEntity,
      FRAME_WORDS.unboundFund,
    ],
  );

  const paths = {
    worker: "/frames-worker",
    project: "/frames-project",
    organization: "/frames-ministry",
    futureDomain: "/frames-domain",
    restricted: "/frames-restricted-link",
    restrict: "/frames-to-restrict",
  };

  const page = (path: string, body: unknown, extra: ReleaseExtra = {}) =>
    insertRelease(db, ids, {
      tenant,
      site,
      path,
      kind: "page",
      body,
      ...extra,
    });

  await page("/", HOME_BODY);
  await page(
    paths.worker,
    pageBody({
      title: FRAME_WORDS.workerTitle,
      path: paths.worker,
      family: "missionary",
      missionaryId: shown.worker,
      blocks: [],
    }),
    { subject: { kind: "missionary", worker: shown.worker } },
  );
  await page(
    paths.project,
    pageBody({
      title: FRAME_WORDS.projectTitle,
      path: paths.project,
      family: "project",
      fundId: funds.project,
      blocks: [],
    }),
    { subject: { kind: "project", fund: funds.project } },
  );
  const starter = findPageStarter("project");

  if (!starter) {
    throw new Error("Missing project starter");
  }

  const options = {
    ownHosts: new Set([host]),
    sitePagePaths: new Map<string, string>(),
    mediaAltById: new Map<string, string>(),
  };

  const school = serializePageForPublish(
    {
      title: "Building a school",
      slug: paths.organization.slice(1),
      family: starter.family,
      fundId: funds.org,
      layout: starter.layout(),
    },
    options,
  );

  await page(paths.organization, school.body, {
    subject: { kind: "project", fund: funds.org },
    funds: school.referencedFundIds,
  });

  const futureHost = `future-${user.slice(0, 8)}.localhost`;
  const href = `https://${futureHost}/checkout?fund_id=${funds.org}`;
  const partner = `https://partner.example.org/checkout?fund_id=${funds.org}`;

  const campaign = serializePageForPublish(
    {
      title: "School campaign",
      slug: paths.futureDomain.slice(1),
      family: "standard",
      layout: [
        {
          blockType: "call-to-action",
          headline: "Join us",
          buttonLabel: "School gifts",
          buttonHref: href,
        },
        {
          blockType: "call-to-action",
          headline: "Partner",
          buttonLabel: "Partner gifts",
          buttonHref: partner,
        },
      ],
    },
    options,
  );

  await page(paths.futureDomain, campaign.body, {
    funds: campaign.referencedFundIds,
  });

  const menu = serializeNavigationForPublish(
    {
      label: "Main",
      items: [
        { label: "School menu", href },
        { label: "Partner menu", href: partner },
      ],
    },
    options.sitePagePaths,
    undefined,
    options.ownHosts,
  );

  await insertRelease(db, ids, {
    tenant,
    site,
    path: null,
    kind: "navigation",
    body: menu.body,
    funds: menu.referencedFundIds,
  });

  await page(
    paths.restricted,
    pageBody({
      title: FRAME_WORDS.restrictedTitle,
      path: paths.restricted,
      family: "missionary",
      missionaryId: restricted.worker,
      blocks: [],
    }),
    {
      reach: "link_only",
      subject: { kind: "missionary", worker: restricted.worker },
    },
  );
  await page(
    paths.restrict,
    pageBody({
      title: FRAME_WORDS.restrictTitle,
      path: paths.restrict,
      family: "missionary",
      missionaryId: restrict.worker,
      blocks: [],
    }),
    { subject: { kind: "missionary", worker: restrict.worker } },
  );

  return {
    user,
    tenant,
    site,
    host,
    worker: shown.worker,
    restrictedWorker: restricted.worker,
    restrictWorkerId: restrict.worker,
    restrictParty: restrict.party,
    funds,
    futureHost,
    paths,
  };
}

export async function checkoutTakes(
  db: pg.Client,
  host: string,
  targets: ({ fund_id: string } | { missionary_id: string })[],
) {
  await db.query("BEGIN");

  try {
    await db.query("SET LOCAL ROLE anon");

    const { rows } = await db.query(
      "SELECT 1 FROM public.checkout_giving_config($1, $2::jsonb, 'website', NULL)",
      [host, JSON.stringify(targets)],
    );

    return rows.length === 1;
  } finally {
    await db.query("ROLLBACK");
  }
}

export async function closeFund(
  db: pg.Client,
  world: FrameWorld,
  fund: string,
) {
  await db.query(
    "UPDATE public.funds SET is_active = false WHERE tenant_id = $1 AND id = $2",
    [world.tenant, fund],
  );
}

export async function restrictFrameWorker(db: pg.Client, world: FrameWorld) {
  await db.query(
    "UPDATE public.parties SET security_level = 'restricted' WHERE tenant_id = $1 AND id = $2",
    [world.tenant, world.restrictParty],
  );
}
