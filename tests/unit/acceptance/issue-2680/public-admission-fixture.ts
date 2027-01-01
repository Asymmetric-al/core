import { readColumn, readText } from "../../../fixtures/pg-results";
import { createHash, randomUUID } from "node:crypto";

import { claimSql, HOME_SURFACES } from "../issue-2676/site-fixture";
import { createProviderSession } from "../shared/provider-session";

import type pg from "pg";

type Subject =
  | { kind: "standard" }
  | { kind: "missionary"; worker: string }
  | { kind: "project"; fund: string };

type Page = {
  site: string;
  tenant: string;
  path: string;
  subject?: Subject;
  reach?: "listed" | "link_only";
  workers?: string[];
  funds?: string[];
  status?: "live" | "withdrawn";
  body?: unknown;
};

const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");

const WORKER_STATES = {
  ok: { level: "standard", source: "manual", dnp: false },
  restricted: { level: "restricted", source: "manual", dnp: false },
  highRisk: { level: "high_risk", source: "manual", dnp: false },
  dnp: { level: "standard", source: "manual", dnp: true },
  unreviewed: { level: "standard", source: "unreviewed_default", dnp: false },
} as const;

const OWN_FUND_WORKERS = [
  "restricted",
  "highRisk",
  "dnp",
  "unreviewed",
] as const;

export type AdmissionIds = ReturnType<typeof admissionIds>;

export function admissionIds() {
  const TA = randomUUID();
  const TS = randomUUID();
  const TB = randomUUID();

  return {
    TA,
    TS,
    TB,
    sites: {
      a: randomUUID(),
      a3: randomUUID(),
      inactive: randomUUID(),
      suspended: randomUUID(),
      b: randomUUID(),
    },
    hosts: {
      a: `a.${TA}.example.org`,
      a3: `a3.${TA}.example.org`,
      inactive: `a2.${TA}.example.org`,
      ready: `ready.${TA}.example.org`,
      account: `account.${TA}.example.org`,
      suspended: `s.${TS}.example.org`,
      b: `b.${TB}.example.org`,
      unknown: `unknown.${TA}.example.org`,
    },
    user: randomUUID(),
    assignment: randomUUID(),
    workers: {
      ok: randomUUID(),
      restricted: randomUUID(),
      highRisk: randomUUID(),
      dnp: randomUUID(),
      unreviewed: randomUUID(),
      foreign: randomUUID(),
    },
    parties: {
      ok: randomUUID(),
      restricted: randomUUID(),
      highRisk: randomUUID(),
      dnp: randomUUID(),
      unreviewed: randomUUID(),
      foreign: randomUUID(),
    },
    funds: {
      open: randomUUID(),
      closed: randomUUID(),
      hidden: randomUUID(),
      worker: randomUUID(),
      projectClosed: randomUUID(),
      foreign: randomUUID(),
      restrictedWorker: randomUUID(),
      highRiskWorker: randomUUID(),
      dnpWorker: randomUUID(),
      unreviewedWorker: randomUUID(),
    },
  };
}

export const ADMITTED_PATHS = [
  "/",
  "/about-us",
  "/a-only",
  "/w-ok",
  "/w-restricted-link",
  "/f-open",
  "/p-closed",
  "/f-hidden",
  "/f-worker",
] as const;

export const REFUSED_PATHS = [
  "/withdrawn",
  "/w-restricted-listed",
  "/w-dnp",
  "/w-unreviewed",
  "/w-missing",
  "/f-foreign",
  "/f-missing",
  "/f-fee",
] as const;

export type Seeded = {
  releases: Record<string, string>;
  navigationRelease: string;
  feeFund: string;
};

export function releaseFor(releases: Seeded["releases"], path: string) {
  const release = releases[path];

  if (release === undefined) {
    throw new Error(`No seeded release for ${path}`);
  }

  return release;
}

