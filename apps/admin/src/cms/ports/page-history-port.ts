import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { sql } from "@payloadcms/db-postgres";
import { z } from "zod";

import { SERVICE_LIMITS } from "./service-commands";

import type { CmsActor } from "../access/tenant-context";
import type { PgQueryPool, WriteSession } from "./service-port";

export type PageScope = { tenantId: string; siteId: string; pageId: string };

export async function protectDraft(
  { db }: WriteSession,
  actor: CmsActor,
  pageId: string,
  restoring: boolean,
) {
  await db.execute(sql`
    with current as (
      select v.id, v.autosave, c.actor, exists (
        select from cms.page_checkpoints e where e.version_id=v.id and e.cause='conflict'
      ) as conflict
      from cms._pages_v v
      left join cms.page_checkpoints c on c.version_id=v.id and c.cause='autosave'
      where v.parent_id=${pageId} and v.version_tenant=${actor.tenantId} and v.latest
    ), sealed as (
      update cms._pages_v v set autosave=false
      from current c where v.id=c.id and c.autosave and
        (${restoring} or c.conflict or c.actor is distinct from ${actor.userId}::uuid)
    )
    insert into cms.page_checkpoints(tenant, page_id, version_id, actor, cause)
    select ${actor.tenantId}, ${pageId}, id, ${actor.userId},
      case when ${restoring} then 'before_restore' else 'taken_over' end
    from current where ${restoring} or (autosave and actor <> ${actor.userId}::uuid)
    on conflict do nothing`);
}

export async function recordPageSave(
  { db }: WriteSession,
  actor: CmsActor,
  pageId: string,
  restored: boolean,
) {
  const result = await db.execute(sql`
    with current as (
      select id, version_site_id, autosave from cms._pages_v
      where parent_id=${pageId} and version_tenant=${actor.tenantId} and latest
    ), recorded as (
      insert into cms.page_checkpoints(tenant, page_id, version_id, actor, cause)
      select ${actor.tenantId}, ${pageId}, id, ${actor.userId},
        case when ${restored} then 'restored' when autosave then 'autosave' else 'saved' end
      from current on conflict do nothing
    )
    select version_site_id as site, not coalesce(autosave,false) as deliberate from current`);

  return z
    .tuple([z.object({ site: z.guid(), deliberate: z.boolean() })])
    .parse(result.rows)[0];
}

export async function markConflict(
  pool: PgQueryPool,
  actor: CmsActor,
  pageId: string,
  savedAt: string,
) {
  await pool.query(
    `with locked as (select id from cms.pages where id=$1 and tenant=$2 for no key update)
     insert into cms.page_checkpoints(tenant, page_id, version_id, actor, cause)
     select $2, parent_id, v.id, $3, 'conflict'
     from cms._pages_v v join locked p on p.id=v.parent_id
     where v.version_tenant=$2 and v.version_updated_at=$4
     on conflict do nothing`,
    [pageId, actor.tenantId, actor.userId, savedAt],
  );
}

export async function sealPublishSource(
  pool: PgQueryPool,
  scope: PageScope,
  versionId: string,
  savedAt: string | null,
) {
  const result = await pool.query(
    `with locked as (
       select id from cms.pages where id=$1 and tenant=$2 and site_id=$3 for no key update
     )
     update cms._pages_v v set autosave=false from locked p
     where v.parent_id=p.id and v.version_tenant=$2 and v.version_site_id=$3
       and v.id=$4 and v.latest and v.version_updated_at=$5
     returning v.id`,
    [scope.pageId, scope.tenantId, scope.siteId, versionId, savedAt],
  );

  return result.rows.length === 1;
}

const scopeArgs = (scope: PageScope) => [
  scope.pageId,
  scope.tenantId,
  scope.siteId,
];

const ordinaryVersions = `from cms._pages_v v where v.parent_id=$1 and v.version_tenant=$2 and v.version_site_id=$3
        and v.latest is not true
        and not (v.id = any(array(select jsonb_array_elements_text($4::jsonb)::uuid)))
        and not exists (
          select from cms.page_checkpoints c where c.version_id=v.id
            and c.cause in ('taken_over','conflict') and c.created_at >= now()-make_interval(days => $5)
        )`;

const pruningLimit = z
  .int()
  .positive("Page history cleanup needs a positive limit.");

function pruningArgs(scope: PageScope, protectedVersions: ReadonlySet<string>) {
  return [
    ...scopeArgs(scope),
    JSON.stringify([...protectedVersions]),
    pruningLimit.parse(budgetLimit("history.checkpointDays")),
    pruningLimit.parse(SERVICE_LIMITS.pruneThreshold),
  ];
}

export async function needsPruning(
  pool: PgQueryPool,
  scope: PageScope,
  protectedVersions: ReadonlySet<string> = new Set(),
) {
  const result = await pool.query(
    `select v.id ${ordinaryVersions} and v.autosave is not true offset $6 limit 1`,
    pruningArgs(scope, protectedVersions),
  );

  return result.rows.length > 0;
}

export async function prunePageHistory(
  pool: PgQueryPool,
  scope: PageScope,
  protectedVersions: ReadonlySet<string>,
) {
  await pool.query(
    `with ordinary as (
      select v.id, v.updated_at, coalesce(v.autosave,false) as hidden
      ${ordinaryVersions}
    ), discard as (
      select id from (
        select id,hidden, row_number() over(partition by hidden order by updated_at desc,id desc) as position
        from ordinary
      ) ranked
      where (hidden or position>$7) and exists(select from ordinary where not hidden offset $6)
      order by hidden,position desc limit $8
    )
    delete from cms._pages_v v using discard d where v.id=d.id and v.parent_id=$1
      and v.version_tenant=$2 and v.version_site_id=$3 and v.latest is not true`,
    [
      ...pruningArgs(scope, protectedVersions),
      pruningLimit.parse(SERVICE_LIMITS.keepVersions),
      pruningLimit.parse(SERVICE_LIMITS.pruneVersions),
    ],
  );
}

const historyRows = z.array(
  z.object({
    id: z.guid(),
    title: z.string().nullable(),
    saved: z.date(),
    latest: z.boolean().nullable(),
    author: z.guid().nullable(),
    takeover: z.guid().nullable(),
    restored: z.boolean(),
    before_restore: z.boolean(),
    conflict: z.boolean(),
    autosave: z.boolean().nullable(),
  }),
);

export async function pageHistoryRows(pool: PgQueryPool, scope: PageScope) {
  const { rows } = await pool.query(
    `select v.id,v.version_title as title,coalesce(v.version_updated_at,v.updated_at) as saved,v.latest,v.autosave,
      max(c.actor::text) filter(where c.cause in ('saved','restored','autosave')) as author,
      max(c.actor::text) filter(where c.cause='taken_over') as takeover,
      count(*) filter(where c.cause='before_restore')>0 as before_restore,
      count(*) filter(where c.cause='restored')>0 as restored,
      count(*) filter(where c.cause='conflict')>0 as conflict
     from cms._pages_v v left join cms.page_checkpoints c
       on c.version_id=v.id and c.page_id=v.parent_id and c.tenant=v.version_tenant and c.locale='en'
     where v.parent_id=$1 and v.version_tenant=$2 and v.version_site_id=$3
     group by v.id order by v.updated_at desc,v.id desc`,
    scopeArgs(scope),
  );

  return historyRows.parse(rows);
}
