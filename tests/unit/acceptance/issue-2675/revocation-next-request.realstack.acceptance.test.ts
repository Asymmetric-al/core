import type { Outcome } from "./harness";
import {
  readInteger,
  readRow,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import { fixtureSessionId } from "../shared/provider-session";
import { createServerClient } from "@supabase/ssr";
import type { Database } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB, fixtureIds, fixtureSql } from "./harness";
import { createSupabaseAuthStrategy } from "../../../../apps/admin/src/cms/auth/supabase-strategy";
import {
  WEB_STUDIO_REFUSAL_HEADER,
  readWebStudioRefusal,
  webStudioRefusalAfterError,
} from "../../../../apps/admin/src/cms/auth/web-studio-refusal";
import { resolveActiveAssignment } from "../../../../packages/auth/principal/assignment";
import { createRpcAssignmentReader } from "../../../../packages/auth/principal/reader";
import {
  WEB_STUDIO_TENANT_COOKIE,
  readWebStudioCookie,
  signWebStudioSelection,
} from "../../../../packages/auth/web-studio";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const SECRET = "realstack-revocation-cookie-secret";

describe.skipIf(!ADMIN_URL)(
  "AL-2675 WP2c rest: a membership revoked with revoke_membership is refused at the next request (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let id: Record<string, string> = {};

    const unexpected: string[] = [];

    beforeAll(async () => {
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "example-anon-key");
      vi.stubEnv("E2E_AUTH_BYPASS", "");
      await db.connect();
    });

    afterAll(async () => {
      vi.unstubAllEnvs();
      await db.end();

      if (unexpected.length > 0) {
        throw new Error(
          `Unexpected Web Studio requests: ${unexpected.join(", ")}`,
        );
      }
    });

    async function tx(fn: () => Promise<void>) {
      id = fixtureIds();
      await db.query("begin");

      try {
        await db.query(fixtureSql(id));
        await db.query(
          "insert into public.crm_notes (tenant_id, title, body, visibility) values ($1, 'Revocation fixture', 'A note staff of A may read', 'standard')",
          [id.TA],
        );
        await fn();
      } finally {
        await db.query("rollback");
      }
    }

    async function call(
      who: string,
      sql: string,
      headers?: Record<string, string>,
    ): Promise<Outcome> {
      await db.query("savepoint call");

      try {
        const sessionId = await fixtureSessionId(
          db,
          "authenticated",
          id[who],
          headers?.["x-asym-tenant"],
        );

        await db.query("set local role authenticated");
        await db.query(
          `select set_config('request.jwt.claims', $1, true),
                  set_config('request.jwt.claim.sub', '', true),
                  set_config('request.headers', $2, true)`,
          [
            JSON.stringify({
              session_id: sessionId,
              sub: id[who],
              role: "authenticated",
              aal: "aal1",
            }),
            headers ? JSON.stringify(headers) : "",
          ],
        );
        const r = await db.query(sql);
        await db.query("reset role");
        await db.query(
          `select set_config('request.jwt.claims', '', true), set_config('request.headers', '', true),
                  set_config('app.current_tenant_id', '', true)`,
        );
        await db.query("release savepoint call");

        return { rows: readRows(r.rows), code: null, message: "" };
      } catch (error) {
        await db.query("rollback to savepoint call");
        const err = readRow(error);

        return {
          rows: [],
          code: readText(err.code ?? "?"),
          message: readText(err.message ?? ""),
        };
      }
    }

    const readerFor = (who: string) =>
      createRpcAssignmentReader({
        rpc: async (fn: string) => {
          if (fn !== "current_user_assignments") {
            throw new Error(fn);
          }

          const out = await call(
            who,
            "select a.*, to_json(a.updated_at) #>> '{}' as updated_at from public.current_user_assignments() a",
          );

          return out.code
            ? { data: null, error: { code: out.code, message: out.message } }
            : { data: out.rows, error: null };
        },
      });

    async function missionControl(who: string, row: string) {
      const named = await resolveActiveAssignment(
        {
          userId: readText(id[who]),
          roleClass: "staff",
          proposedAssignmentId: readText(id[row]),
          expectedTenantId: readText(id.TA),
        },
        readerFor(who),
      );

      const unnamed = await resolveActiveAssignment(
        {
          userId: readText(id[who]),
          roleClass: "staff",
          expectedTenantId: readText(id.TA),
        },
        readerFor(who),
      );

      return [
        named.ok ? "admitted" : named.reason,
        unnamed.ok ? "admitted" : unnamed.reason,
      ];
    }

    async function notes(who: string, row: string) {
      const counts: number[] = [];

      const scopes: (Record<string, string> | undefined)[] = [
        {
          "x-asym-tenant": readText(id.TA),
          "x-asym-assignment": readText(id[row]),
        },
        { "x-asym-tenant": readText(id.TA) },
        undefined,
      ];

      for (const headers of scopes) {
        const out = await call(
          who,
          "select count(*)::int as n from public.crm_notes",
          headers,
        );

        expect(out.code, out.message).toBeNull();
        counts.push(readInteger(readRow(out.rows[0]).n));
      }

      return counts;
    }

    async function webStudio(who: string, row: string) {
      const strategy = createSupabaseAuthStrategy({
        createSupabaseClient: (url, key, options) =>
          createServerClient<Database>(url, key, {
            ...options,
            global: {
              headers: { Authorization: "Bearer web-studio-session" },
              async fetch(input, init) {
                const request = new Request(input, init);
                const { origin, pathname } = new URL(request.url);

                if (
                  origin === "https://example.supabase.co" &&
                  request.headers.get("authorization") ===
                    "Bearer web-studio-session"
                ) {
                  if (
                    request.method === "GET" &&
                    pathname === "/auth/v1/user"
                  ) {
                    return Response.json({
                      id: id[who],
                      email: `${who}@example.org`,
                    });
                  }

                  if (
                    request.method === "POST" &&
                    pathname === "/rest/v1/rpc/current_user_assignments"
                  ) {
                    return Response.json(
                      await readerFor(who).listActiveAssignments(),
                    );
                  }
                }

                unexpected.push(`${request.method} ${pathname}`);
                throw new Error("Unexpected Web Studio request");
              },
            },
          }),
        readWebStudioCookie: (value: string | null) =>
          readWebStudioCookie(value, SECRET),
      });

      const store = new Map<string, { collection?: string; id?: number }>();

      const payload = {
        find: async (options: {
          collection: string;
          where?: Record<string, { equals?: unknown }>;
        }) => {
          const [filter] = Object.entries(options.where ?? {});

          if (!filter) {
            throw new TypeError("Expected a principal link filter");
          }

          const [field, condition] = filter;

          return {
            docs: [...store.values()].filter(
              (doc) =>
                doc.collection === options.collection &&
                readRow(doc)[field] === condition?.equals,
            ),
          };
        },
        create: async (options: { collection: string; data: object }) => {
          const doc = {
            id: store.size + 1,
            collection: options.collection,
            ...options.data,
          };

          store.set(`${options.collection}:${doc.id}`, doc);

          return doc;
        },
        update: async (options: {
          collection: string;
          id: string | number;
          data: object;
        }) => {
          const key = `${options.collection}:${options.id}`;
          const doc = { ...store.get(key), ...options.data };
          store.set(key, doc);

          return doc;
        },
      };

      const cookie = await signWebStudioSelection(
        { tenantId: readText(id.TA), assignmentId: readText(id[row]) },
        SECRET,
      );

      type StudioRequest = NonNullable<
        Parameters<typeof readWebStudioRefusal>[0]
      > & {
        method: "GET";
        responseHeaders?: Headers;
      };

      const req: StudioRequest = { method: "GET", context: {} };

      const { user } = await strategy.authenticate({
        headers: new Headers({
          cookie: `sb=1; ${WEB_STUDIO_TENANT_COOKIE}=${cookie}`,
        }),
        payload,
        req,
      } as never);

      if (user) {
        return { admitted: true };
      }

      const forbidden = Object.assign(new Error("Forbidden"), {
        name: "Forbidden",
      });

      const answer = webStudioRefusalAfterError({
        error: forbidden,
        req,
        context: req.context,
      } as never);

      return {
        admitted: false,
        refusal: readWebStudioRefusal(req),
        status: answer && "status" in answer ? answer.status : undefined,
        header: req.responseHeaders?.get(WEB_STUDIO_REFUSAL_HEADER) ?? null,
        location: req.responseHeaders?.get("location") ?? null,
        body: answer && "response" in answer ? answer.response : undefined,
      };
    }

    it("an administrator revokes a staff row with revoke_membership; at the next request Mission Control, the Data API and Web Studio all refuse", () =>
      tx(async () => {
        await expect(missionControl("UDEV", "mDev")).resolves.toEqual([
          "admitted",
          "admitted",
        ]);
        await expect(notes("UDEV", "mDev")).resolves.toEqual([1, 1, 0]);
        await expect(webStudio("UDEV", "mDev")).resolves.toEqual({
          admitted: true,
        });

        const revoked = await call(
          "UADM",
          `select public.revoke_membership('${id.TA}', '${id.mDev}', 'Left the organization') as r`,
          {
            "x-asym-tenant": readText(id.TA),
            "x-asym-assignment": readText(id.mAdm),
          },
        );

        expect([revoked.code, revoked.message]).toEqual([null, ""]);
        expect(readRow(revoked.rows[0]).r).toMatchObject({
          changed: true,
          membership_id: id.mDev,
        });

        await expect(missionControl("UDEV", "mDev")).resolves.toEqual([
          "not_owned_or_inactive",
          "no_assignment",
        ]);
        await expect(notes("UDEV", "mDev")).resolves.toEqual([0, 0, 0]);

        const message: unknown = expect.stringMatching(
          /Choose the organization/,
        );

        const refusalBody: unknown = expect.objectContaining({ message });
        await expect(webStudio("UDEV", "mDev")).resolves.toEqual({
          admitted: false,
          refusal: "no_selection",
          status: 403,
          header: "no_selection",
          location: null,
          body: refusalBody,
        });

        await expect(notes("UFC", "mFin")).resolves.toEqual([1, 0, 0]);
        await expect(notes("UADM", "mAdm")).resolves.toEqual([1, 1, 0]);
      }));
  },
);
