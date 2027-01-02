import { budgetLimit, CAPACITY_PROFILE } from "@asym/lib/cms/capacity-profile";
import { sql } from "@payloadcms/db-postgres";
import { z } from "zod";

import { historyCandidateLimit, SERVICE_LIMITS } from "./service-commands";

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
  actorId: string,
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
    ), removed as (
      delete from cms._pages_v v using discard d where v.id=d.id and v.parent_id=$1
        and v.version_tenant=$2 and v.version_site_id=$3 and v.latest is not true
      returning v.id
    )
    insert into cms.publish_capacity_audit (tenant,site_id,actor,attempt,page_id,phase,app_profile)
    select $2,$3,$9::uuid,gen_random_uuid(),$1,'history_cleaned',$10::integer where exists(select from removed)`,
    [
      ...pruningArgs(scope, protectedVersions),
      pruningLimit.parse(SERVICE_LIMITS.keepVersions),
      pruningLimit.parse(SERVICE_LIMITS.pruneVersions),
      actorId,
      CAPACITY_PROFILE.version,
    ],
  );
}

export type HistorySelection = {
  version?: string | undefined;
  before?: [string, string] | undefined;
};

function historyLimit(version?: string) {
  const size = z.int().positive().parse(SERVICE_LIMITS.historyPageSize);

  return version ? 1 : size;
}

const historyRows = z.array(
  z.object({
    updated_at: z.date(),
    previous: z.guid().nullable(),
    id: z.guid(),
    title: z.string().nullable(),
    schema: z.string(),
    summary: z.string(),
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

const pageRange = `where v.parent_id=$1 and v.version_tenant=$2 and v.version_site_id=$3
        and ($5::uuid is null or (v.updated_at,v.id) <= (
          select updated_at,id from cms._pages_v
          where id=$5 and parent_id=$1 and version_tenant=$2 and version_site_id=$3
        ))
        and ($6::timestamptz is null or (v.updated_at,v.id)<($6,$7::uuid))`;

function historyCursor(selection?: HistorySelection) {
  return [
    selection?.version ?? null,
    selection?.before?.[0] ?? null,
    selection?.before?.[1] ?? null,
  ];
}

export async function pageHistoryKeys(
  pool: PgQueryPool,
  scope: PageScope,
  selection?: HistorySelection,
) {
  const size = historyLimit(selection?.version);
  const limit = historyCandidateLimit(size);

  const { rows } = await pool.query(
    `select v.id,v.autosave from cms._pages_v v
      ${pageRange}
      order by v.updated_at desc,v.id desc limit $4::int`,
    [...scopeArgs(scope), limit, ...historyCursor(selection)],
  );

  const keys: string[] = [];
  let ordinary = 0;

  for (const row of z
    .array(z.object({ id: z.guid(), autosave: z.boolean().nullable() }))
    .parse(rows)) {
    if (!row.autosave) {
      if (ordinary === size || (selection?.version && keys.length > 0)) {
        return keys;
      }

      ordinary++;
    }

    keys.push(row.id);
  }

  return rows.length === limit ? null : keys;
}

export async function pageHistoryRows(
  pool: PgQueryPool,
  scope: PageScope,
  publishedThrough: ReadonlyMap<string, number> = new Map(),
  selection?: HistorySelection,
) {
  const { rows } = await pool.query(
    `with times as materialized (
      select v.id, v.updated_at from cms._pages_v v
      ${pageRange}
        and (v.autosave is not true
          or (extract(epoch from coalesce(v.version_updated_at,v.updated_at))*1000)::bigint <= ($4::jsonb ->> v.id::text)::bigint
          or (select true from cms.page_checkpoints c where c.version_id=v.id
              and c.page_id=$1 and c.tenant=$2 and c.locale='en' and c.cause='conflict' limit 1))
      order by v.updated_at desc,v.id desc limit $8::int+1
    ), compared as (
      select *,lead(id) over(order by updated_at desc,id desc) as previous from times
    ), shown as (
      select * from compared where $5::uuid is null or id=$5
      order by updated_at desc,id desc limit $8
    )
    select r.*,events.*,v.version_title as title,coalesce(v.version_updated_at,v.updated_at) as saved,v.latest,v.autosave,
      coalesce(nullif(concat_ws(' · ',
        (select 'Section schema '||string_agg(distinct section->>'schemaVersion',', ' order by section->>'schemaVersion')
          from jsonb_array_elements(case when jsonb_typeof(v.version_layout)='array' then v.version_layout else '[]' end) section
          where section->>'schemaVersion' ~ '^[0-9]+$'),
        case when v.version_content #>> '{root,version}' ~ '^[0-9]+$' then 'Text schema '||(v.version_content #>> '{root,version}') end,
        'Starter version '||v.version_template_version
      ),''),'Schema not recorded') as schema,
      case when p.id is null then 'Earliest saved version'
      else coalesce('Changed '||nullif(concat_ws(', ',
        case when p.version_title is distinct from v.version_title then 'title' end,
        case when (p.version_slug,p.version_parent_page_id) is distinct from (v.version_slug,v.version_parent_page_id) then 'address' end,
        case when p.version_article_date is distinct from v.version_article_date then 'article date' end,
        case when p.version_summary is distinct from v.version_summary then 'summary' end,
        case when p.version_seo_description is distinct from v.version_seo_description then 'search description' end,
        case when p.version_layout is distinct from v.version_layout then 'sections' end,
        case when (p.version_content,p.version_legacy_content_fallback) is distinct from (v.version_content,v.version_legacy_content_fallback) then 'body text' end,
        case when (p.version_missionary_id,p.version_fund_id) is distinct from (v.version_missionary_id,v.version_fund_id) then 'linked records' end
      ),''),'Same page content') end as summary
    from shown r join cms._pages_v v on v.id=r.id left join cms._pages_v p on p.id=r.previous
    cross join lateral (
      select max(c.actor::text) filter(where c.cause in ('saved','restored','autosave')) as author,
        max(c.actor::text) filter(where c.cause='taken_over') as takeover,
        count(*) filter(where c.cause='before_restore')>0 as before_restore,
        count(*) filter(where c.cause='restored')>0 as restored,
        count(*) filter(where c.cause='conflict')>0 as conflict
      from cms.page_checkpoints c
      where c.version_id=r.id and c.page_id=$1 and c.tenant=$2 and c.locale='en'
    ) events
    order by v.updated_at desc,v.id desc`,
    [
      ...scopeArgs(scope),
      JSON.stringify(Object.fromEntries(publishedThrough)),
      ...historyCursor(selection),
      historyLimit(selection?.version),
    ],
  );

  return historyRows.parse(rows);
}

export type MenuScope = { tenantId: string; siteId: string; menuId: string };

export async function saveMenuSnapshot(
  { db }: WriteSession,
  actor: CmsActor,
  menuId: string,
  cause: "saved" | "restored" | "before_restore" | "taken_over" | "original",
) {
  const result = await db.execute(sql`
    with current as (
      select n.id,n.tenant,n.site_id,n.updated_at,n.label,n.purpose from cms.navigation n
      where n.id=${menuId} and n.tenant=${actor.tenantId}
    ), inserted as (
      insert into cms.menu_checkpoints (tenant,site_id,menu_id,saved_at,actor,cause,snapshot)
      select n.tenant,n.site_id,n.id,n.updated_at,${cause === "original" ? null : actor.userId},${cause === "original" ? "saved" : cause},
        jsonb_build_object('schemaVersion',1,'label',n.label,'purpose',n.purpose,'items',coalesce((
          select jsonb_agg(jsonb_build_object('id',i.id,'kind',i.kind,'label',i.label,'prominent',i.prominent,
            'page',i.page_id,'sitePath',i.site_path,'href',i.href,'openInNewTab',i.open_in_new_tab,
            'links',coalesce((select jsonb_agg(jsonb_build_object('id',l.id,'label',l.label,'page',l.page_id,
              'sitePath',l.site_path,'href',l.href,'openInNewTab',l.open_in_new_tab) order by l._order)
              from cms.navigation_items_links l where l._parent_id=i.id),'[]'::jsonb)) order by i._order)
          from cms.navigation_items i where i._parent_id=n.id),'[]'::jsonb))
      from current n where not ${cause === "original"} or not exists (
        select from cms.menu_checkpoints c where c.menu_id=n.id and c.saved_at=n.updated_at
      )
      on conflict do nothing
    )
    select site_id as site,exists(
      select from cms.menu_checkpoints c where c.menu_id=current.id offset ${SERVICE_LIMITS.pruneThreshold}
    ) as cleanup from current`);

  return z
    .tuple([z.object({ site: z.guid(), cleanup: z.boolean() })])
    .parse(result.rows)[0];
}

const menuRows = z.array(
  z.object({
    id: z.guid(),
    previous: z.guid().nullable(),
    saved: z.date(),
    title: z.string(),
    schema: z.string(),
    summary: z.string(),
    author: z.guid().nullable(),
    takeover: z.guid().nullable(),
    before_restore: z.boolean(),
    restored: z.boolean(),
    conflict: z.boolean(),
    selected: z
      .object({
        schemaVersion: z.literal(1),
        label: z.string(),
        purpose: z.string(),
        items: z.array(z.json()),
      })
      .nullable(),
  }),
);

export async function menuHistoryRows(
  pool: PgQueryPool,
  scope: MenuScope,
  selection: HistorySelection = {},
) {
  const { version, before } = selection;

  const { rows } = await pool.query(
    `with times as materialized (
       select distinct saved_at from cms.menu_checkpoints
       where menu_id=$1 and tenant=$2 and site_id=$3 and locale='en'
         and saved_at <= case when $4::uuid is null then coalesce($5::timestamptz,'infinity')
           else (select saved_at from cms.menu_checkpoints
                 where id=$4 and menu_id=$1 and tenant=$2 and site_id=$3 and locale='en') end
       order by saved_at desc limit $7::int + 1 + ($5::timestamptz is not null)::int
     ), versions as (
       select t.saved_at as saved, v.* from times t cross join lateral (
         select (array_agg(id order by cause in ('saved','restored') desc,created_at,id))[1] as id,
           max(actor::text) filter(where cause in ('saved','restored')) as author,
           max(actor::text) filter(where cause='taken_over') as takeover,
           bool_or(cause='before_restore') as before_restore,bool_or(cause='restored') as restored,
           bool_or(cause='conflict') as conflict
         from cms.menu_checkpoints
         where menu_id=$1 and tenant=$2 and site_id=$3 and locale='en' and saved_at=t.saved_at
       ) v
       where $5::timestamptz is null or (t.saved_at,v.id)<($5,$6::uuid)
       order by t.saved_at desc limit $7+1
     ), compared as (
       select *,lead(id) over(order by saved desc) as previous from versions
     )
     select v.*,c.snapshot->>'label' as title,
       case when v.id=$4 then c.snapshot end as selected,
       coalesce('Menu schema '||(c.snapshot->>'schemaVersion'),'Schema not recorded') as schema,
       case when p.id is null then 'Earliest saved version'
       else coalesce('Changed '||nullif(concat_ws(', ',
         case when p.snapshot->>'label' is distinct from c.snapshot->>'label' then 'name' end,
         case when p.snapshot->'items' is distinct from c.snapshot->'items' then 'links' end
       ),''),'Same menu content') end as summary
     from compared v join cms.menu_checkpoints c on c.id=v.id
     left join cms.menu_checkpoints p on p.id=v.previous
     where $4::uuid is null or v.id=$4
     order by v.saved desc limit $7`,
    [
      scope.menuId,
      scope.tenantId,
      scope.siteId,
      version ?? null,
      before?.[0] ?? null,
      before?.[1] ?? null,
      historyLimit(version),
    ],
  );

  return menuRows.parse(rows);
}

export async function pruneMenuHistory(
  pool: PgQueryPool,
  scope: MenuScope,
  protectedSaves: ReadonlySet<string>,
  actorId: string,
) {
  await pool.query(
    `with ordinary as (
    select c.saved_at,count(*) as events from cms.menu_checkpoints c
    join cms.navigation n on n.id=c.menu_id and n.site_id=c.site_id and n.tenant=c.tenant
    where c.menu_id=$1 and c.tenant=$2 and c.site_id=$3 and c.locale='en' and c.saved_at<n.updated_at
      and not (c.saved_at = any(array(select jsonb_array_elements_text($4::jsonb)::timestamptz)))
    group by c.saved_at having not bool_or(c.cause in ('taken_over','conflict') and c.created_at>=now()-make_interval(days=>$5))
  ), candidates as (
    select saved_at,events from ordinary where exists(select from ordinary offset $6)
    order by saved_at desc offset $7 limit $8
  ), counted as (
    select saved_at,events,sum(events) over(order by saved_at desc) as total from candidates
  ), removed as (
    delete from cms.menu_checkpoints c using counted d where c.menu_id=$1 and c.tenant=$2 and c.site_id=$3
      and c.locale='en' and c.saved_at=d.saved_at and (d.total<=$8 or d.total=d.events)
    returning c.id
  )
  insert into cms.publish_capacity_audit (tenant,site_id,actor,attempt,navigation_id,phase,app_profile)
  select $2,$3,$9::uuid,gen_random_uuid(),$1,'history_cleaned',$10::integer where exists(select from removed)`,
    [
      scope.menuId,
      scope.tenantId,
      scope.siteId,
      JSON.stringify([...protectedSaves]),
      pruningLimit.parse(budgetLimit("history.checkpointDays")),
      pruningLimit.parse(SERVICE_LIMITS.pruneThreshold),
      pruningLimit.parse(SERVICE_LIMITS.keepVersions),
      pruningLimit.parse(SERVICE_LIMITS.pruneVersions),
      actorId,
      CAPACITY_PROFILE.version,
    ],
  );
}