export async function insertRelease(
  db: pg.Client,
  id: Record<"user" | "assignment", string>,
  page: Omit<Page, "path"> & {
    path: string | null;
    kind: "page" | "navigation";
    locale?: string;
    pageId?: string;
    menuPurpose?: "primary" | "footer";
  },
) {
  const intent = randomUUID();
  const release = randomUUID();
  const doc = page.pageId ?? randomUUID();
  const isPage = page.kind === "page";
  const subject = page.subject ?? { kind: "standard" as const };
  const ministry = subject.kind === "missionary" ? subject.worker : null;
  const fund = subject.kind === "project" ? subject.fund : null;
  const workers = [...(page.workers ?? []), ...(ministry ? [ministry] : [])];
  const funds = [...(page.funds ?? []), ...(fund ? [fund] : [])];
  const reach = page.reach ?? "listed";
  const locale = page.locale ?? "en";
  await db.query(
    `insert into public.publish_intents
       (id, tenant_id, site_id, requested_by, assignment_id, resolved_reach, locale,
        page_doc_id, page_version_id, page_path, expected_page_head_revision,
        subject_kind, ministry_assignment_id, fund_id,
        navigation_doc_id, navigation_updated_at, expected_nav_head_revision,
        status, expires_at, fulfilled_at, fulfil_digest)
     values ($1, $2, $3, $4, $5, $6, $18,
             $7, $8, $9, $10, $11, $12, $13,
             $14, $15, $16,
             'fulfilled', now() + interval '5 minutes', now(), $17)`,
    [
      intent,
      page.tenant,
      page.site,
      id.user,
      id.assignment,
      reach,
      isPage ? doc : null,
      isPage ? randomUUID() : null,
      isPage ? page.path : null,
      isPage ? 0 : null,
      isPage ? subject.kind : null,
      isPage ? ministry : null,
      isPage ? fund : null,
      isPage ? null : doc,
      isPage ? null : new Date().toISOString(),
      isPage ? null : 0,
      digest(intent),
      locale,
    ],
  );
  await db.query(
    `insert into public.site_releases
       (id, tenant_id, site_id, intent_id, doc_kind, doc_id, doc_version_id, doc_updated_at,
        locale, path, subject_kind, ministry_assignment_id, fund_id,
        referenced_worker_ids, referenced_fund_ids, reach, content_digest, body,
        published_by, published_by_assignment_id)
     select $1, i.tenant_id, i.site_id, i.id, $2, $3, i.page_version_id, i.navigation_updated_at,
            i.locale, i.page_path, i.subject_kind, i.ministry_assignment_id, i.fund_id,
            $4::uuid[], $5::uuid[], i.resolved_reach, $6, $8::jsonb,
            i.requested_by, i.assignment_id
       from public.publish_intents as i
      where i.id = $7`,
    [
      release,
      page.kind,
      doc,
      workers,
      funds,
      digest(release),
      intent,
      JSON.stringify(page.body ?? {}),
    ],
  );

  if (page.pageId) {
    const moved = await db.query(
      `update public.site_release_heads
          set release_id = $1, path = $2, status = 'live', withdrawal_cause = null, head_revision = head_revision + 1
        where tenant_id = $3 and site_id = $4 and locale = $5 and doc_kind = 'page' and doc_id = $6`,
      [release, page.path, page.tenant, page.site, locale, page.pageId],
    );

    if (moved.rowCount !== 1) {
      throw new Error("Expected an existing page to move");
    }

    return release;
  }

  const footer = page.menuPurpose === "footer";
  await db.query(
    `insert into public.site_release_heads
       (tenant_id, site_id, doc_kind, doc_id, locale, path, release_id, status, withdrawal_cause${footer ? ", menu_purpose" : ""})
     values ($1, $2, $3, $4, $9, $5, $6, $7, $8${footer ? ", 'footer'" : ""})`,
    [
      page.tenant,
      page.site,
      page.kind,
      doc,
      page.path,
      page.status === "withdrawn" ? null : release,
      page.status ?? "live",
      page.status === "withdrawn" ? "manual" : null,
      locale,
    ],
  );

  return release;
}

