import type { JsonBodyObject } from "../../../../apps/admin/lib/value-guards";
import { fixtureSessionId } from "../shared/provider-session";
import { createHash, randomUUID } from "node:crypto";
import { Client } from "pg";
import { pgError, ADMIN_URL } from "./harness";
import { readColumn, readText } from "../../../fixtures/pg-results";
import { confirmPicture, removePictureEvidence } from "./picture-fixture";

export const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");

export type RaceFixture = {
  tenant: string;
  site: string;
  publisher: string;
  devAssignment: string;
  financeAssignment: string;
  admin: string;
  adminAssignment: string;
  party: string;
  worker: string;
};

export async function settle(promise: Promise<unknown>) {
  try {
    await promise;

    return { ok: true, code: null, message: "" };
  } catch (error) {
    const err = pgError(error);

    return {
      ok: false,
      code: err.code ?? null,
      message: err.message ?? "",
      hint: err.hint,
    };
  }
}

export async function beginAsUser(
  client: Client,
  user: string,
  tenant: string,
  assignment: string,
) {
  await client.query("begin");
  const sessionId = await fixtureSessionId(client, "authenticated", user);
  await client.query("set local role authenticated;");
  await client.query(
    `select set_config('request.jwt.claims', $1, true),
            set_config('request.jwt.claim.sub', '', true),
            set_config('request.headers', $2, true);`,
    [
      JSON.stringify({
        session_id: sessionId,
        sub: user,
        role: "authenticated",
      }),
      JSON.stringify({
        "x-asym-tenant": tenant,
        "x-asym-assignment": assignment,
      }),
    ],
  );
}

export async function beginAsService(client: Client) {
  await client.query("begin; set local role service_role;");
}

export async function requestIntent(
  client: Client,
  f: RaceFixture,
  opts: {
    pageDoc?: string | null;
    pageVersion?: string | null;
    pageSlug?: string | null;
    subjectKind?: string | null;
    missionary?: string | null;
    navDoc?: string | null;
    navUpdatedAt?: string | null;
    reach?: string;
    branchDigest?: string;
    confirmation?: { key: string; release: string };
  },
): Promise<string> {
  await beginAsUser(client, f.publisher, f.tenant, f.devAssignment);

  const res = await client.query(
    `select public.request_site_publish(
       $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::text,
       $6::text, $7::uuid, null::uuid, '{}'::uuid[], '{}'::uuid[],
       $8::uuid, $9::timestamptz, $10::text, 'en', p_page_body=>$11::jsonb,
       p_request_key=>$12,p_request_fingerprint=>$13,p_expected_page_release_id=>$14
     ) as res`,
    [
      f.tenant,
      f.site,
      opts.pageDoc ?? null,
      opts.pageVersion ?? null,
      opts.pageSlug ?? null,
      opts.subjectKind ?? null,
      opts.missionary ?? null,
      opts.navDoc ?? null,
      opts.navUpdatedAt ?? null,
      opts.reach ?? "listed",
      opts.branchDigest
        ? JSON.stringify({ branchDigest: opts.branchDigest })
        : null,
      opts.confirmation?.key ?? null,
      opts.confirmation ? sha256(opts.confirmation.key) : null,
      opts.confirmation?.release ?? null,
    ],
  );

  await client.query("commit");

  return readText(readColumn(res.rows[0], "res", "intent_id"));
}

export function fulfilQuery(
  client: Client,
  opts: {
    intentId: string;
    pageDoc?: string | null;
    pageVersion?: string | null;
    pageSlug?: string | null;
    pageBody?: JsonBodyObject | null;
    navDoc?: string | null;
    navUpdatedAt?: string | null;
    navBody?: JsonBodyObject | null;
    digest: string;
    pictures?: string[];
    workers?: string[];
  },
) {
  return client.query(
    `select public.fulfil_site_publish(
       $1::uuid, $2::uuid, $3::uuid, $4::text, $5::jsonb,
       $10::uuid[], $11::uuid[], '{}'::uuid[],
       $6::uuid, $7::timestamptz, $8::jsonb, $9::text
     ) as res`,
    [
      opts.intentId,
      opts.pageDoc ?? null,
      opts.pageVersion ?? null,
      opts.pageSlug ?? null,
      opts.pageBody ? JSON.stringify(opts.pageBody) : null,
      opts.navDoc ?? null,
      opts.navUpdatedAt ?? null,
      opts.navBody ? JSON.stringify(opts.navBody) : null,
      opts.digest,
      opts.pictures ?? [],
      opts.workers ?? [],
    ],
  );
}

