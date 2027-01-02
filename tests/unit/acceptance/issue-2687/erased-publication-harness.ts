import { createHash, randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";

import type pg from "pg";

import { readColumn, readText } from "../../../fixtures/pg-results";
import { migrationBody } from "../issue-2674/harness";
import {
  answered,
  erase,
  setting,
  value,
} from "../issue-2683/identity-harness";
import type { Admin } from "../issue-2683/identity-harness";
import { asCaller, attempt, role } from "../issue-2681/wp8a-rest1-harness";

const DIRECTORY = "supabase/migrations";

const SUFFIX = "_al2687_erased_publication.sql";

export const sqlOf = (rollback: boolean) => {
  const [name, ...others] = readdirSync(DIRECTORY).filter(
    (file) =>
      file.endsWith(SUFFIX) && file.startsWith("rollback_") === rollback,
  );

  if (!name || others.length > 0) {
    throw new Error(`Expected one file ending in ${SUFFIX}`);
  }

  return migrationBody(`${DIRECTORY}/${name}`);
};

type Known = {
  display?: string;
  legal?: string;
  alias?: string;
  level?: "standard" | "restricted" | "high_risk";
  revision?: string;
  ownFund?: string;
};

type PageText = {
  title?: string;
  text?: string;
  slug?: string;
  menu?: string;
  branchDigest?: string;
};

type Draft = { page: string; menu: string };

export const draft = (): Draft => ({ page: randomUUID(), menu: randomUUID() });

const MENU_SAVED_AT = "2026-12-01T09:00:00.456Z";

const named = (args: Record<string, readonly [string, unknown]>) => ({
  list: Object.entries(args)
    .map(([name, [type]], index) => `p_${name} => $${index + 1}::${type}`)
    .join(", "),
  values: Object.values(args).map(([, given]) => given),
});

export async function publicationWorld(db: pg.Client) {
  const world = await setting(db);
  await role(db, null);
  await db.query(
    "GRANT EXECUTE ON FUNCTION public.erase_person(uuid,uuid,uuid,text), tenant_guard.erase_person(uuid,uuid,uuid,text) TO authenticated",
  );
  const siteA = randomUUID();
  const siteB = randomUUID();
  await db.query(
    `INSERT INTO public.sites (id, tenant_id, name, is_default, status)
     VALUES ($1, $2, 'First site', false, 'active'), ($3, $4, 'Second site', false, 'active')`,
    [siteA, world.A.tenant, siteB, world.B.tenant],
  );

  return { ...world, siteA, siteB };
}

export async function addWorker(
  db: pg.Client,
  side: { tenant: string; entity: string },
  known: Known,
) {
  await role(db, null);
  const party = randomUUID();
  const worker = randomUUID();
  const tag = party.slice(0, 8);
  await db.query(
    `INSERT INTO public.parties
       (id, tenant_id, display_name, public_alias, security_level, security_level_source)
     VALUES ($1, $2, $3, $4, $5, 'manual')`,
    [
      party,
      side.tenant,
      known.display ?? `Label ${tag}`,
      known.alias ?? `North ${tag}`,
      known.level ?? "restricted",
    ],
  );
  await db.query(
    "INSERT INTO public.missionaries (id, tenant_id, legal_entity_id, party_id) VALUES ($1, $2, $3, $4)",
    [worker, side.tenant, side.entity, party],
  );

  if (known.legal !== undefined) {
    await db.query(
      "INSERT INTO private.party_restricted (party_id, tenant_id, legal_name) VALUES ($1, $2, $3)",
      [party, side.tenant, known.legal],
    );
  }

  if (known.revision !== undefined) {
    await db.query(
      `INSERT INTO public.ministry_profile_revisions
         (tenant_id, ministry_assignment_id, author_user_id, story, display_name, review_state)
       SELECT $1, $2, m.user_id, 'A story', $3, 'approved'
         FROM authz.memberships AS m WHERE m.tenant_id = $1 ORDER BY m.id LIMIT 1`,
      [side.tenant, worker, known.revision],
    );
  }

  if (known.ownFund !== undefined) {
    await db.query(
      `INSERT INTO public.funds (tenant_id, legal_entity_id, name, currency, missionary_id)
       VALUES ($1, $2, $3, 'usd', $4)`,
      [side.tenant, side.entity, known.ownFund, worker],
    );
  }

  return { party, worker };
}

export const eraseWorker = async (db: pg.Client, admin: Admin, party: string) =>
  answered(await erase(db, admin, party));

const bodies = (text: PageText) => ({
  page: {
    title: text.title ?? "Team update",
    blocks:
      text.text === undefined
        ? []
        : [{ blockType: "hero", heading: "News", subheading: text.text }],
  },
  menu: { label: text.menu ?? "Main menu", items: [] },
});

export async function requestPublish(
  db: pg.Client,
  who: Admin,
  site: string,
  doc: Draft,
  text: PageText = {},
) {
  const version = randomUUID();

  const { list, values } = named({
    tenant_id: ["uuid", who.tenant],
    site_id: ["uuid", site],
    page_doc_id: ["uuid", doc.page],
    page_version_id: ["uuid", version],
    page_slug: ["text", text.slug ?? `page-${doc.page.slice(0, 8)}`],
    subject_kind: ["text", "standard"],
    ministry_assignment_id: ["uuid", null],
    fund_id: ["uuid", null],
    referenced_worker_ids: ["uuid[]", []],
    referenced_fund_ids: ["uuid[]", []],
    navigation_doc_id: ["uuid", doc.menu],
    navigation_updated_at: ["timestamptz", MENU_SAVED_AT],
    reach: ["text", "listed"],
    locale: ["text", "en"],
    page_body: [
      "jsonb",
      text.branchDigest === undefined
        ? null
        : JSON.stringify({ branchDigest: text.branchDigest }),
    ],
  });

  const result = await asCaller(
    db,
    who,
    `SELECT public.request_site_publish(${list}) AS r`,
    values,
  );

  return { result, version };
}

export async function fulfilPublish(
  db: pg.Client,
  who: Admin,
  doc: Draft,
  request: { intent: string; version: string },
  text: PageText,
) {
  const body = bodies(text);

  const { list, values } = named({
    tenant_id: ["uuid", who.tenant],
    intent_id: ["uuid", request.intent],
    page_doc_id: ["uuid", doc.page],
    page_version_id: ["uuid", request.version],
    page_slug: ["text", text.slug ?? `page-${doc.page.slice(0, 8)}`],
    page_body: ["jsonb", JSON.stringify(body.page)],
    page_media_asset_ids: ["uuid[]", []],
    page_referenced_worker_ids: ["uuid[]", []],
    page_referenced_fund_ids: ["uuid[]", []],
    navigation_doc_id: ["uuid", doc.menu],
    navigation_updated_at: ["timestamptz", MENU_SAVED_AT],
    navigation_body: ["jsonb", JSON.stringify(body.menu)],
    content_digest: [
      "text",
      createHash("sha256").update(JSON.stringify(body)).digest("hex"),
    ],
  });

  await db.query("SELECT set_config('app.current_tenant_id', '', true)");
  await role(db, "service_role");

  const result = await attempt(
    db,
    `SELECT tenant_guard.fulfil_site_publish(${list}) AS r`,
    values,
  );

  await role(db, null);

  return result;
}

export async function publish(
  db: pg.Client,
  who: Admin,
  site: string,
  doc: Draft,
  text: PageText,
) {
  const { result, version } = await requestPublish(db, who, site, doc, text);

  if (!result.ok) {
    return result;
  }

  const intent = readText(readColumn(result.rows[0], "r", "intent_id"));

  return await fulfilPublish(db, who, doc, { intent, version }, text);
}

export const headOf = async (db: pg.Client, doc: Draft) =>
  await value(
    db,
    "jsonb_build_object('status', h.status, 'release', h.release_id) FROM public.site_release_heads AS h WHERE h.doc_id = $1",
    [doc.page],
  );

export const releaseOf = async (db: pg.Client, doc: Draft) =>
  readText(
    await value(
      db,
      "h.release_id::text FROM public.site_release_heads AS h WHERE h.doc_id = $1",
      [doc.page],
    ),
  );

export async function reviewMove(
  db: pg.Client,
  who: Admin,
  site: string,
  doc: Draft,
  path: string,
) {
  const branch = answered(
    await asCaller(
      db,
      who,
      "SELECT public.review_site_page_branch($1, $2, $3, $4) AS r",
      [who.tenant, site, doc.page, path],
    ),
  );

  await role(db, null);

  return branch;
}

export async function screened(db: pg.Client, tenant: string, text: string) {
  return await value(
    db,
    "private.screen_publish_withheld_names($1, NULL, jsonb_build_object('title', $2::text), NULL)",
    [tenant, text],
  );
}