export async function seedAdmission(
  db: pg.Client,
  id: AdmissionIds,
): Promise<Seeded> {
  await db.query(
    `insert into public.tenants (id, name, slug, status) values
       ($1::uuid, 'Admission A', 'admission-a-' || $1::uuid::text, 'active'),
       ($2::uuid, 'Admission S', 'admission-s-' || $2::uuid::text, 'suspended'),
       ($3::uuid, 'Admission B', 'admission-b-' || $3::uuid::text, 'active')`,
    [id.TA, id.TS, id.TB],
  );
  await db.query(
    `insert into public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
     select t, t, 'Entity', 'US', 'usd', 'Entity' from unnest($1::uuid[]) as t`,
    [[id.TA, id.TS, id.TB]],
  );
  await db.query(
    `insert into public.sites (id, tenant_id, name, is_default, status) values
       ($1, $6, 'A', true, 'active'),
       ($2, $6, 'A3', false, 'active'),
       ($3, $6, 'A2', false, 'inactive'),
       ($4, $7, 'S', true, 'active'),
       ($5, $8, 'B', true, 'active')`,
    [
      id.sites.a,
      id.sites.a3,
      id.sites.inactive,
      id.sites.suspended,
      id.sites.b,
      id.TA,
      id.TS,
      id.TB,
    ],
  );

  for (const claim of [
    { host: id.hosts.a, tenant: id.TA, site: id.sites.a },
    { host: id.hosts.a3, tenant: id.TA, site: id.sites.a3 },
    { host: id.hosts.inactive, tenant: id.TA, site: id.sites.inactive },
    { host: id.hosts.ready, tenant: id.TA, site: id.sites.a, proofs: 5 },
    { host: id.hosts.account, tenant: id.TA, surfaces: HOME_SURFACES },
    { host: id.hosts.suspended, tenant: id.TS, site: id.sites.suspended },
    { host: id.hosts.b, tenant: id.TB, site: id.sites.b },
  ]) {
    await db.query(claimSql(claim));
  }

  await db.query("insert into auth.users (id, email) values ($1, $2)", [
    id.user,
    `admission-${id.user.slice(0, 8)}@example.test`,
  ]);

  for (const [key, state] of Object.entries(WORKER_STATES)) {
    await db.query(
      `insert into public.parties (id, tenant_id, display_name, public_alias, security_level, security_level_source, do_not_publish)
       values ($1, $2, $3, $3, $4, $5, $6)`,
      [
        readText(readColumn(id.parties, key)),
        id.TA,
        `Worker ${key}`,
        state.level,
        state.source,
        state.dnp,
      ],
    );
    await db.query(
      `insert into public.missionaries (id, tenant_id, party_id, profile_id, legal_entity_id)
       values ($1, $2, $3, null, $2)`,
      [
        readText(readColumn(id.workers, key)),
        id.TA,
        readText(readColumn(id.parties, key)),
      ],
    );
  }

  await db.query(
    `insert into public.parties (id, tenant_id, display_name, public_alias, security_level, security_level_source, do_not_publish)
     values ($1, $2, 'Worker B', 'Worker B', 'standard', 'manual', false)`,
    [id.parties.foreign, id.TB],
  );
  await db.query(
    `insert into public.missionaries (id, tenant_id, party_id, profile_id, legal_entity_id)
     values ($1, $2, $3, null, $2)`,
    [id.workers.foreign, id.TB, id.parties.foreign],
  );
  await db.query(
    `insert into public.funds (id, tenant_id, legal_entity_id, name, is_active, fund_kind, public_visibility, missionary_id) values
       ($1, $5, $5, 'Open', true, 'organization', 'listed', null),
       ($2, $5, $5, 'Closed', false, 'organization', 'listed', null),
       ($3, $5, $5, 'Hidden', true, 'organization', 'hidden', null),
       ($4, $5, $5, 'Worker fund', true, 'missionary', 'direct_link_only', $6),
       ($7, $5, $5, 'Closed project', false, 'project', 'listed', null),
       ($8, $9, $9, 'Open B', true, 'organization', 'listed', null)`,
    [
      id.funds.open,
      id.funds.closed,
      id.funds.hidden,
      id.funds.worker,
      id.TA,
      id.workers.ok,
      id.funds.projectClosed,
      id.funds.foreign,
      id.TB,
    ],
  );

  for (const state of OWN_FUND_WORKERS) {
    await db.query(
      `insert into public.funds (id, tenant_id, legal_entity_id, name, is_active, fund_kind, public_visibility, missionary_id)
       values ($1, $2, $2, $3, true, 'missionary', 'direct_link_only', $4)`,
      [
        id.funds[`${state}Worker`],
        id.TA,
        `Fund of ${state}`,
        id.workers[state],
      ],
    );
  }

  let feeFund = (
    await db.query<{ id: string }>(
      "select id from public.funds where tenant_id = $1 and system_purpose is not null limit 1",
      [id.TA],
    )
  ).rows[0]?.id;

  if (!feeFund) {
    feeFund = randomUUID();
    await db.query(
      `insert into public.funds (id, tenant_id, legal_entity_id, name, is_active, system_purpose, public_visibility)
       values ($1, $2, $2, 'Fee cover', true, 'fee_cover', 'hidden')`,
      [feeFund, id.TA],
    );
  }

  const A = { tenant: id.TA, site: id.sites.a };

  const pages = {
    "/": A,
    "/about-us": A,
    "/a-only": A,
    "/withdrawn": { ...A, status: "withdrawn" },
    "/w-ok": { ...A, subject: { kind: "missionary", worker: id.workers.ok } },
    "/w-restricted-listed": {
      ...A,
      subject: { kind: "missionary", worker: id.workers.restricted },
    },
    "/w-restricted-link": {
      ...A,
      reach: "link_only",
      subject: { kind: "missionary", worker: id.workers.restricted },
    },
    "/w-dnp": { ...A, subject: { kind: "missionary", worker: id.workers.dnp } },
    "/w-unreviewed": {
      ...A,
      subject: { kind: "missionary", worker: id.workers.unreviewed },
    },
    "/w-missing": { ...A, workers: [randomUUID()] },
    "/p-closed": { ...A, subject: { kind: "project", fund: id.funds.closed } },
    "/f-open": { ...A, funds: [id.funds.open] },
    "/f-worker": { ...A, funds: [id.funds.worker], workers: [id.workers.ok] },
    "/f-hidden": { ...A, funds: [id.funds.hidden] },
    "/f-foreign": { ...A, funds: [id.funds.foreign] },
    "/f-missing": { ...A, funds: [randomUUID()] },
    "/f-fee": { ...A, funds: [feeFund] },
  } satisfies Record<string, Omit<Page, "path">>;

  const releases: Record<string, string> = {};

  for (const [path, page] of Object.entries(pages)) {
    releases[path] = await insertRelease(db, id, {
      ...page,
      path,
      kind: "page",
    });
  }

  releases["inactive /"] = await insertRelease(db, id, {
    tenant: id.TA,
    site: id.sites.inactive,
    path: "/",
    kind: "page",
  });
  releases["suspended /"] = await insertRelease(db, id, {
    tenant: id.TS,
    site: id.sites.suspended,
    path: "/",
    kind: "page",
  });
  releases["b /b-only"] = await insertRelease(db, id, {
    tenant: id.TB,
    site: id.sites.b,
    path: "/b-only",
    kind: "page",
  });

  const navigationRelease = await insertRelease(db, id, {
    ...A,
    path: null,
    kind: "navigation",
  });

  return { releases, navigationRelease, feeFund };
}

