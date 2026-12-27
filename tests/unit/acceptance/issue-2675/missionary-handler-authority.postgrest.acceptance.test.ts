import { z } from "zod";
import { readRow, readText } from "../issue-2681/postgres-result";
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { assert, afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { exerciseMovedDonorPatch } from "../../../fixtures/missionary-task-patch";
import * as tasks from "../../../../packages/api/src/missionary-portal/tasks";
import * as portal from "../../../../packages/api/src/missionary-portal";
import * as donors from "../../../../packages/api/src/missionary-portal/donors";
import * as follower from "../../../../packages/api/src/follower-requests/request";
import * as task from "../../../../packages/api/src/missionary-portal/task";
import * as followers from "../../../../packages/api/src/follower-requests";
import * as directory from "../../../../packages/api/src/missionaries";
import * as profile from "../../../../packages/api/src/profile";
import { POST_ACTIVITY } from "../../../../packages/api/src/missionary-portal/donor";

import type { Database } from "@asym/database/types";

const url = process.env.MISSIONARY_IT_SUPABASE_URL;
const anon = process.env.MISSIONARY_IT_ANON_KEY;
const key = process.env.MISSIONARY_IT_SERVICE_ROLE_KEY;
const database = process.env.MISSIONARY_IT_ADMIN_DATABASE_URL;
const configured = Boolean(url || anon || key || database);
let person = "";
const tokens = new Map<string, string>();

const organization = () => ({
  tenant: randomUUID(),
  assignment: randomUUID(),
  wrong: randomUUID(),
  missionary: randomUUID(),
  donor: randomUUID(),
  task: randomUUID(),
  follower: randomUUID(),
});

function fixtureId(value: string): value is ReturnType<typeof randomUUID> {
  return z.guid().safeParse(value).success;
}

const firstOrg = organization();
const orgs = [firstOrg, organization()];
let selected = firstOrg;
let caller = "";
let role: "donor" | "missionary" = "missionary";
let client: ReturnType<typeof createClient<Database>>;

function request(method: string, path: string, body?: unknown) {
  // Changed by AL-2677 (G1 + Wave 2A): typed JSON body (415 otherwise) and the
  // caller's Supabase bearer session for Wave 2A handlers; assertions unchanged.
  const token = tokens.get(caller);

  const headers = new Headers({
    "idempotency-key": randomUUID(),
    "x-asym-role-class": role,
    "x-asym-name-tenant": selected.tenant,
    "x-asym-name-generation": "1",
    "x-asym-scope-generation": "1",
    "x-asym-tenant": selected.tenant,
    "x-asym-assignment":
      role === "missionary" ? selected.assignment : selected.wrong,
    "sec-fetch-site": "same-origin",
  });

  if (token) {
    headers.set("authorization", `Bearer ${token}`);
  }

  const hasBody = Boolean(body);

  if (hasBody) {
    headers.set("content-type", "application/json");
  }

  const init = hasBody
    ? { method, headers, body: JSON.stringify(body) }
    : { method, headers };

  return new NextRequest(`http://localhost${path}`, init);
}

const missionaryProfile = z.looseObject({
  missionary: z.looseObject({ id: z.string() }),
});

async function json(response: Response, status: number) {
  const body: unknown = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);

  return z.looseObject({}).parse(body);
}

