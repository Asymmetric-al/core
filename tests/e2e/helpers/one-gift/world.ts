import { createHash, randomBytes, randomUUID } from "node:crypto";

import type { Client } from "pg";
import sharp from "sharp";
import { z } from "zod";

import type { AuthMailEnv } from "../auth-mail";
import {
  CORE_DONOR_HOST,
  createDonorLogin,
  createGivingWorld,
  joinAsDonor,
  journeyAccounts,
} from "../guest-giving";
import { sealSenderKey } from "../n2-on-mail";
import { pageBody, seedWorker } from "../public-release";
import { createPerson } from "../request-scope-reads";
import { requireValue } from "../require-value";
import { workerPageBlocks } from "./page-blocks";
import { ONE_GIFT_PORTS, requiredSetting } from "./settings";

export const SENDER = "Lakeside Sending <gifts@lakeside-sending.test>";

export const PAGE_PATH = "/field-worker";
export const PICTURE_WIDTH = 960;

export function stackSettings(): AuthMailEnv & { dbUrl: string } {
  return {
    supabaseUrl: requiredSetting("NEXT_PUBLIC_SUPABASE_URL"),
    anonKey: requiredSetting("NEXT_PUBLIC_SUPABASE_ANON_KEY"),
    serviceRoleKey: requiredSetting("SUPABASE_SERVICE_ROLE_KEY"),
    mailUrl: requiredSetting("ONE_GIFT_MAIL_URL"),
    dbUrl: requiredSetting("ONE_GIFT_DB_URL"),
  };
}

async function entityOf(db: Client, fund: string) {
  const { rows } = await db.query<{ legal_entity_id: string }>(
    "SELECT legal_entity_id FROM public.funds WHERE id = $1",
    [fund],
  );

  return requireValue(rows[0], "the fund's legal entity").legal_entity_id;
}

async function seedMissionary(
  db: Client,
  stack: AuthMailEnv,
  input: { tenant: string; entity: string; name: string; label: string },
) {
  const { tenant, entity, name, label } = input;
  const { party, worker } = await seedWorker(db, tenant, entity, name);

  const person = await createPerson(stack, label, [
    { role: "missionary", tenantId: tenant },
  ]);

  await db.query(
    "UPDATE public.missionaries SET profile_id = $2 WHERE id = $1",
    [worker, person.userId],
  );
  await db.query(
    "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'profile_backfill')",
    [tenant, person.userId, party],
  );

  return { worker: { id: worker, party, name }, person };
}

async function createGiver(
  db: Client,
  input: { email: string; first: string; last: string },
) {
  const password = `Giver-${randomBytes(8).toString("hex")}!`;
  const id = await createDonorLogin(input.email, password);
  await db.query("DELETE FROM authz.memberships WHERE user_id = $1", [id]);

  return { ...input, password, id };
}

export async function createOneGiftWorld(db: Client) {
  const stack = stackSettings();
  const giving = await createGivingWorld(db, journeyAccounts());
  const tenant = giving.tenants.A;
  const other = giving.tenants.B;
  const tag = randomUUID().slice(0, 6);

  const organization = `Lakeside Sending ${tag}`;
  await db.query("UPDATE public.tenants SET name = $2 WHERE id = $1", [
    tenant,
    organization,
  ]);

  const entity = await entityOf(db, giving.funds.A1);
  const otherEntity = await entityOf(db, giving.funds.B1);

  await db.query(
    "UPDATE public.legal_entities SET tax_id = '99-0011223' WHERE id = ANY($1::uuid[])",
    [[entity, otherEntity]],
  );

  const { worker, person: missionary } = await seedMissionary(db, stack, {
    tenant,
    entity,
    name: `Wren Fielding ${tag}`,
    label: `og-worker-${tag}`,
  });

  const neighbour = await seedMissionary(db, stack, {
    tenant: other,
    entity: otherEntity,
    name: `Rowan Hale ${tag}`,
    label: `og-neighbour-${tag}`,
  });

  const finance = await createPerson(stack, `og-finance-${tag}`, [
    { role: "staff", tenantId: tenant, staffRole: "finance", admin: false },
  ]);

  const administrator = await createPerson(stack, `og-admin-${tag}`, [
    { role: "staff", tenantId: tenant, staffRole: "finance", admin: true },
  ]);

  const otherStaff = await createPerson(stack, `og-other-${tag}`, [
    { role: "staff", tenantId: other, staffRole: "finance", admin: true },
  ]);

  const giver = await createGiver(db, {
    email: `giver-${tag}@example.test`,
    first: "Ada",
    last: `Givens ${tag}`,
  });

  const otherGiver = await createGiver(db, {
    email: `neighbour-${tag}@example.test`,
    first: "Bram",
    last: `Nextdoor ${tag}`,
  });

  const sealingKey = requiredSetting("ONE_GIFT_SEALING_KEY");

  const [, senderName = "", senderEmail = ""] =
    /^(.*) <(.*)>$/.exec(SENDER) ?? [];

  for (const organizationId of [tenant, other]) {
    await db.query(
      `INSERT INTO public.tenant_email_settings
         (tenant_id, is_connected, domain_authenticated, default_from_email, default_from_name, resend_api_key_encrypted)
       VALUES ($1, true, true, $2, $3, $4)`,
      [
        organizationId,
        senderEmail,
        senderName,
        sealSenderKey(`re_${randomBytes(12).toString("hex")}`, sealingKey),
      ],
    );
  }

  await db.query(
    "INSERT INTO private.staff_refund_activation (tenant_id) VALUES ($1) ON CONFLICT DO NOTHING",
    [tenant],
  );

  return {
    tag,
    stack,
    organization,
    tenant,
    other,
    entity,
    site: { id: giving.sites.siteA, host: giving.hosts.siteA },
    secondSite: { id: giving.sites.homeA, host: giving.hosts.homeA },
    otherSite: { id: giving.sites.siteB, host: giving.hosts.siteB },
    account: giving.accounts.A1,
    worker,
    missionary,
    finance,
    administrator,
    otherStaff,
    giver,
    neighbour: {
      entity: otherEntity,
      account: giving.accounts.B1,
      worker: neighbour.worker,
      missionary: neighbour.person,
      giver: otherGiver,
    },
  };
}

