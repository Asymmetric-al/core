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
import ts from "typescript";
import { describe, expect, expectTypeOf, it } from "vitest";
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
});

function compileVirtualFixture(sourceText: string) {
  const virtualFile = path
    .join(
      REPO_ROOT,
      "tests/unit/packages/database/__supabase_generated_types_fixture__.ts",
    )
    .replaceAll("\\", "/");

  const options: ts.CompilerOptions = {
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ES2022,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    types: [],
    paths: {
      "@asym/database/types": [
        path.join(REPO_ROOT, "packages/database/types/index.ts"),
      ],
      "@asym/database/supabase/admin": [
        path.join(REPO_ROOT, "packages/database/supabase/admin.ts"),
      ],
      "@asym/database/supabase/server": [
        path.join(REPO_ROOT, "packages/database/supabase/server.ts"),
      ],
      "@supabase/supabase-js": [
        path.join(REPO_ROOT, "node_modules/@supabase/supabase-js"),
      ],
      "@supabase/ssr": [
        path.join(REPO_ROOT, "packages/auth/node_modules/@supabase/ssr"),
      ],
    },
  };

  const cache = ts.createModuleResolutionCache(
    REPO_ROOT,
    ts.sys.useCaseSensitiveFileNames
      ? (name) => name
      : (name) => name.toLowerCase(),
    options,
  );

  const host = ts.createCompilerHost(options);
  const originalGetSourceFile = host.getSourceFile.bind(host);
  const originalFileExists = host.fileExists.bind(host);
  const originalReadFile = host.readFile.bind(host);

  host.fileExists = (fileName) =>
    fileName.replaceAll("\\", "/") === virtualFile ||
    originalFileExists(fileName);

  host.readFile = (fileName) =>
    fileName.replaceAll("\\", "/") === virtualFile
      ? sourceText
      : originalReadFile(fileName);

  host.getSourceFile = (fileName, languageVersion, ...rest) => {
    const normalized = fileName.replaceAll("\\", "/");

    if (normalized === virtualFile) {
      return ts.createSourceFile(fileName, sourceText, languageVersion, true);
    }

    const skipDependency =
      normalized.includes("/node_modules/") &&
      !/\/(?:@supabase|typescript\/lib)\//.test(normalized);

    return skipDependency
      ? undefined
      : originalGetSourceFile(fileName, languageVersion, ...rest);
  };

  host.resolveModuleNameLiterals = (imports, containingFile) =>
    imports.map(({ text }) =>
      ts.resolveModuleName(text, containingFile, options, ts.sys, cache),
    );

  const program = ts.createProgram([virtualFile], options, host);
  const sourceFile = program.getSourceFile(virtualFile);

  if (!sourceFile) {
    throw new Error("Virtual fixture source file was not loaded.");
  }

  const diagnostics = ts
    .getPreEmitDiagnostics(program, sourceFile)
    .filter((diag) => diag.category === ts.DiagnosticCategory.Error)
    .map((diag) => {
      const start = diag.start ?? 0;
      const { line } = sourceFile.getLineAndCharacterOfPosition(start);

      return {
        code: diag.code,
        line: line + 1,
        message: ts.flattenDiagnosticMessageText(diag.messageText, " "),
      };
    });

  return { diagnostics, sourceFile };
}

