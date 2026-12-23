import { readInteger, readText } from "../../../fixtures/pg-results";
import { admitPublicRequest } from "@asym/auth/release-admission";
import { rpcArgs } from "@asym/database/types";
import type { Database } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  anon,
  database,
  publishable,
  required,
  url,
} from "../issue-2678/identity-keys.postgrest-fixture";
import {
  ADMISSION_TABLES,
  admissionIds,
  seedAdmission,
} from "./public-admission-fixture";

import type { Seeded } from "./public-admission-fixture";

const CLEANUP = [
  "site_release_heads",
  "site_releases",
  "publish_intents",
  "funds",
  "missionaries",
  "parties",
  "site_domains",
  "sites",
  "legal_entities",
] as const;

describe.skipIf(!required && !(url && anon && database))(
  "AL-2680 WP7 4c: admission through the data API, as anyone may call it",
  () => {
    const id = admissionIds();
    const tenants = [id.TA, id.TS, id.TB];
    let db: Client | undefined;
    let seeded: Seeded;
    let hostAGeneration: number;
    let hostA3Generation: number;

    beforeAll(async () => {
      if (
        !url ||
        !database ||
        ![url, database].every((value) =>
          ["localhost", "127.0.0.1", "[::1]"].includes(new URL(value).hostname),
        )
      ) {
        throw new Error("A disposable local Supabase stack is required");
      }

      db = new Client({ connectionString: database });
      await db.connect();
      await db.query("begin");

      try {
        seeded = await seedAdmission(db, id);

        const { rows } = await db.query<{ host: string; generation: string }>(
          "select host, generation::text from public.site_domains where host = any($1::text[])",
          [[id.hosts.a, id.hosts.a3]],
        );

        const byHost = new Map(
          rows.map((row) => [row.host, Number(row.generation)]),
        );

        hostAGeneration = readInteger(byHost.get(id.hosts.a));
        hostA3Generation = readInteger(byHost.get(id.hosts.a3));
        await db.query("commit");
      } catch (error) {
        await db.query("rollback");
        throw error;
      }
    });

    afterAll(async () => {
      if (!db) {
        return;
      }

      try {
        await db.query("begin");

        for (const table of CLEANUP) {
          await db.query(
            `delete from public.${table} where tenant_id = any($1::uuid[])`,
            [tenants],
          );
        }

        await db.query(
          "delete from public.tenants where id = any($1::uuid[])",
          [tenants],
        );
        await db.query("delete from auth.users where id = $1", [id.user]);
        await db.query("commit");
      } catch (error) {
        await db.query("rollback");
        throw error;
      } finally {
        await db.end();
      }
    });

    it("the stack reports a publishable key", () => {
      expect(publishable).toMatch(/^sb_publishable_/);
    });

    describe.each([
      ["the publishable key", () => publishable],
      ["the legacy anon key", () => anon],
    ] as const)("with %s", (_name, key) => {
      const client = () =>
        createClient<Database>(readText(url), readText(key()), {
          auth: { persistSession: false, autoRefreshToken: false },
        });

      const admit = (host: string | null, path: string | null) =>
        client().rpc(
          "admit_public_request",
          rpcArgs("admit_public_request", { p_host: host, p_path: path }),
        );

      it.each(["/p-closed", "/f-hidden"])(
        "keeps %s refused on old readers before and after the current reader call on the same client",
        async (path) => {
          const shared = client();

          const expectPreviousRefusal = async () => {
            const previous = await shared.rpc(
              "admit_public_request_v2",
              rpcArgs("admit_public_request_v2", {
                p_host: id.hosts.a,
                p_path: path,
              }),
            );

            expect(previous.error).toBeNull();
            expect(previous.data).toEqual([
              {
                tenant_id: null,
                release_id: null,
                listed: null,
                site_id: id.sites.a,
                generation: hostAGeneration,
              },
            ]);
          };

          await expectPreviousRefusal();
          await expect(
            admitPublicRequest(id.hosts.a, path, shared),
          ).resolves.toMatchObject({
            kind: "admitted",
            tenantId: id.TA,
            releaseId: seeded.releases[path],
          });
          await expectPreviousRefusal();
        },
      );

      it("admits a live page with its release and its listing, and status alone with neither", async () => {
        const page = await admit(id.hosts.a, "/about-us");
        expect(page.error).toBeNull();
        expect(page.data).toEqual([
          {
            tenant_id: id.TA,
            release_id: seeded.releases["/about-us"],
            listed: true,
            site_id: id.sites.a,
            generation: hostAGeneration,
          },
        ]);
        const linkOnly = await admit(id.hosts.a, "/w-restricted-link");
        expect(linkOnly.data).toEqual([
          {
            tenant_id: id.TA,
            release_id: seeded.releases["/w-restricted-link"],
            listed: false,
            site_id: id.sites.a,
            generation: hostAGeneration,
          },
        ]);
        const status = await admit(id.hosts.a, null);
        expect(status.data).toEqual([
          {
            tenant_id: id.TA,
            release_id: null,
            listed: null,
            site_id: id.sites.a,
            generation: hostAGeneration,
          },
        ]);
        const statusA3 = await admit(id.hosts.a3, null);
        expect(statusA3.error).toBeNull();
        expect(statusA3.data).toEqual([
          {
            tenant_id: id.TA,
            release_id: null,
            listed: null,
            site_id: id.sites.a3,
            generation: hostA3Generation,
          },
        ]);
        expect(id.sites.a3).not.toBe(id.sites.a);
        expect(hostA3Generation).not.toBe(hostAGeneration);
      });

      it.each(["/p-closed", "/f-hidden"])(
        "keeps the release of %s when giving becomes unavailable",
        async (path) => {
          const result = await admit(id.hosts.a, path);
          expect(result.error).toBeNull();
          expect(result.data).toEqual([
            {
              tenant_id: id.TA,
              release_id: seeded.releases[path],
              listed: true,
              site_id: id.sites.a,
              generation: hostAGeneration,
            },
          ]);
        },
      );

      it.each<[string, () => string | null, string | null]>([
        ["an unknown name", () => id.hosts.unknown, "/"],
        ["a ready name", () => id.hosts.ready, "/"],
        [
          "a name that does not serve the website",
          () => id.hosts.account,
          null,
        ],
        ["a suspended organization", () => id.hosts.suspended, "/"],
        [
          "a suspended organization, status alone",
          () => id.hosts.suspended,
          null,
        ],
        ["an inactive Site", () => id.hosts.inactive, "/"],
        ["an inactive Site, status alone", () => id.hosts.inactive, null],
        ["another Site's path", () => id.hosts.a3, "/a-only"],
        ["another organization's path", () => id.hosts.a, "/b-only"],
        ["a withdrawn head", () => id.hosts.a, "/withdrawn"],
        ["a path no page has", () => id.hosts.a, "/nothing-here"],
        [
          "a restricted worker listed",
          () => id.hosts.a,
          "/w-restricted-listed",
        ],
        ["a worker marked do not publish", () => id.hosts.a, "/w-dnp"],
        ["a worker not yet reviewed", () => id.hosts.a, "/w-unreviewed"],
        ["a foreign fund", () => id.hosts.a, "/f-foreign"],
        ["a missing fund", () => id.hosts.a, "/f-missing"],
        ["a reserved fund", () => id.hosts.a, "/f-fee"],
        ["no name", () => null, "/"],
      ])("answers %s with the same empty list", async (_label, host, path) => {
        const name = host();
        const answer = await admit(name, path);
        await expect(
          admitPublicRequest(name ?? "", path, client()),
        ).resolves.toMatchObject({ kind: "refused" });
        expect(answer.error).toBeNull();
        expect(answer.status).toBe(200);
        expect(answer.data).toEqual([]);
      });

      it.each([
        ...ADMISSION_TABLES,
        "tenants",
      ] satisfies (keyof Database["public"]["Tables"])[])(
        "reads nothing of %s directly",
        async (table) => {
          const { data, error } = await client()
            .from(table)
            .select("*")
            .limit(1);

          expect(data).toBeNull();
          expect(error?.code, error?.message).toBe("42501");
        },
      );

      it("cannot call the servable rule", async () => {
        // @ts-expect-error AL-2728: The private rule must be absent from the public RPCs and unreachable with either anonymous key.
        const { error } = await client().rpc("site_release_servable", {
          p_tenant_id: id.TA,
          p_worker_ids: [],
          p_fund_ids: [],
          p_reach: "listed",
        });

        expect(error).not.toBeNull();
      });
    });
  },
);
