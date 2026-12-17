import { readFileSync } from "node:fs";
import path from "node:path";

import { eveModelPolicyDocumentSchema } from "@asym/api/eve/model-policy";
import {
  confirmOperatorSession,
  parseOperatorSessionResponse,
  parsePlatformHistoryRow,
  readPlatformHistory,
} from "@asym/auth/operator-mfa";
import { isSupportedCollectionTable } from "@asym/database/collections/query-once";
import {
  rpcArgs,
  toJson,
  toJsonArray,
  toJsonObject,
} from "@asym/database/types";
import type { Database, Json, Tables } from "@asym/database/types";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import type { ServerSupabaseClient } from "@asym/database/supabase/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { assert, afterEach, describe, expect, expectTypeOf, it } from "vitest";
import { createFakeSupabaseClient } from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { z } from "zod";

import {
  parseSitePublishIntentResponse,
  parseWithdrawSiteReleaseResponse,
} from "../../../../apps/admin/src/cms/publish-endpoints";
import {
  TenantGuardError,
  withTenant,
} from "../../../../packages/api/src/identity/tenant-guard";
import { recheckPage } from "../../../../packages/api/src/workflows/functions/website-recheck";
import {
  OrganizationNamesReadError,
  parseOrganizationNameRow,
  readOrganizationNames,
} from "../../../../packages/auth/organization-names";
import {
  AssignmentReaderError,
  createRpcAssignmentReader,
  isAssignmentRow,
} from "../../../../packages/auth/principal/reader";
import { parsePlatformHealthEnvironment } from "../../../../packages/database/scripts/seed-demo-users";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..");

const INVENTORY_PATH = path.join(
  REPO_ROOT,
  "openspec/changes/adopt-ultracite-quality-toolchain/records/supabase-client-inventory.json",
);

const inventorySiteSchema = z.object({
  file: z.string(),
  line: z.number(),
  column: z.number(),
  scope: z.string(),
  kind: z.enum(["factory", "wrapper", "call", "assertion"]),
  name: z.string(),
  database: z.enum(["generated", "untyped", "other", "structural"]),
  generic: z.string().nullish(),
});

