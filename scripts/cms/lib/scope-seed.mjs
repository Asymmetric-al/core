import { createHash } from "node:crypto";

import sharp from "sharp";

import { localStackStorageKey } from "../../e2e/server-env.mjs";
import { isLocalCmsVerificationTarget } from "./env.mjs";
import { CMS_SCOPE } from "./local-data.mjs";
import { executeSql } from "./postgres.mjs";

const { both, staffA, staffB } = CMS_SCOPE.people;
const { A2 } = CMS_SCOPE.sites;

function seedMembershipsAndHost(databaseUrl) {
  executeSql(
    `
    begin;
    insert into auth.users (
      id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
      confirmation_token, recovery_token, email_change_token_new, email_change,
      raw_app_meta_data, raw_user_meta_data, is_super_admin, created_at, updated_at,
      phone_change, phone_change_token, email_change_token_current, email_change_confirm_status,
      reauthentication_token, is_sso_user, is_anonymous
    )
    select '${both.id}',instance_id,aud,role,'${both.email}',encrypted_password,now(),
      '','','','',raw_app_meta_data,'{"full_name":"Studio Editor","fixture":"scope-1344"}',
      false,now(),now(),'','','',0,'',false,false
    from auth.users where id='${staffB.id}' and email='${staffB.email}'
    on conflict do nothing;

    do $scope$ begin
      if not exists (select 1 from auth.users where id='${both.id}' and email='${both.email}'
        and raw_user_meta_data->>'fixture'='scope-1344') then
        raise exception 'The two-organization login is missing or belongs to another fixture';
      end if;
    end $scope$;

    insert into auth.identities (id, provider_id, user_id, identity_data, provider, created_at, updated_at)
    values ('13440000-0000-4000-8000-000000000005','${both.id}','${both.id}',
      '{"sub":"${both.id}","email":"${both.email}","email_verified":true}', 'email', now(), now())
    on conflict do nothing;

    insert into authz.memberships (user_id, tenant_id, role, staff_role)
    select '${both.id}', id, 'staff', 'development' from public.tenants
    where id in ('${staffA.staff[0]}','${staffB.staff[0]}') on conflict do nothing;

    insert into public.site_domains (host,tenant_id,site_id,surfaces,expected_project,control_proved_at,
      attached_at,routing_proved_at,https_proved_at,sign_in_ready_at,activation_proved_at)
    select '${A2.host}',tenant_id,id,array['website'],'donor',now(),now(),now(),now(),now(),now()
    from public.sites where id='${A2.siteId}' and tenant_id='${A2.tenantId}' on conflict do nothing;
    commit;
  `,
    { databaseUrl },
  );
}

export async function scopeImage(site, databaseUrl, seed = false) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const credential = localStackStorageKey(process.env);

  if (!credential || !isLocalCmsVerificationTarget(url, databaseUrl)) {
    throw new Error(
      "Strict CMS pictures require local Supabase Storage and its service key.",
    );
  }

  const key = `${site.tenantId}/${site.mediaId}/w960.png`;
  const target = new URL(`/storage/v1/object/cms-media/${key}`, url);
  const headers = { apikey: credential, Authorization: `Bearer ${credential}` };
  const width = 960;
  const height = 540;
  const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

  const png = await sharp({
    create: {
      width,
      height,
      channels: 3,
      background: `#${hash(site.marker).slice(0, 6)}`,
    },
  })
    .png()
    .toBuffer();

  const read = () =>
    fetch(target, {
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });

  let response = await read();

  if (seed && [400, 404].includes(response.status)) {
    const uploaded = await fetch(target, {
      method: "POST",
      headers: { ...headers, "Content-Type": "image/png" },
      body: png,
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });

    if (!uploaded.ok) {
      throw new Error(
        `Storage refused the ${site.marker} picture (${uploaded.status}).`,
      );
    }

    response = await read();
  }

  if (
    !response.ok ||
    hash(Buffer.from(await response.arrayBuffer())) !== hash(png)
  ) {
    throw new Error(`Storage is missing the expected ${site.marker} picture.`);
  }

  if (seed) {
    const variant = {
      key,
      width,
      height,
      byte_size: png.length,
      mime_type: "image/png",
    };

    const owner = site.tenantId === A2.tenantId ? staffA : staffB;

    executeSql(
      `
      insert into public.media_assets
        (id,tenant_id,status,declared_byte_size,declared_mime_type,mime_type,content_hash,master_key,byte_size,width,height,variants,created_by)
      values ('${site.mediaId}','${site.tenantId}','ready',${png.length},'image/png','image/png','${hash(png)}','${key}',
        ${png.length},${width},${height},'${JSON.stringify({ w960: variant })}','${owner.id}') on conflict do nothing;
    `,
      { databaseUrl },
    );
  }
}

export async function seedScopeCore(databaseUrl) {
  seedMembershipsAndHost(databaseUrl);

  for (const site of Object.values(CMS_SCOPE.sites)) {
    await scopeImage(site, databaseUrl, true);
  }
}

export async function seedStrictScopeCore(
  databaseUrl,
  env = process.env,
  seedCore = seedScopeCore,
) {
  if (env.CMS_LOCAL_STRICT !== "1") {
    return false;
  }

  await seedCore(databaseUrl);

  return true;
}

export async function seedStrictScopeDocuments(
  payload,
  databaseUrl,
  summary,
  { seedDocs, verifySites },
  env = process.env,
) {
  if (env.CMS_LOCAL_STRICT !== "1") {
    return false;
  }

  await seedDocs(payload);
  verifySites(databaseUrl);
  summary["verified scope fixtures"] = "A1, A2, B1";

  return true;
}
