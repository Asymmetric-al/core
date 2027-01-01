import { createHash, randomBytes, randomUUID } from "node:crypto";

import type { Client } from "pg";
import sharp from "sharp";
import { z } from "zod";

import type { AuthMailEnv } from "../auth-mail";
import {
  CORE_DONOR_HOST,
  createDonorLogin,
  createGivingWorld,
  journeyAccounts,
} from "../guest-giving";
import { sealSenderKey } from "../n2-on-mail";
import { aboutBody, pageBody, seedWorker } from "../public-release";
import { createPerson } from "../request-scope-reads";
import { requireValue } from "../require-value";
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

  const entity = requireValue(
    (
      await db.query<{ legal_entity_id: string }>(
        "SELECT legal_entity_id FROM public.funds WHERE id = $1",
        [giving.funds.A1],
      )
    ).rows[0],
    "our legal entity",
  ).legal_entity_id;

  await db.query("UPDATE public.legal_entities SET tax_id = $2 WHERE id = $1", [
    entity,
    "99-0011223",
  ]);

  const workerName = `Wren Fielding ${tag}`;
  const { party, worker } = await seedWorker(db, tenant, entity, workerName);

  const missionary = await createPerson(stack, `og-worker-${tag}`, [
    { role: "missionary", tenantId: tenant },
  ]);

  await db.query(
    "UPDATE public.missionaries SET profile_id = $2 WHERE id = $1",
    [worker, missionary.userId],
  );
  await db.query(
    "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'profile_backfill')",
    [tenant, missionary.userId, party],
  );

  const finance = await createPerson(stack, `og-finance-${tag}`, [
    { role: "staff", tenantId: tenant, staffRole: "finance", admin: false },
  ]);

  const administrator = await createPerson(stack, `og-admin-${tag}`, [
    { role: "staff", tenantId: tenant, staffRole: "finance", admin: true },
  ]);

  const otherStaff = await createPerson(stack, `og-other-${tag}`, [
    { role: "staff", tenantId: other, staffRole: "finance", admin: true },
  ]);

  const giver = {
    email: `giver-${tag}@example.test`,
    password: `Giver-${randomBytes(8).toString("hex")}!`,
    first: "Ada",
    last: `Givens ${tag}`,
  };

  const giverLogin = await createDonorLogin(giver.email, giver.password);
  await db.query("DELETE FROM authz.memberships WHERE user_id = $1", [
    giverLogin,
  ]);

  const sealingKey = requiredSetting("ONE_GIFT_SEALING_KEY");

  const [, senderName = "", senderEmail = ""] =
    /^(.*) <(.*)>$/.exec(SENDER) ?? [];

  await db.query(
    `INSERT INTO public.tenant_email_settings
       (tenant_id, is_connected, domain_authenticated, default_from_email, default_from_name, resend_api_key_encrypted)
     VALUES ($1, true, true, $2, $3, $4)`,
    [
      tenant,
      senderEmail,
      senderName,
      sealSenderKey(`re_${randomBytes(12).toString("hex")}`, sealingKey),
    ],
  );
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
    worker: { id: worker, party, name: workerName },
    missionary,
    finance,
    administrator,
    otherStaff,
    giver: { ...giver, id: giverLogin },
  };
}

export type OneGiftWorld = Awaited<ReturnType<typeof createOneGiftWorld>>;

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

const KNOWN_BLOCKS = new Set([
  "hero",
  "rich-text",
  "media-feature",
  "call-to-action",
  "faq",
  "impact-stats",
  "testimonial",
]);

export function workerPage(world: OneGiftWorld, picture: string) {
  const blocks = z
    .array(z.looseObject({ blockType: z.string() }))
    .parse(aboutBody(picture).blocks)
    .filter(({ blockType }) => KNOWN_BLOCKS.has(blockType))
    .map((block) => {
      if (block.blockType === "call-to-action") {
        return {
          ...block,
          buttonHref: `/checkout?missionary_id=${world.worker.id}&amount=100&coverFees=0`,
        };
      }

      return block.blockType === "rich-text"
        ? { ...block, body: story(world.worker.name) }
        : block;
    });

  return pageBody({
    title: world.worker.name,
    path: PAGE_PATH,
    family: "missionary",
    missionaryId: world.worker.id,
    summary: `${world.worker.name} serves in the field.`,
    blocks,
  });
}

const story = (name: string) => ({
  root: {
    type: "root",
    version: 1,
    children: [
      {
        type: "paragraph",
        version: 1,
        children: [
          {
            type: "text",
            version: 1,
            format: 0,
            text: `${name} writes about the year's work.`,
          },
        ],
      },
    ],
  },
});

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | JsonValue[]
  | JsonObject;

export type JsonObject = { [key: string]: JsonValue };

export const PAGE_BLOCKS = KNOWN_BLOCKS.size;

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