export type OneGiftWorld = Awaited<ReturnType<typeof createOneGiftWorld>>;

export async function openNeighbourPortalAccount(
  db: Client,
  { other, neighbour }: OneGiftWorld,
) {
  const { rows } = await db.query<{ party_id: string }>(
    "SELECT party_id FROM public.donors WHERE tenant_id = $1 AND email = $2",
    [other, neighbour.giver.email],
  );

  const party = requireValue(rows[0], "the neighbour's donor").party_id;

  await joinAsDonor(db, neighbour.giver.id, other);
  await db.query(
    "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'account_claim')",
    [other, neighbour.giver.id, party],
  );
}

export async function useCoreDonorName(db: Client) {
  const { rows } = await db.query<{ host: string }>(
    "SELECT host FROM private.core_surface_hosts WHERE surface = 'donor_account'",
  );

  await db.query(
    `INSERT INTO private.core_surface_hosts (surface, host) VALUES ('donor_account', $1)
     ON CONFLICT (surface) DO UPDATE SET host = excluded.host`,
    [`${CORE_DONOR_HOST}:${ONE_GIFT_PORTS.donor}`],
  );

  return async () => {
    await (rows[0]
      ? db.query(
          "UPDATE private.core_surface_hosts SET host = $1 WHERE surface = 'donor_account'",
          [rows[0].host],
        )
      : db.query(
          "DELETE FROM private.core_surface_hosts WHERE surface = 'donor_account'",
        ));
  };
}

export async function addPicture(db: Client, world: OneGiftWorld) {
  const asset = randomUUID();
  const key = `${world.tenant}/${asset}/w960.png`;
  const height = 540;

  const png = await sharp({
    create: {
      width: PICTURE_WIDTH,
      height,
      channels: 3,
      background: "#275b7b",
    },
  })
    .png()
    .toBuffer();

  const { supabaseUrl, serviceRoleKey } = world.stack;

  const bucket = process.env.PUBLIC_MEDIA_BUCKET ?? "cms-media";

  const uploaded = await fetch(
    `${supabaseUrl}/storage/v1/object/${bucket}/${key}`,
    {
      method: "POST",
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        "Content-Type": "image/png",
      },
      body: new Uint8Array(png),
    },
  );

  if (!uploaded.ok) {
    throw new Error(`Storing the picture answered ${uploaded.status}.`);
  }

  await db.query(
    `INSERT INTO public.media_assets
       (id, tenant_id, status, declared_byte_size, declared_mime_type, mime_type, content_hash, master_key, byte_size, width, height, variants, created_by)
     VALUES ($1, $2, 'ready', $3, 'image/png', 'image/png', $4, $5, $3, $6, $7, $8::jsonb, $9)`,
    [
      asset,
      world.tenant,
      png.length,
      createHash("sha256").update(png).digest("hex"),
      key,
      PICTURE_WIDTH,
      height,
      JSON.stringify({
        w960: {
          key,
          width: PICTURE_WIDTH,
          height,
          byte_size: png.length,
          mime_type: "image/png",
        },
      }),
      world.administrator.userId,
    ],
  );

  return asset;
}

