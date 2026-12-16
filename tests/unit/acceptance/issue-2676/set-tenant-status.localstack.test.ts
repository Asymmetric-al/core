import { spawnSync } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import { isLoopbackDatabaseUrl } from "../../../../packages/env/src/database-url.mjs";

const API = process.env.OPERATOR_MFA_API_URL ?? "";
const ANON = process.env.OPERATOR_MFA_ANON_KEY ?? "";
const SERVICE = process.env.OPERATOR_MFA_SERVICE_KEY ?? "";
const DB_URL = process.env.OPERATOR_MFA_DB_URL ?? "";
const READY = Boolean(API && ANON && SERVICE && DB_URL);

const REQUIRED =
  process.env.OPERATOR_MFA_REQUIRED === "1" ||
  process.env.GITHUB_JOB === "local-supabase";

const OPS_HOST = "ops.asymmetric.al";

test.runIf(REQUIRED && !READY)(
  "requires local Supabase stack values for the operator status route proof",
  () => expect(READY).toBe(true),
);

function base32(secret: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;

  for (const char of secret.replace(/=+$/, "").toUpperCase()) {
    const index = alphabet.indexOf(char);

    if (index === -1) {
      throw new Error("the TOTP secret is not base32");
    }

    value = (value << 5) | index;
    bits += 5;

    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
      value &= (1 << bits) - 1;
    }
  }

  return Buffer.from(bytes);
}

function totp(secret: string, at = Date.now()): string {
  const step = Buffer.alloc(8);
  step.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const mac = createHmac("sha1", base32(secret)).update(step).digest();
  const offset = mac[mac.length - 1]! & 0x0f;

  const code =
    ((mac[offset]! & 0x7f) << 24) |
    (mac[offset + 1]! << 16) |
    (mac[offset + 2]! << 8) |
    mac[offset + 3]!;

  return String(code % 1_000_000).padStart(6, "0");
}

function claims(token: string): Record<string, unknown> {
  return JSON.parse(
    Buffer.from(token.split(".")[1]!, "base64url").toString("utf-8"),
  ) as Record<string, unknown>;
}

type Reply = { status: number; json: Record<string, unknown> | null };

async function call(url: string, init: RequestInit): Promise<Reply> {
  const response = await fetch(url, {
    ...init,
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });

  const text = await response.text();

  return {
    status: response.status,
    json: text ? (JSON.parse(text) as Record<string, unknown>) : null,
  };
}

type StatusRoute = (
  request: NextRequest,
  context: { params: Promise<Record<string, string>> },
) => Promise<Response>;