export async function withFixture(
  run: (f: RaceFixture, conns: [Client, Client, Client]) => Promise<void>,
  connectionString = ADMIN_URL,
) {
  const admin = new Client({ connectionString });
  const first = new Client({ connectionString });
  const second = new Client({ connectionString });

  const f: RaceFixture = {
    tenant: randomUUID(),
    site: randomUUID(),
    publisher: randomUUID(),
    devAssignment: randomUUID(),
    financeAssignment: randomUUID(),
    admin: randomUUID(),
    adminAssignment: randomUUID(),
    party: randomUUID(),
    worker: randomUUID(),
  };

  const users = [f.publisher, f.admin];
  await admin.connect();

  try {
    await admin.query(
      "insert into public.tenants (id, name, slug) values ($1::uuid, 'acc2680 pub race', 'acc2680-pub-race-' || $1::text)",
      [f.tenant],
    );
    await admin.query(
      "insert into public.legal_entities (id, tenant_id, name, country_code, currency, legal_name) values ($1, $1, 'R', 'US', 'usd', 'R')",
      [f.tenant],
    );
    await admin.query(
      "insert into auth.users (id, email, email_confirmed_at) select u, 'acc2680-pr-' || u || '@example.test', now() from unnest($1::uuid[]) u",
      [users],
    );
    await admin.query(
      "delete from authz.memberships where user_id = any($1::uuid[])",
      [users],
    );
    await admin.query(
      `insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_active, is_tenant_admin) values
             ($1, $2, $6, 'staff', 'development', true, false),
             ($3, $2, $6, 'staff', 'finance', true, false),
             ($4, $5, $6, 'staff', 'development', true, true)`,
      [
        f.devAssignment,
        f.publisher,
        f.financeAssignment,
        f.adminAssignment,
        f.admin,
        f.tenant,
      ],
    );
    await admin.query(
      "insert into public.sites (id, tenant_id, name, is_default, status) values ($1, $2, 'Race Site', false, 'active')",
      [f.site, f.tenant],
    );
    await admin.query(
      "insert into public.parties (id, tenant_id, display_name, security_level, security_level_source) values ($1, $2, 'Race Worker', 'standard', 'manual')",
      [f.party, f.tenant],
    );
    await admin.query(
      "insert into public.missionaries (id, tenant_id, party_id, profile_id, legal_entity_id) values ($1, $2, $3, null, $2)",
      [f.worker, f.tenant, f.party],
    );
    await first.connect();
    await second.connect();
    await run(f, [first, second, admin]);
  } finally {
    try {
      await first.end().catch(() => undefined);
      await second.end().catch(() => undefined);
      await admin.query("rollback").catch(() => undefined);

      await removePictureEvidence(admin, [f.tenant]);

      for (const sql of [
        "delete from public.audit_logs where tenant_id = $1",
        "delete from public.media_uses where tenant_id = $1",
        "delete from public.media_assets where tenant_id = $1",
        "delete from public.site_domains where tenant_id = $1",
        "delete from public.site_release_heads where tenant_id = $1",
        "delete from public.site_releases where tenant_id = $1",
        "delete from public.publish_intents where tenant_id = $1",
        "delete from public.publication_reach_defaults where tenant_id = $1",
        "delete from public.sites where tenant_id = $1",
        "delete from public.giving_target_entity_locks where tenant_id = $1",
        "delete from public.missionaries where tenant_id = $1",
        "delete from private.party_restricted where tenant_id = $1",
        "delete from public.parties where tenant_id = $1",
        "delete from authz.memberships where tenant_id = $1",
        "delete from public.profiles where tenant_id = $1",
        "delete from public.legal_entities where tenant_id = $1",
        "delete from public.tenants where id = $1",
      ]) {
        await admin.query(sql, [f.tenant]);
      }

      await admin.query(
        "delete from authz.memberships where user_id = any($1::uuid[])",
        [users],
      );
      await admin.query(
        "delete from public.profiles where id = any($1::uuid[]) or user_id = any($1::uuid[])",
        [users],
      );
      await admin.query("delete from auth.users where id = any($1::uuid[])", [
        users,
      ]);
    } finally {
      await admin.end().catch(() => undefined);
    }
  }
}