function lineRangeForFunction(
  sourceFile: ts.SourceFile,
  name: string,
): { startLine: number; endLine: number } {
  let range: { startLine: number; endLine: number } | null = null;

  const visit = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) {
      const start = sourceFile.getLineAndCharacterOfPosition(node.getStart());
      const end = sourceFile.getLineAndCharacterOfPosition(node.getEnd());
      range = { startLine: start.line + 1, endLine: end.line + 1 };

      return;
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);

  if (range === null) {
    throw new Error(`Function ${name} not found in virtual fixture.`);
  }

  return range;
}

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

  it("rejects wrong projections and wrong field types across generated-typed non-API reads while accepting the clean control", () => {
    const fixture = `
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import type { ServerSupabaseClient } from "@asym/database/supabase/server";
import type { Database } from "@asym/database/types";
import type { SupabaseClient } from "@supabase/supabase-js";

export async function positiveControl(
  admin: AdminSupabaseClient,
  server: ServerSupabaseClient,
  client: SupabaseClient<Database>,
) {
  const donation = await admin
    .from("donations")
    .select("id, amount, currency, donor_id")
    .maybeSingle();
  const donationRow: {
    id: string;
    amount: number;
    currency: string;
    donor_id: string | null;
  } | null = donation.data;

  const profile = await server
    .from("profiles")
    .select("email, first_name, last_name, avatar_url")
    .maybeSingle();
  const profileRow: {
    email: string | null;
    first_name: string | null;
    last_name: string | null;
    avatar_url: string | null;
  } | null = profile.data;

  const media = await client
    .from("media_assets")
    .select("id, tenant_id, status")
    .maybeSingle();
  const mediaRow: { id: string; tenant_id: string; status: string } | null =
    media.data;

  const missionary = await client.rpc("web_studio_missionary_subject", {
    p_tenant_id: "t",
    p_missionary_id: "m",
  });
  const missionaryRows:
    | {
        id: string;
        public_name: string;
        security_level: string;
        security_level_source: string;
      }[]
    | null = missionary.data;

  const fund = await client.rpc("web_studio_fund_subject", {
    p_tenant_id: "t",
    p_fund_id: "f",
  });
  const fundRows: { id: string; is_active: boolean }[] | null = fund.data;

  const hosts = await client.rpc("web_studio_publish_hosts", {
    p_tenant_id: "t",
  });
  const hostRows: { host: string }[] | null = hosts.data;

  const pages = await client.rpc("web_studio_live_site_pages", {
    p_tenant_id: "t",
    p_site_id: "s",
    p_locale: "en",
  });
  const pageRows: { doc_id: string; path: string }[] | null = pages.data;

  const orgs = await client.rpc("current_user_organizations");
  const orgRows: { tenant_id: string; name: string }[] | null = orgs.data;

  const assignments = await client.rpc("current_user_assignments");
  const assignmentRows: { id: string; is_tenant_admin: boolean }[] | null =
    assignments.data;

  const post = await server
    .from("posts")
    .select("id, content_version")
    .maybeSingle();
  const postRow: { id: string; content_version: number } | null = post.data;

  const interactions = await admin.rpc("get_user_post_interactions", {
    p_user_id: "u",
    p_post_ids: ["p"],
  });
  const interactionRows: { post_id: string; user_liked: boolean }[] | null =
    interactions.data;

  const policies = await admin
    .from("eve_model_policies")
    .select("id, eval_status, policy_hash");
  const policyRows:
    | { id: string; eval_status: string; policy_hash: string }[]
    | null = policies.data;

  const overrides = await admin
    .from("eve_model_budget_overrides")
    .select("id, additional_requests");
  const overrideRows: { id: string; additional_requests: number }[] | null =
    overrides.data;

  const tenant = await client
    .from("tenants")
    .select("id, name, slug")
    .maybeSingle();
  const tenantRow: { id: string; name: string; slug: string } | null =
    tenant.data;

  return {
    donationRow,
    profileRow,
    mediaRow,
    missionaryRows,
    fundRows,
    hostRows,
    pageRows,
    orgRows,
    assignmentRows,
    postRow,
    interactionRows,
    policyRows,
    overrideRows,
    tenantRow,
  };
}

export async function negAdminDonationsWrongFieldType(
  admin: AdminSupabaseClient,
) {
  const { data } = await admin
    .from("donations")
    .select("id, amount, currency")
    .maybeSingle();
  const badRow: { id: string; amount: string; currency: number } | null = data;
  return badRow;
}

export async function negAdminDonationsMisspelledProjection(
  admin: AdminSupabaseClient,
) {
  const { data } = await admin
    .from("donations")
    .select("id, nonexistent_col")
    .maybeSingle();
  const badRow: { id: string; nonexistent_col: string } | null = data;
  return badRow;
}

export async function negAdminAccessProfileWrongProjection(
  server: ServerSupabaseClient,
) {
  const { data } = await server
    .from("profiles")
    .select("email, first_name")
    .maybeSingle();
  const badRow: {
    email: string | null;
    first_name: string | null;
    last_name: string | null;
    avatar_url: string | null;
  } | null = data;
  return badRow;
}

export async function negCoreSessionMediaCustodyWrongProjection(
  client: SupabaseClient<Database>,
) {
  const { data } = await client
    .from("media_assets")
    .select("id, status")
    .maybeSingle();
  const badRow: { id: string; tenant_id: string; status: string } | null = data;
  return badRow;
}

export async function negCoreSessionMissionaryRpcWrongField(
  client: SupabaseClient<Database>,
) {
  const { data } = await client.rpc("web_studio_missionary_subject", {
    p_tenant_id: "t",
    p_missionary_id: "m",
  });
  const badRows: { id: number; public_name: string }[] | null = data;
  return badRows;
}

export async function negCoreSessionFundRpcWrongField(
  client: SupabaseClient<Database>,
) {
  const { data } = await client.rpc("web_studio_fund_subject", {
    p_tenant_id: "t",
    p_fund_id: "f",
  });
  const badRows: { id: string; is_active: string }[] | null = data;
  return badRows;
}

export async function negCoreSessionPublishHostsRpcWrongField(
  client: SupabaseClient<Database>,
) {
  const { data } = await client.rpc("web_studio_publish_hosts", {
    p_tenant_id: "t",
  });
  const badRows: { domain: string }[] | null = data;
  return badRows;
}

export async function negCoreSessionLiveSitePagesRpcWrongField(
  client: SupabaseClient<Database>,
) {
  const { data } = await client.rpc("web_studio_live_site_pages", {
    p_tenant_id: "t",
    p_site_id: "s",
    p_locale: "en",
  });
  const badRows: { doc_id: string; slug: string }[] | null = data;
  return badRows;
}

export async function negAuthOrgNamesRpcWrongField(
  client: SupabaseClient<Database>,
) {
  const { data } = await client.rpc("current_user_organizations");
  const badRows: { organization_id: string; name: string }[] | null = data;
  return badRows;
}

export async function negAuthAssignmentsRpcWrongField(
  client: SupabaseClient<Database>,
) {
  const { data } = await client.rpc("current_user_assignments");
  const badRows: { id: string; is_tenant_admin: string }[] | null = data;
  return badRows;
}

export async function negDatabaseQueryOncePostsWrongProjection(
  server: ServerSupabaseClient,
) {
  const { data } = await server.from("posts").select("id, content").maybeSingle();
  const badRow: { id: string; content_version: number } | null = data;
  return badRow;
}

export async function negDatabasePostInteractionsRpcWrongField(
  admin: AdminSupabaseClient,
) {
  const { data } = await admin.rpc("get_user_post_interactions", {
    p_user_id: "u",
    p_post_ids: ["p"],
  });
  const badRows: { post_id: string; user_liked: number }[] | null = data;
  return badRows;
}

export async function negEveRuntimeModelPoliciesWrongProjection(
  admin: AdminSupabaseClient,
) {
  const { data } = await admin
    .from("eve_model_policies")
    .select("id, eval_status");
  const badRows: { id: string; policy_hash: string }[] | null = data;
  return badRows;
}

export async function negEveRuntimeBudgetOverridesWrongField(
  admin: AdminSupabaseClient,
) {
  const { data } = await admin
    .from("eve_model_budget_overrides")
    .select("id, additional_requests");
  const badRows: { id: string; additional_requests: string }[] | null = data;
  return badRows;
}

export async function negSeedDemoUsersTenantsWrongProjection(
  client: SupabaseClient<Database>,
) {
  const { data } = await client.from("tenants").select("id, slug").maybeSingle();
  const badRow: { id: string; name: string; slug: string } | null = data;
  return badRow;
}
`;

    const { diagnostics, sourceFile } = compileVirtualFixture(fixture);
    const positiveRange = lineRangeForFunction(sourceFile, "positiveControl");

    const positiveDiagnostics = diagnostics.filter(
      (diag) =>
        diag.line >= positiveRange.startLine &&
        diag.line <= positiveRange.endLine,
    );

    expect(positiveDiagnostics).toEqual([]);

    const negativeCases = [
      "negAdminDonationsWrongFieldType",
      "negAdminDonationsMisspelledProjection",
      "negAdminAccessProfileWrongProjection",
      "negCoreSessionMediaCustodyWrongProjection",
      "negCoreSessionMissionaryRpcWrongField",
      "negCoreSessionFundRpcWrongField",
      "negCoreSessionPublishHostsRpcWrongField",
      "negCoreSessionLiveSitePagesRpcWrongField",
      "negAuthOrgNamesRpcWrongField",
      "negAuthAssignmentsRpcWrongField",
      "negDatabaseQueryOncePostsWrongProjection",
      "negDatabasePostInteractionsRpcWrongField",
      "negEveRuntimeModelPoliciesWrongProjection",
      "negEveRuntimeBudgetOverridesWrongField",
      "negSeedDemoUsersTenantsWrongProjection",
    ];

    for (const fnName of negativeCases) {
      const range = lineRangeForFunction(sourceFile, fnName);

      const matching = diagnostics.filter(
        (diag) => diag.line >= range.startLine && diag.line <= range.endLine,
      );

      expect(
        matching.some((diag) => diag.code === 2322),
        `Expected TS2322 diagnostic inside ${fnName}, got: ${JSON.stringify(matching)}`,
      ).toBe(true);
    }
  }, 30_000);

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

    it("has zero non-API production assertions", () => {
      const nonApiAssertions = sites.filter(
        (site) =>
          site.scope === "production" &&
          site.kind === "assertion" &&
          !site.file.startsWith("packages/api/src/"),
      );

      expect(nonApiAssertions).toEqual([]);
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
    it("withTenant throws TenantGuardError on empty, wrong-typed, or unexpected RPC arguments without fabricating empty strings", async () => {
      const calls: { fn: string; args: unknown }[] = [];
      const tenantId = "11111111-1111-4111-8111-111111111111";

      const fakeAdmin = {
        rpc: (fn: string, args: unknown) => {
          calls.push({ fn, args });

          return Promise.resolve({
            data: { tenant_id: tenantId, claimed: true },
            error: null,
          });
        },
      } as unknown as AdminSupabaseClient;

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

      const typedLikeClient = {
        from: () => {
          throw new Error("not used");
        },
        rpc: (fn: string, args: unknown) => {
          rpcCalls.push({ fn, args });

          if (fn === "website_recheck_page") {
            return Promise.resolve({
              data: [
                {
                  generation: largeGeneration,
                  host: "example.org",
                  record_name: null,
                  digest: null,
                  observed_at: "2026-12-14T00:00:00Z",
                },
              ],
              error: null,
            });
          }

          return Promise.resolve({ data: true, error: null });
        },
      } as unknown as AdminSupabaseClient;

      await recheckPage(largeGeneration, typedLikeClient, async () => ({
        p_control: true,
        p_https: true,
        p_refusals: false,
        p_registration: "active",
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
            p_registration: "active",
            p_expires_at: null,
          },
        },
      ]);
    });

    it("createRpcAssignmentReader validates rows on a typed Supabase client with from()", async () => {
      const typedLikeClient = {
        from: () => {
          throw new Error("not used");
        },
        rpc: () =>
          Promise.resolve({
            data: [{ id: "a1", user_id: 123 }],
            error: null,
          }),
      } as unknown as SupabaseClient<Database>;

      await expect(
        createRpcAssignmentReader(typedLikeClient).listActiveAssignments(),
      ).rejects.toThrow(AssignmentReaderError);
    });
  });
});
