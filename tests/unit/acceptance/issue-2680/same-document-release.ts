import { randomUUID } from "node:crypto";

import type pg from "pg";

export async function insertSameDocumentRelease(
  db: pg.Client,
  release: string,
): Promise<string> {
  const intent = randomUUID();
  const next = randomUUID();

  const copied = await db.query(
    `insert into public.publish_intents
       (id, tenant_id, site_id, requested_by, assignment_id, resolved_reach, locale,
        page_doc_id, page_version_id, page_path, expected_page_head_revision,
        subject_kind, ministry_assignment_id, fund_id,
        status, expires_at, fulfilled_at, fulfil_digest)
     select $2::uuid, i.tenant_id, i.site_id, i.requested_by, i.assignment_id, i.resolved_reach, i.locale,
            i.page_doc_id, gen_random_uuid(), i.page_path, i.expected_page_head_revision,
            i.subject_kind, i.ministry_assignment_id, i.fund_id,
            'fulfilled', now() + interval '5 minutes', now(),
            encode(sha256(convert_to($2::text, 'UTF8')), 'hex')
       from public.site_releases as r
       join public.publish_intents as i
         on i.tenant_id = r.tenant_id and i.id = r.intent_id
      where r.id = $1 and r.doc_kind = 'page'`,
    [release, intent],
  );

  if (copied.rowCount !== 1) {
    throw new Error(`no page release ${release} to republish`);
  }

  await db.query(
    `insert into public.site_releases
       (id, tenant_id, site_id, intent_id, doc_kind, doc_id, doc_version_id, doc_updated_at,
        locale, path, subject_kind, ministry_assignment_id, fund_id,
        referenced_worker_ids, referenced_fund_ids, reach, content_digest, body,
        published_by, published_by_assignment_id)
     select $3::uuid, r.tenant_id, r.site_id, i.id, r.doc_kind, r.doc_id, i.page_version_id, r.doc_updated_at,
            r.locale, r.path, r.subject_kind, r.ministry_assignment_id, r.fund_id,
            r.referenced_worker_ids, r.referenced_fund_ids, r.reach,
            encode(sha256(convert_to($3::text, 'UTF8')), 'hex'), r.body,
            r.published_by, r.published_by_assignment_id
       from public.site_releases as r
       join public.publish_intents as i on i.tenant_id = r.tenant_id and i.id = $2::uuid
      where r.id = $1`,
    [release, intent, next],
  );
  await db.query("set local session_replication_role = replica");

  const moved = await db.query(
    `update public.site_release_heads as h
        set release_id = $2, head_revision = h.head_revision + 1
       from public.site_releases as r
      where r.id = $1
        and h.tenant_id = r.tenant_id and h.site_id = r.site_id
        and h.doc_kind = r.doc_kind and h.doc_id = r.doc_id and h.locale = r.locale
        and h.release_id = $1`,
    [release, next],
  );

  await db.query("set local session_replication_role = origin");

  if (moved.rowCount !== 1) {
    throw new Error(`the head of release ${release} is not live on it`);
  }

  return next;
}