describe.skipIf(!configured)(
  "missionary handlers through PostgREST with image privileges (D-18, AL-2678: each fixture missionary names a Party, removed with its tenant)",
  () => {
    let db: Client;
    let installed = false;

    const publicEnv = {
      url: process.env.NEXT_PUBLIC_SUPABASE_URL,
      key: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    };

    async function versionOf(taskId: string) {
      const { rows } = await db.query(
        "select row_version from public.missionary_tasks where id = $1",
        [taskId],
      );

      return z.object({ row_version: z.number() }).parse(rows[0]).row_version;
    }

    async function createAuthUser(): Promise<{ id: string; token: string }> {
      const credentials = {
        email: `mha-${randomUUID()}@example.test`,
        password: randomUUID(),
      };

      const created = await fetch(`${url}/auth/v1/admin/users`, {
        method: "POST",
        headers: {
          apikey: readText(key),
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ...credentials, email_confirm: true }),
      });

      expect(created.ok, `Auth user create: ${created.status}`).toBe(true);
      const { id } = z.object({ id: z.string() }).parse(await created.json());

      const signedIn = await fetch(`${url}/auth/v1/token?grant_type=password`, {
        method: "POST",
        headers: {
          apikey: readText(anon),
          "Content-Type": "application/json",
        },
        body: JSON.stringify(credentials),
      });

      expect(signedIn.ok, `Auth sign-in: ${signedIn.status}`).toBe(true);

      const { access_token: token } = z
        .object({ access_token: z.string() })
        .parse(await signedIn.json());

      tokens.set(id, token);

      return { id, token };
    }

    beforeAll(async () => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");

      if (!url || !anon || !key || !database) {
        throw new Error(
          "Set all four MISSIONARY_IT settings for the disposable local stack",
        );
      }

      for (const addr of [url, database]) {
        if (
          !["localhost", "127.0.0.1", "[::1]"].includes(new URL(addr).hostname)
        ) {
          throw new Error("Only a local disposable stack is supported");
        }
      }

      process.env.NEXT_PUBLIC_SUPABASE_URL = url;
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = anon;
      const primary = await createAuthUser();
      person = primary.id;
      caller = person;
      db = new Client({ connectionString: database });
      await db.connect();
      client = createClient<Database>(url, key, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      await db.query("begin");

      try {
        for (const org of orgs) {
          await db.query(
            "insert into public.tenants(id,name,slug) values ($1::uuid,'WP2H',$1::uuid::text)",
            [org.tenant],
          );
        }

        for (const org of orgs) {
          await db.query(
            "insert into authz.memberships(id,tenant_id,user_id,role) values ($1,$2,$3,'missionary'),($4,$2,$3,'donor')",
            [org.assignment, org.tenant, person, org.wrong],
          );
          await db.query(
            "with entity as (insert into public.legal_entities(id,tenant_id,name,country_code,currency,legal_name) values ($2,$2,'Fixture','US','usd','Fixture') returning id), party as (insert into public.parties(id,tenant_id,display_name) values ($1,$2,'Fixture') returning id) insert into public.missionaries(id,tenant_id,profile_id,legal_entity_id,party_id) select $1,$2,$3,entity.id,party.id from entity, party",
            [org.missionary, org.tenant, person],
          );
          await db.query(
            "insert into public.account_links(tenant_id,user_id,party_id,linked_via) values ($2,$3,$1,'invitation')",
            [org.missionary, org.tenant, person],
          );
          await db.query(
            "insert into public.donors(id,tenant_id,party_id,missionary_id,ministry_assignment_id,name,giving_preferences) values($1,$2,public.donor_party_for_insert($2,null,$4,null),$3,$6,$4,$5)",
            [
              org.donor,
              org.tenant,
              person,
              org.donor,
              { defaultAnonymousToRecipient: false },
              org.missionary,
            ],
          );
          await db.query(
            "insert into public.missionary_tasks(id,missionary_id,ministry_assignment_id,donor_id,title,tenant_id) values ($1,$2,$5,$3,'original',$4)",
            [org.task, person, org.donor, org.tenant, org.missionary],
          );
          await db.query(
            "insert into public.follower_requests(id,missionary_id,ministry_assignment_id,donor_id,tenant_id) values ($1,$2,$5,$3,$4)",
            [org.follower, person, org.donor, org.tenant, org.missionary],
          );
        }

        await db.query("commit");
        installed = true;
      } catch (error) {
        await db.query("rollback");
        throw error;
      }
    });

    afterAll(async () => {
      if (db === undefined) {
        return;
      }

      try {
        if (installed) {
          await db.query("begin");

          for (const table of [
            "donor_activities",
            "follower_requests",
            "missionary_tasks",
          ]) {
            await db.query(
              `delete from public.${table} where donor_id=any($1::uuid[])`,
              [orgs.map((org) => org.donor)],
            );
          }

          await db.query("delete from public.donors where id=any($1::uuid[])", [
            orgs.map((org) => org.donor),
          ]);
          await db.query(
            "delete from public.account_links where tenant_id=any($1::uuid[])",
            [orgs.map((org) => org.tenant)],
          );
          await db.query(
            "delete from authz.memberships where tenant_id=any($1::uuid[])",
            [orgs.map((org) => org.tenant)],
          );
          await db.query("delete from auth.users where id=$1", [person]);

          for (const table of [
            "crm_command_logs",
            "missionaries",
            "parties",
            "legal_entities",
          ]) {
            await db.query(
              `delete from public.${table} where tenant_id=any($1::uuid[])`,
              [orgs.map((org) => org.tenant)],
            );
          }

          await db.query(
            "delete from public.tenants where id=any($1::uuid[])",
            [orgs.map((org) => org.tenant)],
          );
          await db.query("commit");
        }
      } finally {
        vi.unstubAllEnvs();

        if (publicEnv.url === undefined) {
          delete process.env.NEXT_PUBLIC_SUPABASE_URL;
        } else {
          process.env.NEXT_PUBLIC_SUPABASE_URL = publicEnv.url;
        }

        if (publicEnv.key === undefined) {
          delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
        } else {
          process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = publicEnv.key;
        }

        await db.end();
      }
    });

    it.each([false, true])(
      "PATCH preserves the masked donor link (other tenant: %s)",
      async (elsewhere) => {
        const previous = selected;
        const movedUser = await createAuthUser();

        try {
          role = "missionary";
          await exerciseMovedDonorPatch(
            db,
            elsewhere,
            "http",
            async (scope, patch) => {
              caller = scope.person;
              const { tenant, assignment, task: taskId } = scope;

              if (
                !fixtureId(tenant) ||
                !fixtureId(assignment) ||
                !fixtureId(taskId)
              ) {
                throw new TypeError("Expected UUIDs for the moved donor task");
              }

              selected = {
                ...previous,
                ...scope,
                tenant,
                assignment,
                task: taskId,
              };

              const body = await json(
                await task.PATCH(
                  request("PATCH", `/api/missionary/tasks/${scope.task}`, {
                    ...patch,
                    expectedVersion: await versionOf(scope.task),
                  }),
                  { params: Promise.resolve({ taskId: scope.task }) },
                ),
                200,
              );

              const moved = z
                .looseObject({
                  donor: z.looseObject({ id: z.string() }).nullish(),
                  donor_id: z.string().nullable(),
                  title: z.string(),
                })
                .parse(body.task);

              expect(moved.donor?.id ?? null).toBe(moved.donor_id);

              return moved;
            },
            movedUser.id,
          );
        } finally {
          selected = previous;
          caller = person;
          tokens.delete(movedUser.id);
          await db.query("delete from auth.users where id = $1", [
            movedUser.id,
          ]);
        }
      },
    );

    it("keeps the task but not its former donor after reassignment within the tenant (D-18, AL-2678 WP5-Expand: the new owner reaches its worker through its account link, not missionaries.profile_id)", async () => {
      const org = firstOrg;
      selected = org;
      role = "missionary";
      const newOwner = randomUUID();
      const newParty = randomUUID();
      await db.query("insert into auth.users(id) values ($1)", [newOwner]);

      try {
        const newWorker = await db.query<{ id: string }>(
          "with party as (insert into public.parties(id,tenant_id,display_name) values ($2,$1,'Fixture') returning id) insert into public.missionaries(tenant_id,legal_entity_id,party_id) select $1,$1,id from party returning id",
          [org.tenant, newParty],
        );

        await db.query(
          "insert into public.account_links(tenant_id,user_id,party_id,linked_via) values ($1,$2,$3,'invitation')",
          [org.tenant, newOwner, newParty],
        );
        await db.query(
          "update public.donors set missionary_id=$2,ministry_assignment_id=$3 where id=$1",
          [org.donor, newOwner, readRow(newWorker.rows[0]).id],
        );
        const path = "/api/missionary/tasks";
        expect(
          (await json(await tasks.GET(request("GET", path)), 200)).tasks,
        ).toMatchObject([{ id: org.task, donor: null }]);
        expect(
          (
            await json(
              await tasks.GET(request("GET", `${path}?donorId=${org.donor}`)),
              200,
            )
          ).tasks,
        ).toEqual([]);
        expect(
          (
            await json(
              await task.PATCH(
                request("PATCH", `${path}/${org.task}`, {
                  title: "retained",
                  expectedVersion: await versionOf(org.task),
                }),
                { params: Promise.resolve({ taskId: org.task }) },
              ),
              200,
            )
          ).task,
        ).toMatchObject({ id: org.task, title: "retained", donor: null });
      } finally {
        await db.query(
          "update public.donors set missionary_id=$2,ministry_assignment_id=$3 where id=$1",
          [org.donor, person, org.missionary],
        );
        await db.query(
          "delete from public.account_links where tenant_id=$1 and user_id=$2",
          [org.tenant, newOwner],
        );
        await db.query(
          "delete from public.missionaries where tenant_id=$1 and party_id=$2",
          [org.tenant, newParty],
        );
        await db.query("delete from public.parties where id=$1", [newParty]);
        await db.query("delete from auth.users where id=$1", [newOwner]);
      }
    });

    it.each(orgs)(
      "returns only the selected organization's rows ($tenant)",
      async (org) => {
        selected = org;
        role = "missionary";

        const listed = await json(
          await tasks.GET(
            request("GET", `/api/missionary/tasks?donorId=${org.donor}`),
          ),
          200,
        );

        expect(listed.tasks).toMatchObject([
          { id: org.task, donor: { id: org.donor, name: org.donor } },
        ]);
        const foreign = orgs.find((other) => other.tenant !== org.tenant);
        assert.isDefined(foreign);
        expect(
          (
            await json(
              await tasks.GET(
                request(
                  "GET",
                  `/api/missionary/tasks?donorId=${foreign.donor}`,
                ),
              ),
              200,
            )
          ).tasks,
        ).toEqual([]);

        const args = {
          p_profile_id: person,
          p_tenant_id: org.tenant,
          p_assignment_id: org.assignment,
        };

        const one = await client
          .rpc("missionary_owned_tasks", args)
          .select("id")
          .eq("id", org.task)
          .single();

        expect(one.error).toBeNull();
        expect(one.data).toEqual({ id: org.task });
        const params = { params: Promise.resolve({ taskId: org.task }) };
        expect(
          (
            await json(
              await task.PATCH(
                request("PATCH", `/api/missionary/tasks/${org.task}`, {
                  title: "edited",
                  expectedVersion: await versionOf(org.task),
                }),
                params,
              ),
              200,
            )
          ).task,
        ).toMatchObject({ id: org.task, title: "edited" });
        expect(
          (
            await json(
              await followers.GET(request("GET", "/api/follower-requests")),
              200,
            )
          ).requests,
        ).toMatchObject([{ id: org.follower, name: org.donor }]);
        expect(
          (
            await json(
              await directory.GET(
                request("GET", "/api/missionaries?limit=1&offset=0"),
              ),
              200,
            )
          ).missionaries,
        ).toMatchObject([{ id: org.missionary, profile: { id: person } }]);
        expect(
          missionaryProfile.parse(
            (await json(await profile.GET(request("GET", "/api/profile")), 200))
              .profile,
          ).missionary.id,
        ).toBe(org.missionary);
        expect(
          missionaryProfile.parse(
            (
              await json(
                await profile.PATCH(
                  request("PATCH", "/api/profile", { location: org.tenant }),
                ),
                200,
              )
            ).profile,
          ).missionary,
        ).toMatchObject({ id: org.missionary, location: org.tenant });

        const activity = () =>
          POST_ACTIVITY(
            request("POST", `/api/missionary/donors/${org.donor}/activities`, {
              note: "called",
              activityType: "note",
            }),
            { params: Promise.resolve({ donorId: org.donor }) },
          );

        const activityTitle: unknown = expect.any(String);
        await json(await activity(), 201);
        expect(
          (
            await json(
              await donors.GET(request("GET", "/api/missionary/donors")),
              200,
            )
          ).donors,
        ).toMatchObject([
          { id: org.donor, activities: [{ title: activityTitle }] },
        ]);
        expect(
          (
            await json(
              await portal.GET(request("GET", "/api/missionary/portal")),
              200,
            )
          ).portal,
        ).toMatchObject({
          profile: { id: person },
          publicPage: { missionaryId: org.missionary },
        });
        const taskPath = "/api/missionary/tasks";

        const created = z.looseObject({ id: z.string() }).parse(
          (
            await json(
              await tasks.POST(
                request("POST", taskPath, {
                  title: "Call",
                  donor_id: org.donor,
                }),
              ),
              201,
            )
          ).task,
        );

        expect(created).toMatchObject({
          title: "Call",
          donor: { id: org.donor },
        });
        const wrongArgs = { ...args, p_assignment_id: org.wrong };

        for (const [fn, extra] of [
          [
            "missionary_task_write",
            { p_operation: "delete", p_id: created.id, p_patch: {} },
          ],
          ["missionary_follower_requests", {}],
          [
            "missionary_follower_request_write",
            {
              p_operation: "delete",
              p_id: org.follower,
              p_status: null,
              p_access_level: null,
            },
          ],
          ["missionary_own_record", {}],
          ["missionary_own_record_write", { p_patch: { bio: "wrong" } }],
          ["missionary_directory", {}],
          ["missionary_activities", { p_donor_ids: [org.donor] }],
          [
            "missionary_activity_create",
            {
              p_donor_id: org.donor,
              p_type: "note",
              p_title: "wrong",
              p_note: "wrong",
              p_date: new Date().toISOString(),
            },
          ],
        ] as const) {
          const result = await client
            .rpc(fn, { ...wrongArgs, ...extra })
            .select("id");

          expect(result.error, fn).toBeNull();
          expect(result.data, fn).toEqual([]);
        }

        await expect(
          json(
            await task.DELETE(
              request("DELETE", `${taskPath}/${created.id}`, {
                expectedVersion: 1,
              }),
              {
                params: Promise.resolve({ taskId: created.id }),
              },
            ),
            200,
          ),
        ).resolves.toEqual({ success: true });
        const followerPath = `/api/follower-requests/${org.follower}`;

        const followerParams = {
          params: Promise.resolve({ requestId: org.follower }),
        };

        expect(
          (
            await json(
              await follower.PATCH(
                request("PATCH", followerPath, {
                  status: "approved",
                  access_level: "comment",
                }),
                followerParams,
              ),
              200,
            )
          ).request,
        ).toMatchObject({
          id: org.follower,
          status: "approved",
          access_level: "comment",
          donor: { id: org.donor, name: org.donor },
        });
        await expect(
          json(
            await follower.DELETE(
              request("DELETE", followerPath),
              followerParams,
            ),
            200,
          ),
        ).resolves.toEqual({ success: true });
        role = "donor";

        const wrong = await client
          .rpc("missionary_owned_tasks", {
            ...args,
            p_assignment_id: org.wrong,
          })
          .select("id")
          .eq("id", org.task)
          .single();

        expect(wrong.error?.code).toBe("PGRST116");
        await json(
          await tasks.GET(
            request("GET", `/api/missionary/tasks?donorId=${org.donor}`),
          ),
          403,
        );
        await json(
          await task.PATCH(
            request("PATCH", `/api/missionary/tasks/${org.task}`, {
              title: "wrong",
              expectedVersion: 1,
            }),
            params,
          ),
          403,
        );
        await json(
          await followers.GET(request("GET", "/api/follower-requests")),
          403,
        );
        await json(
          await directory.GET(
            request("GET", "/api/missionaries?limit=1&offset=0"),
          ),
          403,
        );
        expect(
          (await json(await profile.GET(request("GET", "/api/profile")), 200))
            .profile,
        ).not.toHaveProperty("missionary");
        await json(
          await profile.PATCH(
            request("PATCH", "/api/profile", { bio: "wrong" }),
          ),
          403,
        );
        await json(await activity(), 403);
      },
    );
  },
);