export async function platformOperator(db: pg.Client) {
  const operator = randomUUID();
  await db.query("insert into auth.users (id) values ($1)", [operator]);
  await db.query("delete from authz.memberships where user_id = $1", [
    operator,
  ]);
  await db.query(
    "insert into authz.platform_operators (user_id, added_by, reason) values ($1, 'admission', 'Public admission status test')",
    [operator],
  );
  const session = await createProviderSession(db, operator);

  return async (tenant: string, status: "active" | "suspended" | "closed") => {
    await db.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({
        sub: operator,
        role: "authenticated",
        aal: "aal2",
        session_id: session,
      }),
    ]);
    await db.query("set local role authenticated");
    await db.query(
      "select public.set_tenant_status($1::uuid, $2, 'Public admission status test')",
      [tenant, status],
    );
    await db.query("reset role");
    await db.query("select set_config('request.jwt.claims', '', true)");
  };
}

export async function releaseState(db: pg.Client, tenant: string) {
  const { rows } = await db.query(
    `select (select coalesce(jsonb_agg(to_jsonb(r) order by r.id), '[]') from public.site_releases as r where r.tenant_id = $1) as releases,
            (select coalesce(jsonb_agg(to_jsonb(h) order by h.id), '[]') from public.site_release_heads as h where h.tenant_id = $1) as heads,
            (select count(*)::int from public.publish_intents as i where i.tenant_id = $1) as intents`,
    [tenant],
  );

  return rows[0] as unknown;
}

export const ADMISSION_TABLES = [
  "site_release_heads",
  "site_releases",
  "publish_intents",
  "funds",
  "missionaries",
  "parties",
  "site_domains",
  "sites",
  "legal_entities",
] as const;