export function workerPage(world: OneGiftWorld, picture: string) {
  return pageBody({
    title: world.worker.name,
    path: PAGE_PATH,
    family: "missionary",
    missionaryId: world.worker.id,
    summary: `${world.worker.name} serves in the field.`,
    blocks: workerPageBlocks({
      picture,
      workerId: world.worker.id,
      workerName: world.worker.name,
    }),
  });
}

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | JsonValue[]
  | JsonObject;

export type JsonObject = { [key: string]: JsonValue };

export function dataApi(
  { stack }: Pick<OneGiftWorld, "stack">,
  token: string,
  scope: Record<string, string> = {},
) {
  const headers = {
    ...scope,
    apikey: stack.anonKey,
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };

  return {
    async command(name: string, args: JsonObject) {
      const response = await fetch(`${stack.supabaseUrl}/rest/v1/rpc/${name}`, {
        method: "POST",
        headers,
        body: JSON.stringify(args),
      });

      const body: unknown = await response.json().catch(() => null);

      return { status: response.status, body };
    },
    async rows(table: string, filter: string) {
      const response = await fetch(
        `${stack.supabaseUrl}/rest/v1/${table}?${filter}`,
        { headers },
      );

      const body: unknown = await response.json().catch(() => null);

      return { status: response.status, body };
    },
  };
}

export const serverApi = ({ stack }: OneGiftWorld) =>
  dataApi(
    { stack: { ...stack, anonKey: stack.serviceRoleKey } },
    stack.serviceRoleKey,
  );

export async function storedFile(
  { stack }: OneGiftWorld,
  bucket: string,
  key: string,
) {
  const response = await fetch(
    `${stack.supabaseUrl}/storage/v1/object/${bucket}/${key}`,
    {
      headers: {
        apikey: stack.serviceRoleKey,
        Authorization: `Bearer ${stack.serviceRoleKey}`,
      },
    },
  );

  if (!response.ok) {
    throw new Error(`Reading ${bucket}/${key} answered ${response.status}.`);
  }

  return Buffer.from(await response.arrayBuffer());
}

const intentSchema = z.object({ intent_id: z.string() });

export async function publishWorkerPage(
  world: OneGiftWorld,
  staff: ReturnType<typeof dataApi>,
  picture: string,
) {
  const server = serverApi(world);
  const body = z.json().parse(workerPage(world, picture));
  const page = randomUUID();
  const version = randomUUID();

  const expectDone = (
    step: string,
    answer: { status: number; body: unknown },
  ) => {
    if (answer.status !== 200) {
      throw new Error(
        `${step}: ${answer.status} ${JSON.stringify(answer.body)}`,
      );
    }

    return answer.body;
  };

  expectDone(
    "confirming the picture",
    await staff.command("record_cms_picture_use", {
      p_tenant_id: world.tenant,
      p_site_id: world.site.id,
      p_asset_id: picture,
      p_expected_revision: 0,
      p_source: "own",
      p_last_day: null,
      p_safety: "no",
      p_action: "confirm",
      p_reason: null,
    }),
  );

  const intent = intentSchema.parse(
    expectDone(
      "asking to publish",
      await staff.command("request_site_publish", {
        p_tenant_id: world.tenant,
        p_site_id: world.site.id,
        p_page_doc_id: page,
        p_page_version_id: version,
        p_page_slug: PAGE_PATH.slice(1),
        p_subject_kind: "missionary",
        p_ministry_assignment_id: world.worker.id,
        p_fund_id: null,
        p_referenced_worker_ids: [],
        p_referenced_fund_ids: [],
        p_navigation_doc_id: null,
        p_navigation_updated_at: null,
        p_reach: "listed",
        p_locale: "en",
        p_page_body: body,
      }),
    ),
  );

  expectDone(
    "publishing",
    await server.command("fulfil_site_publish", {
      p_intent_id: intent.intent_id,
      p_page_doc_id: page,
      p_page_version_id: version,
      p_page_slug: PAGE_PATH.slice(1),
      p_page_body: body,
      p_page_media_asset_ids: [picture],
      p_page_referenced_worker_ids: [],
      p_page_referenced_fund_ids: [],
      p_navigation_doc_id: null,
      p_navigation_updated_at: null,
      p_navigation_body: null,
      p_content_digest: createHash("sha256")
        .update(JSON.stringify(body))
        .digest("hex"),
    }),
  );
}
