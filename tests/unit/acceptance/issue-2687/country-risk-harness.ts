import { randomUUID } from "node:crypto";

import type pg from "pg";

import { clearanceCalls, clearanceIds, seedClearance, text } from "./harness";
import type { ClearanceIds } from "./harness";
import { readRow, readRows } from "../../../fixtures/pg-results";

export const COUNTRY_RISK_SUFFIX = "_al2687_country_risk.sql";
export const COUNTRY_RISK_LOWERING_SUFFIX = "_al2687_country_risk_lowering.sql";

export const SEED_VERSION = "fixture-2027";

type Change = { country_code: string; level: string | null };

export function countryRiskIds() {
  return {
    ...clearanceIds(),
    release: randomUUID(),
    revision: randomUUID(),
    site: randomUUID(),
  };
}

export type CountryRiskIds = ReturnType<typeof countryRiskIds>;

export async function seedCountryRisk(db: pg.Client, id: CountryRiskIds) {
  await seedClearance(db, id);
  await db.query(
    "update public.parties set public_alias = 'Juniper' where id = $1",
    [id.pMA],
  );
  await db.query(
    `insert into public.ministry_profile_revisions (id, tenant_id, ministry_assignment_id, author_user_id, story, display_name, review_state)
     values ($1, $2, $3, $4, 'A story', 'Missionary A', 'approved')`,
    [id.revision, id.TA, id.mA, id.UM],
  );
  await db.query(
    "insert into public.sites (id, tenant_id, name) values ($1, $2, 'Field site')",
    [id.site, id.TA],
  );
  await db.query("set local session_replication_role = replica");
  await db.query(
    `insert into public.site_releases (id, tenant_id, site_id, intent_id, doc_kind, doc_id, doc_version_id, subject_kind, ministry_assignment_id, path, referenced_worker_ids, reach, content_digest, body, published_by, published_by_assignment_id)
     values ($1, $2, $3, gen_random_uuid(), 'page', $1, $1, 'missionary', $4, '/field', array[$4]::uuid[], 'listed', repeat('a', 64), '{}', $5, $6)`,
    [id.release, id.TA, id.site, id.mA, id.US, id.mS],
  );
  await db.query(
    `insert into public.site_release_heads (tenant_id, site_id, doc_kind, doc_id, path, release_id, status)
     values ($1, $2, 'page', $3, '/field', $3, 'live')`,
    [id.TA, id.site, id.release],
  );
  await db.query("set local session_replication_role = origin");
}

export async function seedDefaults(
  db: pg.Client,
  rows: Record<string, string>,
  version = SEED_VERSION,
) {
  await db.query(
    `insert into private.platform_country_risk_seed (seed_version, country_code, default_security_level, source_ref, effective_at)
     select $1, e.key, e.value, 'Fixture list', now() from jsonb_each_text($2::jsonb) e`,
    [version, JSON.stringify(rows)],
  );
}

export function countryRiskCalls(db: pg.Client, id: ClearanceIds) {
  const calls = clearanceCalls(db, id);

  return {
    ...calls,
    keepAs: calls.keep,
    setPolicy: (
      changes: Change[],
      expected = 0,
      request = randomUUID(),
      reason = "Yearly review",
    ) =>
      `set_country_risk(${text(JSON.stringify(changes))}::jsonb, 'Our own list', ${expected}, '${request}', ${text(reason)})`,
    adopt: (expected = 0, version = SEED_VERSION, request = randomUUID()) =>
      `adopt_country_risk_seed('${version}', ${expected}, '${request}', 'Board decision')`,
    setCountry: (party: string, country: string) =>
      `set_worker_country('${party}', '${country}', 'Moved there')`,
    lower: (
      party: string,
      from: string,
      to: string,
      options: {
        publish?: boolean;
        consentedOn?: string | null;
        evidence?: string | null;
      } = {},
    ) => {
      const { publish = false, consentedOn = "2026-12-30" } = options;

      const evidence =
        options.evidence === undefined
          ? "Signed letter in the personnel file"
          : options.evidence;

      return `lower_worker_protection('${party}', '${from}', '${to}', ${publish}, ${consentedOn === null ? "null" : `'${consentedOn}'`}, ${text(evidence)}, 'Back home for good')`;
    },
    lift: (party: string, level: string | null, publish = false) =>
      `lift_worker_restriction('${id.TA}', '${party}', ${text(level)}, ${publish}, 'Came home')`,
    restrict: (party: string, level: string, alias: string | null = null) =>
      `restrict_worker_publication('${id.TA}', '${party}', '${level}', ${text(alias)}, null, 'Staff decision')`,
    hide: (party: string) =>
      `restrict_worker_publication('${id.TA}', '${party}', null, null, true, 'Staff decision')`,
    keep: (review: string) =>
      `keep_country_risk_review('${review}', 'We looked at it together')`,
  };
}

export async function offerErasure(db: pg.Client) {
  await db.query(
    "grant execute on function public.erase_person(uuid, uuid, uuid, text), tenant_guard.erase_person(uuid, uuid, uuid, text) to authenticated",
  );
}

export async function workerState(db: pg.Client, party: string) {
  const found = await db.query(
    "select security_level as level, security_level_source as source, do_not_publish as hidden from public.parties where id = $1",
    [party],
  );

  return readRow(found.rows[0]);
}

export async function openReviews(db: pg.Client, party: string) {
  const found = await db.query(
    "select id, kind from private.country_risk_reviews where party_id = $1 and closed_at is null order by kind",
    [party],
  );

  return readRows(found.rows);
}