describe.skipIf(!READY)(
  "AL-2676 WP3a part 2b: the operator status route with a real second factor on local Supabase",
  () => {
    const db = new Client({
      connectionString: DB_URL,
      connectionTimeoutMillis: 10_000,
      query_timeout: 15_000,
      statement_timeout: 15_000,
    });

    const password = `ta8-status-${randomUUID()}`;
    const tenantId = randomUUID();

    const operator = {
      email: `ta8-status-op-${randomUUID()}@example.test`,
      id: "",
    };

    const outsider = {
      email: `ta8-status-outsider-${randomUUID()}@example.test`,
      id: "",
    };

    let setStatus: StatusRoute;
    let operatorAal1 = "";
    let connected = false;

    function auth(
      path: string,
      body: unknown,
      token?: string,
      service = false,
    ) {
      return call(`${API}/auth/v1${path}`, {
        method: "POST",
        headers: {
          apikey: service ? SERVICE : ANON,
          authorization: `Bearer ${service ? SERVICE : (token ?? ANON)}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });
    }

    async function createLogin(login: { email: string; id: string }) {
      const created = await auth(
        "/admin/users",
        { email: login.email, password, email_confirm: true },
        undefined,
        true,
      );

      expect(created.status, JSON.stringify(created.json)).toBe(200);
      login.id = String(created.json!.id);
    }

    async function signIn(email: string) {
      const session = await auth("/token?grant_type=password", {
        email,
        password,
      });

      expect(session.status, JSON.stringify(session.json)).toBe(200);

      return String(session.json!.access_token);
    }

    async function secondFactor(token: string) {
      const enrolled = await auth(
        "/factors",
        { factor_type: "totp", friendly_name: `ta8-${randomUUID()}` },
        token,
      );

      expect(enrolled.status, JSON.stringify(enrolled.json)).toBe(200);
      const factorId = String(enrolled.json!.id);
      const secret = String((enrolled.json!.totp as { secret: string }).secret);
      const challenge = await auth(`/factors/${factorId}/challenge`, {}, token);
      expect(challenge.status, JSON.stringify(challenge.json)).toBe(200);

      const verified = await auth(
        `/factors/${factorId}/verify`,
        { challenge_id: String(challenge.json!.id), code: totp(secret) },
        token,
      );

      expect(verified.status, JSON.stringify(verified.json)).toBe(200);

      return String(verified.json!.access_token);
    }

    async function post(token: string | null, host = OPS_HOST) {
      const response = await setStatus(
        new NextRequest(
          `https://${host}/api/operator/tenants/${tenantId}/status`,
          {
            method: "POST",
            headers: {
              host,
              "content-type": "application/json",
              ...(token ? { authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify({
              status: "suspended",
              reason: "Operator status route proof on the local stack",
            }),
          },
        ),
        { params: Promise.resolve({ tenantId }) },
      );

      const text = await response.text();

      return {
        status: response.status,
        json: text ? (JSON.parse(text) as Record<string, unknown>) : null,
      };
    }

    async function stored() {
      const { rows } = await db.query(
        `select t.status,
                (select count(*)::int from public.audit_logs a
                  where a.tenant_id = t.id and a.action = 'tenant_status_changed') as changes
           from public.tenants t where t.id = $1`,
        [tenantId],
      );

      return rows[0] as { status: string; changes: number };
    }

    async function prepareOperator() {
      for (const url of [API]) {
        const host = new URL(url).hostname;

        if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) {
          throw new Error(`Expected loopback URL, got ${host}`);
        }
      }

      if (!isLoopbackDatabaseUrl(DB_URL)) {
        throw new Error("DB_URL must point to a local database");
      }

      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", API);
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", ANON);
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", ANON);
      vi.stubEnv("OPERATIONS_NAMES", OPS_HOST);
      ({ POST: setStatus } =
        (await import("../../../../packages/api/src/operator/tenant-status")) as unknown as {
          POST: StatusRoute;
        });

      await db.connect();
      connected = true;
      await db.query(
        "insert into public.tenants (id, name, slug, status) values ($1, 'TA8 Status Route Proof', $2, 'active')",
        [tenantId, `ta8-status-${tenantId}`],
      );
      await createLogin(operator);
      await createLogin(outsider);

      const added = spawnSync(
        process.execPath,
        [
          "scripts/platform/operators.mjs",
          "add",
          "--user",
          operator.email,
          "--actor",
          "TA8 stack proof",
          "--reason",
          "Operator status route TOTP proof on local stack",
        ],
        {
          encoding: "utf-8",
          timeout: 60_000,
          env: { ...process.env, OPERATORS_DATABASE_URL: DB_URL },
        },
      );

      expect(added.status, added.stderr).toBe(0);
      operatorAal1 = await signIn(operator.email);
    }

    beforeAll(prepareOperator);

    afterAll(async () => {
      vi.unstubAllEnvs();
      const ids = [operator.id, outsider.id].filter(Boolean);
      const errors: unknown[] = [];

      async function attempt(fn: () => Promise<void>) {
        try {
          await fn();
        } catch (error) {
          errors.push(error);
        }
      }

      if (connected) {
        await attempt(async () => {
          await db.query(
            "delete from public.audit_logs where tenant_id = $1 or (resource_type = 'platform_operator' and resource_id = any($2::text[]))",
            [tenantId, ids],
          );
          await db.query("delete from public.tenants where id = $1", [
            tenantId,
          ]);

          if (ids.length > 0) {
            await db.query(
              "delete from authz.platform_operators where user_id = any($1::uuid[])",
              [ids],
            );
            await db.query(
              "delete from authz.memberships where user_id = any($1::uuid[])",
              [ids],
            );
          }
        });
      }

      for (const id of ids) {
        await attempt(async () => {
          const removed = await call(`${API}/auth/v1/admin/users/${id}`, {
            method: "DELETE",
            headers: { apikey: SERVICE, authorization: `Bearer ${SERVICE}` },
          });

          if (removed.status !== 200) {
            throw new Error(
              `deleting proof login ${id} returned ${removed.status}`,
            );
          }
        });
      }

      if (connected) {
        await attempt(() => db.end());
      }

      if (errors.length > 0) {
        throw new AggregateError(errors, "status route proof cleanup failed");
      }
    });

    it("refuses no session, the operator at aal1, and a non-operator at aal1 and aal2, changing nothing", async () => {
      const unchanged = { status: "active", changes: 0 };

      expect((await post(null)).status).toBe(401);
      await expect(stored()).resolves.toEqual(unchanged);

      expect(claims(operatorAal1).aal).toBe("aal1");
      const aal1 = await post(operatorAal1);
      expect(aal1.status, JSON.stringify(aal1.json)).toBe(403);
      expect(aal1.json).toMatchObject({ code: "FORBIDDEN" });
      await expect(stored()).resolves.toEqual(unchanged);

      const outsiderAal1 = await signIn(outsider.email);
      const outsiderAal2 = await secondFactor(outsiderAal1);
      expect(claims(outsiderAal2).aal).toBe("aal2");

      for (const token of [outsiderAal1, outsiderAal2]) {
        const refused = await post(token);
        expect(refused.status, JSON.stringify(refused.json)).toBe(403);
        expect(refused.json).toMatchObject({ code: "FORBIDDEN" });
        await expect(stored()).resolves.toEqual(unchanged);
      }
    });

    it("suspends the organization for the operator after the TOTP challenge, only on the operations name, with one audit row", async () => {
      const operatorAal2 = await secondFactor(operatorAal1);
      expect(claims(operatorAal2).aal).toBe("aal2");

      expect((await post(operatorAal2, "admin.asymmetric.al")).status).toBe(
        404,
      );
      await expect(stored()).resolves.toEqual({ status: "active", changes: 0 });

      const changed = await post(operatorAal2);
      expect(changed.status, JSON.stringify(changed.json)).toBe(200);
      expect(changed.json).toMatchObject({
        tenantId,
        previousStatus: "active",
        status: "suspended",
        changed: true,
      });
      await expect(stored()).resolves.toEqual({
        status: "suspended",
        changes: 1,
      });
    });
  },
);
