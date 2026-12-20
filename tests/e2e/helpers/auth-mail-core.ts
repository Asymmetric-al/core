import { randomBytes } from "node:crypto";

import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { mailStub, sealSenderKey } from "./n2-on-mail";
import type { MailStub } from "./n2-on-mail";
import { withOwner } from "./request-scope-reads";

import type { AuthMailEnv } from "./auth-mail";

export const CORE_SENDER = "accounts@auth-mail-organization.test";
export const CORE_SENDER_NAME = "Auth Mail Organization";

const SURFACE_PORTS = {
  donor_account: Number(process.env.AUTH_MAIL_DONOR_PORT || 3105),
  staff: Number(process.env.AUTH_MAIL_ADMIN_PORT || 3130),
  missionary: Number(process.env.AUTH_MAIL_MISSIONARY_PORT || 4100),
} as const;

export function authMailMailPort(env: NodeJS.ProcessEnv = process.env) {
  return Number(env.AUTH_MAIL_MAIL_PORT || 3199);
}

export async function entrySiteOf(
  env: AuthMailEnv,
  tenantId: string,
): Promise<string> {
  const { rows } = await withOwner(env, (db) =>
    db.query<{ id: string }>(
      "SELECT s.id FROM public.sites s WHERE s.tenant_id = $1 AND s.status = 'active' AND EXISTS (SELECT 1 FROM public.site_domains d WHERE d.tenant_id = s.tenant_id AND d.site_id = s.id AND d.state = 'active' AND 'website' = ANY (d.surfaces)) ORDER BY s.id LIMIT 1",
      [tenantId],
    ),
  );

  if (!rows[0]) {
    throw new Error("the organization has no website Site");
  }

  return rows[0].id;
}

interface SavedSender {
  tenantId: string;
  row: string | null;
}

export interface CoreMail {
  readonly senderKey: string;
  stub: () => MailStub;
  link: (
    to: string,
    count?: number,
  ) => Promise<{ link: string; path: string; subject: string }>;
}

export function coreMailFor(
  env: AuthMailEnv | null,
  tenantIds: () => readonly string[],
): CoreMail {
  const senderKey = `re_authmail_${randomBytes(12).toString("hex")}`;
  let stub: MailStub | null = null;
  let savedSenders: SavedSender[] = [];
  let savedHosts: string | null = null;

  test.beforeAll(async () => {
    if (!env) {
      return;
    }

    const runKey = process.env.AUTH_MAIL_RESEND_ENCRYPTION_KEY ?? "";
    expect(runKey, "run through bun run test:e2e:auth-mail").not.toBe("");
    stub = await mailStub(`http://localhost:${authMailMailPort()}`);
    await withOwner(env, async (db) => {
      const hosts = await db.query<{ rows: string }>(
        "SELECT coalesce(json_agg(h)::text, '[]') AS rows FROM private.core_surface_hosts h",
      );

      const firstHostRow = hosts.rows[0];

      if (!firstHostRow) {
        throw new Error("Expected a core_surface_hosts aggregate row.");
      }

      savedHosts = firstHostRow.rows;

      for (const [surface, port] of Object.entries(SURFACE_PORTS)) {
        await db.query(
          "INSERT INTO private.core_surface_hosts (surface, host) VALUES ($1, $2) ON CONFLICT (surface) DO UPDATE SET host = excluded.host",
          [surface, `localhost:${port}`],
        );
      }

      savedSenders = [];

      for (const tenantId of tenantIds()) {
        const { rows } = await db.query<{ row: string | null }>(
          "SELECT (SELECT row_to_json(s)::text FROM public.tenant_email_settings s WHERE s.tenant_id = $1) AS row",
          [tenantId],
        );

        const row = rows[0]?.row ?? null;
        savedSenders.push({ tenantId, row });
        const sealed = sealSenderKey(senderKey, runKey);
        await db.query(
          row
            ? "UPDATE public.tenant_email_settings SET is_connected = true, domain_authenticated = true, default_from_email = $2, default_from_name = $3, reply_to_email = NULL, resend_api_key_encrypted = $4 WHERE tenant_id = $1"
            : "INSERT INTO public.tenant_email_settings (tenant_id, is_connected, domain_authenticated, default_from_email, default_from_name, resend_api_key_encrypted) VALUES ($1, true, true, $2, $3, $4)",
          [tenantId, CORE_SENDER, CORE_SENDER_NAME, sealed],
        );
      }
    });
  });

  test.afterAll(async () => {
    await stub?.close();
    stub = null;

    if (!env) {
      return;
    }

    await withOwner(env, async (db) => {
      for (const { tenantId, row } of savedSenders) {
        await db.query(
          row
            ? "UPDATE public.tenant_email_settings AS s SET is_connected = saved.is_connected, domain_authenticated = saved.domain_authenticated, default_from_email = saved.default_from_email, default_from_name = saved.default_from_name, reply_to_email = saved.reply_to_email, resend_api_key_encrypted = saved.resend_api_key_encrypted FROM json_populate_record(NULL::public.tenant_email_settings, $2::json) AS saved WHERE s.tenant_id = $1"
            : "DELETE FROM public.tenant_email_settings WHERE tenant_id = $1",
          row ? [tenantId, row] : [tenantId],
        );
      }

      if (savedHosts !== null) {
        await db.query("DELETE FROM private.core_surface_hosts");
        await db.query(
          "INSERT INTO private.core_surface_hosts SELECT * FROM json_populate_recordset(NULL::private.core_surface_hosts, $1::json)",
          [savedHosts],
        );
      }
    });
  });

  const current = () => {
    if (!stub) {
      throw new Error("the organization's mail is not caught yet");
    }

    return stub;
  };

  return {
    senderKey,
    stub: current,
    async link(to, count = 1) {
      const mine = () =>
        current().sent.filter((sent) => sent.body.to[0] === to);

      await expect.poll(() => mine().length, { timeout: 120_000 }).toBe(count);
      expect(current().refused, "every mail request was well formed").toEqual(
        [],
      );
      const sent = mine()[count - 1];

      if (!sent) {
        throw new Error(`Expected mail #${count} for ${to}.`);
      }

      expect(sent.authorization).toBe(`Bearer ${senderKey}`);
      expect(sent.body.from).toBe(`${CORE_SENDER_NAME} <${CORE_SENDER}>`);
      const link = /open this link: (\S+)/.exec(sent.body.text)?.[1] ?? "";
      expect(sent.body.html).toContain(`href="${link}"`);
      const url = new URL(link);
      expect(url.pathname).toMatch(/\/auth\/link\/[A-Za-z0-9_-]{43}$/);
      expect(url.hash).toMatch(/^#v1\.[A-Za-z0-9_-]{43}$/);

      return { link, path: url.pathname, subject: sent.body.subject };
    },
  };
}

export async function pressCoreLink(
  page: Page,
  link: string,
  path: string,
): Promise<number> {
  await page.goto(link);
  await expect(page.getByRole("heading", { name: "Continue" })).toBeVisible();

  const answered = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === path,
  );

  await page.getByRole("button", { name: "Continue" }).click();

  return (await answered).status();
}