export async function preparePage(
  db: Client,
  f: RaceFixture,
  pageDoc: string,
  pageSlug: string,
  branchDigest?: string,
) {
  const pageVersion = randomUUID();
  const page = { pageDoc, pageVersion, pageSlug };

  const intentId = await requestIntent(db, f, {
    ...page,
    branchDigest,
    subjectKind: "standard",
  });

  return {
    ...page,
    intentId,
    pageBody: {
      title: pageSlug,
      slug: pageSlug,
      path: `/${pageSlug}`,
      blocks: [],
    },
    digest: sha256(pageVersion),
  };
}

export async function publishPage(db: Client, f: RaceFixture, slug: string) {
  const page = await preparePage(db, f, randomUUID(), slug);
  await beginAsService(db);
  await fulfilQuery(db, page);
  await db.query("commit");

  return page.pageDoc;
}

export async function reviewBranch(
  db: Client,
  f: RaceFixture,
  page: string,
  path: string,
  offset = 0,
) {
  await beginAsUser(db, f.publisher, f.tenant, f.devAssignment);

  const { rows } = await db.query(
    "select public.review_site_page_branch($1,$2,$3,$4,case when $5::int=0 then null else '' end,$5) as review",
    [f.tenant, f.site, page, path, offset],
  );

  await db.query("commit");

  return readColumn(rows[0], "review");
}

export async function seedChildren(db: Client, f: RaceFixture, count: number) {
  const asset = randomUUID();

  await db.query(
    `insert into public.media_assets
          (id,tenant_id,status,declared_byte_size,declared_mime_type,mime_type,content_hash,master_key,byte_size,width,height,created_by)
          values ($1,$2,'ready',1000,'image/webp','image/webp',$3,$4,1000,10,10,$5)`,
    [asset, f.tenant, sha256(asset), `cms/${asset}`, f.publisher],
  );

  await beginAsUser(db, f.publisher, f.tenant, f.devAssignment);
  await db.query(confirmPicture(f.tenant, f.site, asset));
  await db.query("commit");

  await db.query(
    `with intents as (
        insert into public.publish_intents
         (tenant_id,site_id,requested_by,assignment_id,resolved_reach,locale,page_doc_id,page_version_id,page_path,
          expected_page_head_revision,subject_kind,status,expires_at,fulfilled_at,fulfil_digest)
        select $1,$2,$3,$4,'listed','en',gen_random_uuid(),gen_random_uuid(),'/about/page-'||n,
               0,'standard','fulfilled',now()+interval '5 minutes',now(),repeat('a',64)
        from generate_series(1,$5::int) n returning *
      ), releases as (
        insert into public.site_releases
         (tenant_id,site_id,intent_id,doc_kind,doc_id,doc_version_id,doc_updated_at,locale,path,subject_kind,
          referenced_worker_ids,referenced_fund_ids,reach,content_digest,body,published_by,published_by_assignment_id)
        select tenant_id,site_id,id,'page',page_doc_id,page_version_id,now(),locale,page_path,subject_kind,
          '{}','{}','listed',repeat('b',64),jsonb_build_object('title','A letter','path',page_path,'slug',substr(page_path,2),'blocks',jsonb_build_array(
            jsonb_build_object('blockType','hero','heading','Our work','image',$6::text),
            jsonb_build_object('blockType','richText','text','News from our team.'))),
          requested_by,assignment_id from intents returning *
      ), uses as (
        insert into public.media_uses(tenant_id,asset_id,release_id,created_by)
        select tenant_id,$6::uuid,id,published_by from releases
      )
      insert into public.site_release_heads(tenant_id,site_id,doc_kind,doc_id,locale,path,release_id,status)
        select tenant_id,site_id,doc_kind,doc_id,locale,path,id,'live' from releases`,
    [f.tenant, f.site, f.publisher, f.devAssignment, count, asset],
  );

  return asset;
}