describe("generated Supabase Database types", () => {
  it("preserves exact generated field types on AdminSupabaseClient, ServerSupabaseClient, and typed RPCs", () => {
    async function verifyDonationSelect(admin: AdminSupabaseClient) {
      const { data } = await admin
        .from("donations")
        .select("id, amount, currency, status, donor_id")
        .maybeSingle();

      if (data) {
        expectTypeOf(data.id).toEqualTypeOf<string>();
        expectTypeOf(data.amount).toEqualTypeOf<number>();
        expectTypeOf(data.currency).toEqualTypeOf<string>();
        expectTypeOf(data.status).toEqualTypeOf<string | null>();
        expectTypeOf(data.donor_id).toEqualTypeOf<string | null>();
      }
    }

    async function verifyProfileSelect(server: ServerSupabaseClient) {
      const { data } = await server
        .from("profiles")
        .select("email, first_name, last_name, avatar_url")
        .maybeSingle();

      if (data) {
        expectTypeOf(data.email).toEqualTypeOf<string | null>();
        expectTypeOf(data.first_name).toEqualTypeOf<string | null>();
        expectTypeOf(data.last_name).toEqualTypeOf<string | null>();
        expectTypeOf(data.avatar_url).toEqualTypeOf<string | null>();
      }
    }

    async function verifyTypedRpcs(client: SupabaseClient<Database>) {
      const orgs = await client.rpc("current_user_organizations");
      expectTypeOf(orgs.data).toEqualTypeOf<
        { name: string; tenant_id: string }[] | null
      >();

      const assignments = await client.rpc("current_user_assignments");
      expectTypeOf(assignments.data).toEqualTypeOf<
        | {
            id: string;
            is_tenant_admin: boolean;
            role: string;
            staff_role: string;
            tenant_id: string;
            updated_at: string;
            user_id: string;
          }[]
        | null
      >();

      const interactions = await client.rpc("get_user_post_interactions", {
        p_user_id: "user-1",
        p_post_ids: ["post-1"],
      });

      expectTypeOf(interactions.data).toEqualTypeOf<
        | {
            post_id: string;
            user_fired: boolean;
            user_liked: boolean;
            user_prayed: boolean;
          }[]
        | null
      >();

      const hosts = await client.rpc("web_studio_publish_hosts", {
        p_tenant_id: "tenant-1",
      });

      expectTypeOf(hosts.data).toEqualTypeOf<{ host: string }[] | null>();

      const pages = await client.rpc("web_studio_live_site_pages", {
        p_tenant_id: "tenant-1",
        p_site_id: "site-1",
        p_locale: "en",
      });

      expectTypeOf(pages.data).toEqualTypeOf<
        { doc_id: string; path: string }[] | null
      >();
    }

    expectTypeOf<Tables<"donations">["amount"]>().toEqualTypeOf<number>();
    expectTypeOf<Tables<"profiles">["email"]>().toEqualTypeOf<string | null>();
    expectTypeOf<Tables<"tenants">["slug"]>().toEqualTypeOf<string>();
    expectTypeOf(verifyDonationSelect).toBeFunction();
    expectTypeOf(verifyProfileSelect).toBeFunction();
    expectTypeOf(verifyTypedRpcs).toBeFunction();
    expect(true).toBe(true);
  });

  describe("runtime parser boundaries for non-API JSON/RPC responses", () => {
    it("validates and rejects malformed Web Studio publish and withdraw RPC responses", () => {
      expect(
        parseSitePublishIntentResponse({
          intent_id: "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA",
          resolved_reach: "listed",
        }),
      ).toEqual({
        intentId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        resolvedReach: "listed",
      });

      expect(parseSitePublishIntentResponse(null)).toBeNull();
      expect(parseSitePublishIntentResponse([])).toBeNull();
      expect(
        parseSitePublishIntentResponse({
          intent_id: 42,
          resolved_reach: "listed",
        }),
      ).toBeNull();
      expect(
        parseSitePublishIntentResponse({
          intent_id: "id-1",
          resolved_reach: "public",
        }),
      ).toBeNull();

      expect(
        parseWithdrawSiteReleaseResponse({
          head_id: "BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBBBBBB",
          withdrawn_release_id: "CCCCCCCC-CCCC-4CCC-8CCC-CCCCCCCCCCCC",
          head_revision: "3",
        }),
      ).toEqual({
        headId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        withdrawnReleaseId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        headRevision: 3,
      });

      expect(
        parseWithdrawSiteReleaseResponse({
          head_id: "HEAD-1",
          withdrawn_release_id: null,
        }),
      ).toEqual({
        headId: "head-1",
        withdrawnReleaseId: null,
        headRevision: 0,
      });

      expect(parseWithdrawSiteReleaseResponse(null)).toBeNull();
      expect(parseWithdrawSiteReleaseResponse([])).toBeNull();
      expect(parseWithdrawSiteReleaseResponse({})).toBeNull();
      expect(
        parseWithdrawSiteReleaseResponse({
          head_id: "head-1",
          head_revision: "not-a-number",
        }),
      ).toBeNull();
    });

    it("validates and rejects malformed platform operator session and audit history RPC responses", async () => {
      expect(
        parseOperatorSessionResponse({ operator_id: "operator-1" }),
      ).toEqual({ operatorId: "operator-1" });
      expect(parseOperatorSessionResponse(null)).toBeNull();
      expect(parseOperatorSessionResponse([])).toBeNull();
      expect(parseOperatorSessionResponse({ operator_id: 123 })).toBeNull();

      const validOperator = await confirmOperatorSession({
        auth: {
          getUser: async () => ({
            data: { user: { id: "operator-1" } },
            error: null,
          }),
        },
        rpc: async () => ({ data: { operator_id: "operator-1" }, error: null }),
      });

      expect(validOperator).toBe(true);

      const malformedOperator = await confirmOperatorSession({
        auth: {
          getUser: async () => ({
            data: { user: { id: "operator-1" } },
            error: null,
          }),
        },
        rpc: async () => ({ data: { wrong_key: "operator-1" }, error: null }),
      });

      expect(malformedOperator).toBe(false);

      const validHistoryRow = {
        tenant_id: null,
        id: "evt-1",
        created_at: "2026-12-01T00:00:00Z",
        action: "policy.activate",
        result: "ok",
        identity_mode: "operator",
        actor_id: "operator-1",
        policy_id: "pol-1",
        change_summary: "Activated",
        decision_summary: "Approved",
      };

      expect(parsePlatformHistoryRow(validHistoryRow)).toEqual({
        id: "evt-1",
        createdAt: "2026-12-01T00:00:00Z",
        action: "policy.activate",
        result: "ok",
        identityMode: "operator",
        actorId: "operator-1",
        policyId: "pol-1",
        changeSummary: "Activated",
        decisionSummary: "Approved",
      });

      expect(parsePlatformHistoryRow(null)).toBeNull();
      expect(parsePlatformHistoryRow([])).toBeNull();
      expect(
        parsePlatformHistoryRow({ ...validHistoryRow, tenant_id: "tenant-1" }),
      ).toBeNull();
      expect(
        parsePlatformHistoryRow({ ...validHistoryRow, action: 42 }),
      ).toBeNull();

      const badHistory = await readPlatformHistory({
        rpc: async () => ({
          data: [{ ...validHistoryRow, actor_id: null }],
          error: null,
        }),
      });

      expect(badHistory).toEqual({ kind: "failed" });
    });

    it("validates and rejects malformed organization names and assignment rows", async () => {
      const tenantUuid = "11111111-1111-4111-8111-111111111111";

      expect(
        parseOrganizationNameRow({ tenant_id: tenantUuid, name: "Acme" }),
      ).toEqual({ tenantId: tenantUuid, name: "Acme" });
      expect(parseOrganizationNameRow(null)).toBeNull();
      expect(parseOrganizationNameRow([])).toBeNull();
      expect(
        parseOrganizationNameRow({ tenant_id: "not-a-uuid", name: "Acme" }),
      ).toBeNull();
      expect(
        parseOrganizationNameRow({ tenant_id: tenantUuid, name: 99 }),
      ).toBeNull();

      await expect(
        readOrganizationNames({
          rpc: async () => ({
            data: [{ tenant_id: "bad-id", name: "Acme" }],
            error: null,
          }),
        }),
      ).rejects.toThrow(OrganizationNamesReadError);

      await expect(
        readOrganizationNames({
          rpc: async () => ({ data: "not-an-array", error: null }),
        }),
      ).rejects.toThrow(OrganizationNamesReadError);

      const validAssignment = {
        id: "assign-1",
        user_id: "user-1",
        tenant_id: tenantUuid,
        role: "staff",
        staff_role: "finance",
        is_tenant_admin: false,
        updated_at: "2026-12-01T00:00:00Z",
      };

      expect(isAssignmentRow(validAssignment)).toBe(true);
      expect(isAssignmentRow(null)).toBe(false);
      expect(isAssignmentRow([])).toBe(false);
      expect(
        isAssignmentRow({ ...validAssignment, is_tenant_admin: "yes" }),
      ).toBe(false);
      expect(isAssignmentRow({ ...validAssignment, staff_role: 7 })).toBe(
        false,
      );

      const validRows = [validAssignment];

      const validReader = createRpcAssignmentReader({
        rpc: async () => ({ data: validRows, error: null }),
      });

      await expect(validReader.listActiveAssignments()).resolves.toBe(
        validRows,
      );

      const invalidReader = createRpcAssignmentReader({
        rpc: async () => ({
          data: [{ ...validAssignment, role: 123 }],
          error: null,
        }),
      });

      await expect(invalidReader.listActiveAssignments()).rejects.toThrow(
        AssignmentReaderError,
      );
    });

    it("validates collection table names, demo-seed platform health, Eve policy JSONB, and JSON/RPC helpers", () => {
      expect(isSupportedCollectionTable("posts")).toBe(true);
      expect(isSupportedCollectionTable("post_comments")).toBe(true);
      expect(isSupportedCollectionTable("tenants")).toBe(true);
      expect(isSupportedCollectionTable("not_a_collection")).toBe(false);

      expect(
        parsePlatformHealthEnvironment({ environment: "disposable" }),
      ).toBe("disposable");
      expect(parsePlatformHealthEnvironment(null)).toBeNull();
      expect(parsePlatformHealthEnvironment([])).toBeNull();
      expect(parsePlatformHealthEnvironment({})).toBeNull();

      expect(
        eveModelPolicyDocumentSchema.safeParse({ invalid: true }).success,
      ).toBe(false);
      expect(eveModelPolicyDocumentSchema.safeParse(null).success).toBe(false);

      const jsonValue: Json = toJson({ nested: [1, "two", true, null] });
      expect(jsonValue).toEqual({ nested: [1, "two", true, null] });
      expect(toJson(undefined)).toBeNull();
      expect(toJsonObject({ a: 1, b: "ok" })).toEqual({ a: 1, b: "ok" });
      expect(() => toJsonObject([1, 2])).toThrow(z.ZodError);
      expect(toJsonArray([1, "two"])).toEqual([1, "two"]);

      const args = rpcArgs("web_studio_live_site_pages", {
        p_tenant_id: "tenant-1",
        p_site_id: "site-1",
        p_locale: null,
      });

      expect(args).toEqual({
        p_tenant_id: "tenant-1",
        p_site_id: "site-1",
        p_locale: null,
      });
    });
  });

  describe("supabase-client-inventory.json contract", () => {
    const sites = z
      .array(inventorySiteSchema)
      .parse(JSON.parse(readFileSync(INVENTORY_PATH, "utf-8")));

    it("has zero non-generated production factories, wrappers, or calls", () => {
      const nonGenerated = sites.filter(
        (site) =>
          site.scope === "production" &&
          (site.kind === "factory" ||
            site.kind === "wrapper" ||
            site.kind === "call") &&
          site.database !== "generated",
      );

      expect(nonGenerated).toEqual([]);
    });

    it("keeps the database type through scripts, fixtures, and test clients", () => {
      const untyped = sites.filter((site) => site.database === "untyped");

      expect(untyped).toEqual([]);
    });

    it("limits alternate schemas to the SDK observer and the read-only catalog probe", () => {
      expect(
        sites
          .filter((site) => site.database === "other")
          .map(({ file, kind, name, generic }) => ({
            file,
            kind,
            name,
            generic,
          })),
      ).toEqual([
        {
          file: "tests/integration/api-contract/live-stack.ts",
          kind: "factory",
          name: "createClient",
          generic: "ProbeCatalog",
        },
        {
          file: "tests/unit/packages/api/file-route-fixture.ts",
          kind: "factory",
          name: "createServerClient",
          generic: "ObservedDatabase",
        },
      ]);
    });

    it("has zero production assertions over database reads", () => {
      const assertions = sites.filter(
        (site) => site.scope === "production" && site.kind === "assertion",
      );

      expect(assertions).toEqual([]);
    });

    it("records packages/database/scripts/seed-demo-users.ts as generated with zero assertions", () => {
      const seedEntries = sites.filter(
        (site) => site.file === "packages/database/scripts/seed-demo-users.ts",
      );

      expect(seedEntries.length).toBeGreaterThan(0);
      expect(seedEntries.filter((site) => site.kind === "assertion")).toEqual(
        [],
      );
      expect(seedEntries.every((site) => site.database === "generated")).toBe(
        true,
      );
    });
  });

  describe("review regression guards", () => {
    const failures: unknown[] = [];

    afterEach(() => {
      assert.deepEqual(failures.splice(0), []);
    });

    function rpcClient(respond: (fn: string, args: unknown) => Response) {
      return createFakeSupabaseClient(async (input, init) => {
        try {
          const request = new Request(input, init);
          const url = new URL(request.url);
          expect(request.method).toBe("POST");
          expect(url.pathname).toMatch(/^\/rest\/v1\/rpc\/[^/]+$/);

          return respond(
            url.pathname.slice("/rest/v1/rpc/".length),
            await request.json(),
          );
        } catch (error) {
          failures.push(error);
          throw error;
        }
      });
    }

    it("withTenant throws TenantGuardError on empty, wrong-typed, or unexpected RPC arguments without fabricating empty strings", async () => {
      const calls: { fn: string; args: unknown }[] = [];
      const tenantId = "11111111-1111-4111-8111-111111111111";

      const fakeAdmin = rpcClient((fn, args) => {
        calls.push({ fn, args });
        expect(fn).toBe("acquire_workflow_work_claim");

        return Response.json({ tenant_id: tenantId, claimed: true });
      });

      await expect(
        withTenant(
          tenantId,
          (guarded) =>
            guarded.rpc("acquire_workflow_work_claim", {
              p_subject_type: "",
            }),
          fakeAdmin,
        ),
      ).rejects.toThrow(TenantGuardError);

      await expect(
        withTenant(
          tenantId,
          (guarded) =>
            guarded.rpc("acquire_workflow_work_claim", {
              p_subject_type: "donation",
              p_subject_id: "sub-1",
              p_claimed_by: "worker-1",
              p_ttl_seconds: "60",
            }),
          fakeAdmin,
        ),
      ).rejects.toThrow(TenantGuardError);

      await expect(
        withTenant(
          tenantId,
          (guarded) =>
            guarded.rpc("release_workflow_work_claim", {
              p_claim_id: "claim-1",
              p_extra: "unexpected",
            }),
          fakeAdmin,
        ),
      ).rejects.toThrow(TenantGuardError);

      expect(calls).toEqual([]);

      await withTenant(
        tenantId,
        (guarded) =>
          guarded.rpc("acquire_workflow_work_claim", {
            p_subject_type: "donation",
          }),
        fakeAdmin,
      );

      expect(calls).toEqual([
        {
          fn: "acquire_workflow_work_claim",
          args: { p_tenant_id: tenantId, p_subject_type: "donation" },
        },
      ]);
    });

    it("recheckPage preserves bigint cursors and generations above 2^53 on a typed Supabase client", async () => {
      const largeGeneration = "9007199254740993";
      const rpcCalls: { fn: string; args: unknown }[] = [];

      const typedLikeClient = rpcClient((fn, args) => {
        rpcCalls.push({ fn, args });

        if (fn === "website_recheck_page") {
          return Response.json([
            {
              generation: largeGeneration,
              host: "example.org",
              record_name: null,
              digest: null,
              observed_at: "2026-12-14T00:00:00Z",
            },
          ]);
        }

        expect(fn).toBe("record_website_recheck");

        return Response.json(true);
      });

      await recheckPage(largeGeneration, typedLikeClient, async () => ({
        p_control: true,
        p_https: true,
        p_refusals: false,
        p_registration: "unknown",
        p_expires_at: null,
      }));

      expect(rpcCalls).toEqual([
        { fn: "website_recheck_page", args: { p_after: largeGeneration } },
        {
          fn: "record_website_recheck",
          args: {
            p_generation: largeGeneration,
            p_observed_at: "2026-12-14T00:00:00Z",
            p_control: true,
            p_https: true,
            p_refusals: false,
            p_registration: "unknown",
            p_expires_at: null,
          },
        },
      ]);
    });

    it("createRpcAssignmentReader validates rows on a typed Supabase client with from()", async () => {
      const typedLikeClient = rpcClient((fn) => {
        expect(fn).toBe("current_user_assignments");

        return Response.json([{ id: "a1", user_id: 123 }]);
      });

      await expect(
        createRpcAssignmentReader(typedLikeClient).listActiveAssignments(),
      ).rejects.toThrow(AssignmentReaderError);
    });
  });
});
