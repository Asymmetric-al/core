import { randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  assert,
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { readColumn, readRows, readText } from "../../../fixtures/pg-results";

import { isLoopbackDatabaseUrl } from "../../../../packages/env/src/database-url.mjs";

const API = process.env.OPERATOR_MFA_API_URL ?? "";
const ANON = process.env.OPERATOR_MFA_ANON_KEY ?? "";
const SERVICE = process.env.OPERATOR_MFA_SERVICE_KEY ?? "";
const DB_URL = process.env.OPERATOR_MFA_DB_URL ?? "";
const READY = Boolean(API && ANON && SERVICE && DB_URL);

const REQUIRED =
  process.env.OPERATOR_MFA_REQUIRED === "1" ||
  process.env.GITHUB_JOB === "local-supabase";

const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex",
);

test.runIf(REQUIRED && !READY)(
  "requires local Supabase stack values for the Storage status proof (fails, never skips)",
  () => expect(READY).toBe(true),
);

type Reply = { status: number; body: Buffer; json: unknown };

async function call(url: string, init: RequestInit): Promise<Reply> {
  const response = await fetch(url, {
    ...init,
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });

  const body = Buffer.from(await response.arrayBuffer());

  try {
    const json: unknown = JSON.parse(body.toString("utf-8"));

    return { status: response.status, body, json };
  } catch {
    return { status: response.status, body, json: null };
  }
}

describe.skipIf(!READY)(
  "AL-2676: a donor's avatar folder through the migrated Storage API follows the organization's status",
  () => {
    const db = new Client({
      connectionString: DB_URL,
      connectionTimeoutMillis: 10_000,
      query_timeout: 15_000,
      statement_timeout: 15_000,
    });

    const password = `ta8-storage-${randomUUID()}`;
    const tenantId = randomUUID();

    const donor = {
      email: `ta8-storage-donor-${randomUUID()}@example.test`,
      id: "",
    };

    let token = "";
    let connected = false;
    const written: string[] = [];

    function headers(bearer: string, extra: Record<string, string> = {}) {
      return {
        apikey: bearer === SERVICE ? SERVICE : ANON,
        authorization: `Bearer ${bearer}`,
        ...extra,
      };
    }

    function folder() {
      return `avatars/${tenantId}/${donor.id}`;
    }

    function upload(path: string) {
      written.push(path);

      return call(`${API}/storage/v1/object/profiles/${path}`, {
        method: "POST",
        headers: headers(token, {
          "content-type": "image/png",
          "x-upsert": "false",
        }),
        body: PNG,
      });
    }

    function download(path: string) {
      return call(`${API}/storage/v1/object/authenticated/profiles/${path}`, {
        method: "GET",
        headers: headers(token),
      });
    }

    function remove(paths: string[], bearer = token) {
      return call(`${API}/storage/v1/object/profiles`, {
        method: "DELETE",
        headers: headers(bearer, { "content-type": "application/json" }),
        body: JSON.stringify({ prefixes: paths }),
      });
    }

    function setStatus(status: "active" | "suspended" | "closed") {
      return db.query("update public.tenants set status = $1 where id = $2", [
        status,
        tenantId,
      ]);
    }

    async function prepareDonorSession() {
      const host = new URL(API).hostname;

      if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) {
        throw new Error(`Expected loopback URL, got ${host}`);
      }

      if (!isLoopbackDatabaseUrl(DB_URL)) {
        throw new Error("DB_URL must point to a local database");
      }

      await db.connect();
      connected = true;
      await db.query(
        "insert into public.tenants (id, name, slug, status) values ($1, 'TA8 Storage Status Proof', $2, 'active')",
        [tenantId, `ta8-storage-${tenantId}`],
      );

      const created = await call(`${API}/auth/v1/admin/users`, {
        method: "POST",
        headers: headers(SERVICE, { "content-type": "application/json" }),
        body: JSON.stringify({
          email: donor.email,
          password,
          email_confirm: true,
        }),
      });

      expect(created.status, created.body.toString("utf-8")).toBe(200);
      donor.id = readText(readColumn(created.json, "id"));
      await db.query(
        "insert into authz.memberships (user_id, tenant_id, role, is_active) values ($1, $2, 'donor', true)",
        [donor.id, tenantId],
      );

      const session = await call(`${API}/auth/v1/token?grant_type=password`, {
        method: "POST",
        headers: headers(ANON, { "content-type": "application/json" }),
        body: JSON.stringify({ email: donor.email, password }),
      });

      expect(session.status, session.body.toString("utf-8")).toBe(200);
      token = readText(readColumn(session.json, "access_token"));
    }

    beforeAll(prepareDonorSession);

    afterAll(async () => {
      const errors: unknown[] = [];

      async function attempt(fn: () => Promise<void>) {
        try {
          await fn();
        } catch (error) {
          errors.push(error);
        }
      }

      if (written.length > 0) {
        await attempt(async () => {
          const removed = await remove(written, SERVICE);

          if (removed.status !== 200) {
            throw new Error(
              `removing proof objects returned ${removed.status}`,
            );
          }
        });
      }

      if (connected) {
        await attempt(async () => {
          if (donor.id) {
            await db.query("delete from authz.memberships where user_id = $1", [
              donor.id,
            ]);
          }

          await db.query("delete from public.tenants where id = $1", [
            tenantId,
          ]);
        });
      }

      if (donor.id) {
        await attempt(async () => {
          const removed = await call(`${API}/auth/v1/admin/users/${donor.id}`, {
            method: "DELETE",
            headers: headers(SERVICE),
          });

          if (removed.status !== 200) {
            throw new Error(`deleting proof login returned ${removed.status}`);
          }
        });
      }

      if (connected) {
        await attempt(() => db.end());
      }

      if (errors.length > 0) {
        throw new AggregateError(errors, "Storage status proof cleanup failed");
      }
    });

    it("lets a donor of an active organization upload, read and delete in its own avatar folder, with only the grants the migrations leave", async () => {
      const path = `${folder()}/active-${randomUUID()}.png`;
      const uploaded = await upload(path);
      expect(uploaded.status, uploaded.body.toString("utf-8")).toBe(200);
      const read = await download(path);
      expect(read.status, read.body.toString("utf-8")).toBe(200);
      expect(read.body.equals(PNG)).toBe(true);
      const removed = await remove([path]);
      expect(removed.status, removed.body.toString("utf-8")).toBe(200);
      assert(Array.isArray(removed.json));
      expect(readRows(removed.json).map((object) => object.name)).toEqual([
        path,
      ]);
      expect((await download(path)).status).not.toBe(200);
    });

    it.each(["suspended", "closed"] as const)(
      "refuses that donor's upload, read and delete once the organization is %s, and admits them again when it is active",
      async (status) => {
        const kept = `${folder()}/kept-${status}-${randomUUID()}.png`;
        expect((await upload(kept)).status).toBe(200);
        await setStatus(status);

        try {
          const refused = await upload(
            `${folder()}/${status}-${randomUUID()}.png`,
          );

          expect(refused.status, refused.body.toString("utf-8")).not.toBe(200);
          expect((await download(kept)).status).not.toBe(200);
          const removal = await remove([kept]);
          expect(removal.status, removal.body.toString("utf-8")).toBe(200);
          expect(removal.json).toEqual([]);
        } finally {
          await setStatus("active");
        }

        const read = await download(kept);
        expect(read.status, read.body.toString("utf-8")).toBe(200);
        expect(read.body.equals(PNG)).toBe(true);
      },
    );
  },
);
