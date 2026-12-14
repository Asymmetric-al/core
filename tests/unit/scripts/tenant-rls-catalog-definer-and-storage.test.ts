import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import * as tenantRlsCatalog from "../../../scripts/verify/tenant-rls-catalog.mjs";

type Failure = {
  code: string;
  table?: string;
  function?: string;
  detail: string;
};

type CatalogApi = {
  COMMAND_PREAMBLES: Record<string, string>;
  CATALOG_RULES_SINCE: Record<string, string>;
  DEFINER_CALLER_CHECK_EXCEPTIONS_PATH?: string;
  APPROVED_CALLER_RESOLUTION_HELPERS?: readonly string[];
  callsApprovedCallerHelper?: (body: string) => boolean;
  evaluateDefinerCallerChecks?: (
    definers: unknown[],
    exceptions: unknown,
  ) => Failure[];
  storagePolicyExpressionScoped?: (expr: string) => {
    ok: boolean;
    hasBucket: boolean;
    hasTenantSegment: boolean;
  };
  evaluateStoragePolicies?: (policies: unknown[]) => Failure[];
  evaluateTenantRlsCatalog: (...args: unknown[]) => {
    ok: boolean;
    failures: Failure[];
    counts: Record<string, unknown>;
  };
  formatTenantRlsCatalogSummary: (result: {
    counts: Record<string, unknown>;
  }) => string;
};

const api = tenantRlsCatalog as unknown as CatalogApi;

const EXCEPTIONS_PATH = "docs/security/definer-caller-check-exceptions.json";

const STORAGE_EXCEPTIONS_PATH = "docs/security/storage-policy-exceptions.json";

type ExceptionsDoc = {
  description: string;
  reasons: Record<string, string>;
  entries: {
    function: string;
    group: string;
    reason: string;
  }[];
};

const readExceptions = (): ExceptionsDoc =>
  JSON.parse(readFileSync(EXCEPTIONS_PATH, "utf-8")) as ExceptionsDoc;

const definerRow = (
  fn: string,
  body: string,
  over: Record<string, unknown> = {},
) => ({
  function: fn,
  schema: fn.slice(0, fn.indexOf(".")),
  language: "plpgsql",
  body,
  definer: true,
  public_execute: false,
  anon_execute: false,
  authenticated_execute: true,
  anon_schema_usage: false,
  authenticated_schema_usage: true,
  ...over,
});

const exceptionList = (
  entries: Record<string, unknown>[],
  reasons: Record<string, string> = {
    "public-lookup":
      "Anonymous public website lookup that intentionally resolves no caller.",
  },
) => ({
  description: "Reviewed caller-check exceptions.",
  reasons,
  entries,
});

const exceptionEntry = (
  fn: string,
  over: Record<string, unknown> = {},
): Record<string, unknown> => ({
  function: fn,
  group: "public-lookup",
  reason: "Resolves public website metadata without reading caller identity.",
  ...over,
});

const storagePolicy = (
  policy: string,
  cmd: string,
  using: string | null,
  check: string | null,
  over: Record<string, unknown> = {},
) => ({
  schema: "storage",
  table: "objects",
  policy,
  cmd,
  roles: ["authenticated"],
  reaches_request_role: true,
  using,
  check,
  functions: [],
  ...over,
});

const LIVE_STORAGE_POLICIES = [
  storagePolicy(
    "Owner delete document-uploads",
    "DELETE",
    "((bucket_id = 'document-uploads'::text) AND (owner = ( SELECT auth.uid() AS uid)) AND ((string_to_array(name, '/'::text))[1] = 'editor'::text) AND ((string_to_array(name, '/'::text))[2] IN ( SELECT (t.t)::text AS t\n   FROM authz.caller_tenant_ids() t(t))))",
    null,
  ),
  storagePolicy(
    "Owner delete profiles",
    "DELETE",
    "((bucket_id = 'profiles'::text) AND (owner = ( SELECT auth.uid() AS uid)) AND ((string_to_array(name, '/'::text))[1] = ANY (ARRAY['avatars'::text, 'covers'::text])) AND ((string_to_array(name, '/'::text))[2] IN ( SELECT (t.t)::text AS t\n   FROM authz.caller_tenant_ids() t(t))))",
    null,
  ),
  storagePolicy(
    "editor images owner folder insert",
    "INSERT",
    null,
    "((bucket_id = 'document-uploads'::text) AND ((string_to_array(name, '/'::text))[1] = 'editor'::text) AND ((string_to_array(name, '/'::text))[2] IN ( SELECT (t.t)::text AS t\n   FROM authz.caller_tenant_ids() t(t))) AND ((string_to_array(name, '/'::text))[3] = (( SELECT auth.uid() AS uid))::text) AND ((string_to_array(name, '/'::text))[4] <> ''::text))",
  ),
  storagePolicy(
    "editor images owner folder update",
    "UPDATE",
    "((bucket_id = 'document-uploads'::text) AND (owner = ( SELECT auth.uid() AS uid)) AND ((string_to_array(name, '/'::text))[1] = 'editor'::text) AND ((string_to_array(name, '/'::text))[2] IN ( SELECT (t.t)::text AS t\n   FROM authz.caller_tenant_ids() t(t))) AND ((string_to_array(name, '/'::text))[3] = (( SELECT auth.uid() AS uid))::text) AND ((string_to_array(name, '/'::text))[4] <> ''::text))",
    "((bucket_id = 'document-uploads'::text) AND (owner = ( SELECT auth.uid() AS uid)) AND ((string_to_array(name, '/'::text))[1] = 'editor'::text) AND ((string_to_array(name, '/'::text))[2] IN ( SELECT (t.t)::text AS t\n   FROM authz.caller_tenant_ids() t(t))) AND ((string_to_array(name, '/'::text))[3] = (( SELECT auth.uid() AS uid))::text) AND ((string_to_array(name, '/'::text))[4] <> ''::text))",
  ),
  storagePolicy(
    "editor images owner select",
    "SELECT",
    "((bucket_id = 'document-uploads'::text) AND (owner = ( SELECT auth.uid() AS uid)) AND ((string_to_array(name, '/'::text))[1] = 'editor'::text) AND ((string_to_array(name, '/'::text))[2] IN ( SELECT (t.t)::text AS t\n   FROM authz.caller_tenant_ids() t(t))))",
    null,
  ),
  storagePolicy(
    "profiles owner folder insert",
    "INSERT",
    null,
    "((bucket_id = 'profiles'::text) AND ((string_to_array(name, '/'::text))[1] = ANY (ARRAY['avatars'::text, 'covers'::text])) AND ((string_to_array(name, '/'::text))[2] IN ( SELECT (t.t)::text AS t\n   FROM authz.caller_tenant_ids() t(t))) AND ((string_to_array(name, '/'::text))[3] = (( SELECT auth.uid() AS uid))::text) AND ((string_to_array(name, '/'::text))[4] <> ''::text))",
  ),
  storagePolicy(
    "profiles owner folder update",
    "UPDATE",
    "((bucket_id = 'profiles'::text) AND (owner = ( SELECT auth.uid() AS uid)) AND ((string_to_array(name, '/'::text))[1] = ANY (ARRAY['avatars'::text, 'covers'::text])) AND ((string_to_array(name, '/'::text))[2] IN ( SELECT (t.t)::text AS t\n   FROM authz.caller_tenant_ids() t(t))) AND ((string_to_array(name, '/'::text))[3] = (( SELECT auth.uid() AS uid))::text) AND ((string_to_array(name, '/'::text))[4] <> ''::text))",
    "((bucket_id = 'profiles'::text) AND (owner = ( SELECT auth.uid() AS uid)) AND ((string_to_array(name, '/'::text))[1] = ANY (ARRAY['avatars'::text, 'covers'::text])) AND ((string_to_array(name, '/'::text))[2] IN ( SELECT (t.t)::text AS t\n   FROM authz.caller_tenant_ids() t(t))) AND ((string_to_array(name, '/'::text))[3] = (( SELECT auth.uid() AS uid))::text) AND ((string_to_array(name, '/'::text))[4] <> ''::text))",
  ),
  storagePolicy(
    "profiles owner select",
    "SELECT",
    "((bucket_id = 'profiles'::text) AND (owner = ( SELECT auth.uid() AS uid)) AND ((string_to_array(name, '/'::text))[1] = ANY (ARRAY['avatars'::text, 'covers'::text])) AND ((string_to_array(name, '/'::text))[2] IN ( SELECT (t.t)::text AS t\n   FROM authz.caller_tenant_ids() t(t))))",
    null,
  ),
];

const TENANT_SEGMENT_EXPR =
  "((string_to_array(name, '/'::text))[2] IN ( SELECT (t.t)::text AS t\n   FROM authz.caller_tenant_ids() t(t)))";

const minimalSnapshot = (over: Record<string, unknown> = {}) => ({
  tables: [],
  definers: [],
  commands: [],
  wrappers: [],
  grants: [],
  policies: [],
  published: [],
  tenant_delete_violations: [],
  tenant_update_violations: [],
  tenant_keys: [],
  ...over,
});

describe("definer caller-resolution rule: every request-callable SECURITY DEFINER resolves its caller or is excepted", () => {
  it("exports the rule helpers and derives command preambles directly from COMMAND_PREAMBLES", () => {
    expect(api.DEFINER_CALLER_CHECK_EXCEPTIONS_PATH).toBe(EXCEPTIONS_PATH);
    expect(typeof api.callsApprovedCallerHelper).toBe("function");
    expect(typeof api.evaluateDefinerCallerChecks).toBe("function");
    const approved = api.APPROVED_CALLER_RESOLUTION_HELPERS ?? [];

    for (const callPrefix of Object.values(api.COMMAND_PREAMBLES)) {
      expect(approved).toContain(callPrefix.replace(/\($/, ""));
    }
  });

  it("passes a definer calling each approved caller-resolution helper", () => {
    const evaluate = api.evaluateDefinerCallerChecks!;

    const bodies = [
      "BEGIN PERFORM tenant_guard.begin_human_command(p_tenant_id, 'admin.crm.manage'); END;",
      "DECLARE v_op uuid := platform.require_operator(); BEGIN RETURN v_op; END;",
      "BEGIN PERFORM tenant_guard.begin_eve_operator_command(p_tenant_id); END;",
      "DECLARE v_actor uuid := tenant_guard.caller_id(); BEGIN RETURN v_actor; END;",
      "SELECT p.id FROM public.profiles p WHERE p.user_id = auth.uid();",
      "SELECT r.tenant_id FROM authz.request_assignment() AS r;",
      "SELECT d.id FROM public.donors d WHERE d.tenant_id = authz.current_tenant_id();",
      "BEGIN IF authz.caller_assignment(p_tenant_id, 'staff'::authz.membership_role) IS NULL THEN RAISE EXCEPTION 'denied'; END IF; END;",
      "SELECT * FROM private.require_caller_donor_scope() AS s;",
      "SELECT * FROM private.require_caller_missionary_worker() AS s;",
      "SELECT * FROM private.require_caller_staff_scope() AS s;",
      "SELECT * FROM private.crm_table_preference_actor(p_tenant_id, p_table_id);",
      "SELECT COALESCE(private.care_image_access(p_asset_id, true), false);",
    ];

    const rows = bodies.map((body, index) =>
      definerRow(`public.fn_${index}()`, body),
    );

    expect(evaluate(rows, exceptionList([], {}))).toEqual([]);
  });

  it("recognizes valid SQL identifier quoting, case-folding and inline comments while rejecting spoofed names", () => {
    const matches = api.callsApprovedCallerHelper!;
    expect(matches("SELECT AUTH.UID();")).toBe(true);
    expect(matches('SELECT "auth"."uid"();')).toBe(true);
    expect(matches('SELECT "auth".uid();')).toBe(true);
    expect(matches('SELECT auth."uid"();')).toBe(true);
    expect(matches("SELECT auth/* comment */.uid();")).toBe(true);

    for (const spoofed of [
      'SELECT "AUTH"."UID"();',
      'SELECT "auth.uid"();',
      "SELECT my_auth.uid();",
      "SELECT other.auth.uid();",
      "SELECT auth.uid_extra();",
      "SELECT auth.uid;",
    ]) {
      expect(matches(spoofed), spoofed).toBe(false);
    }
  });

  it("rejects header-only, raw-claim, GUC-only and anonymous-host helpers as caller checks", () => {
    const evaluate = api.evaluateDefinerCallerChecks!;

    const unapproved = [
      "SELECT authz.request_tenant_id();",
      "SELECT authz.request_assignment_id();",
      "SELECT tenant_guard.request_assignment_id();",
      "SELECT auth.jwt();",
      "SELECT auth.role();",
      "SELECT tenant_guard.request_claims();",
      "BEGIN PERFORM tenant_guard.enter(p_tenant_id); END;",
      "SELECT tenant_guard.current_tenant_id();",
      "SELECT * FROM public.admit_public_request(p_host, p_path);",
    ];

    for (const [index, body] of unapproved.entries()) {
      const fn = `public.unapproved_${index}()`;
      const failures = evaluate([definerRow(fn, body)], exceptionList([], {}));
      expect(
        failures.map((f) => `${f.code} ${f.function}`),
        body,
      ).toEqual([`DEFINER_CALLER_CHECK_MISSING ${fn}`]);
    }
  });

  it("fails an unlisted definer without a helper call, naming the function, and passes it once listed", () => {
    const evaluate = api.evaluateDefinerCallerChecks!;

    const fn =
      "public.support_member_names(p_tenant_id uuid, p_profile_ids uuid[])";

    const strippedBody =
      "BEGIN RETURN QUERY SELECT p.id, p.first_name, p.last_name FROM public.profiles AS p WHERE p.id = ANY (p_profile_ids); END;";

    const failures = evaluate(
      [definerRow(fn, strippedBody)],
      exceptionList([], {}),
    );

    expect(failures.map((f) => `${f.code} ${f.function}`)).toEqual([
      `DEFINER_CALLER_CHECK_MISSING ${fn}`,
    ]);
    expect(failures[0]!.detail).toContain(fn);
    expect(failures[0]!.detail).toContain(EXCEPTIONS_PATH);

    expect(
      evaluate(
        [definerRow(fn, strippedBody)],
        exceptionList([exceptionEntry(fn)]),
      ),
    ).toEqual([]);
  });

  it("fails when an approved helper name appears only in comments or string literals", () => {
    const evaluate = api.evaluateDefinerCallerChecks!;

    const decoyBodies = [
      "-- auth.uid() is not called\nBEGIN RETURN 1; END;",
      "/* authz.current_tenant_id() */ BEGIN RETURN 1; END;",
      "/* outer /* authz.request_assignment() */ still comment */ BEGIN RETURN 1; END;",
      "BEGIN RETURN 'auth.uid()'; END;",
      "BEGIN RAISE EXCEPTION 'authz.caller_assignment(p_tenant_id, ''staff'') required'; END;",
      "BEGIN RETURN E'prefix\\'authz.current_tenant_id()'; END;",
      "BEGIN RETURN $$tenant_guard.begin_human_command(p_tenant_id)$$; END;",
      "BEGIN RETURN $msg$platform.require_operator()$msg$; END;",
    ];

    for (const [index, body] of decoyBodies.entries()) {
      const fn = `public.decoy_${index}()`;
      const failures = evaluate([definerRow(fn, body)], exceptionList([], {}));
      expect(
        failures.map((f) => `${f.code} ${f.function}`),
        body,
      ).toEqual([`DEFINER_CALLER_CHECK_MISSING ${fn}`]);
    }
  });

  it("does not judge invoker functions, definers closed to request roles, or definers in non-USAGE schemas, and judges PUBLIC-executable definers", () => {
    const evaluate = api.evaluateDefinerCallerChecks!;

    const ignored = [
      definerRow("public.invoker_helper()", "SELECT 1;", { definer: false }),
      definerRow("public.service_only()", "SELECT 1;", {
        public_execute: false,
        anon_execute: false,
        authenticated_execute: false,
      }),
      definerRow("private.internal_definer()", "SELECT 1;", {
        anon_schema_usage: false,
        authenticated_schema_usage: false,
      }),
    ];

    expect(evaluate(ignored, exceptionList([], {}))).toEqual([]);

    const publicExec = definerRow("public.open_to_public()", "SELECT 1;", {
      public_execute: true,
      anon_execute: false,
      authenticated_execute: false,
      anon_schema_usage: true,
      authenticated_schema_usage: true,
    });

    expect(
      evaluate([publicExec], exceptionList([], {})).map(
        (f) => `${f.code} ${f.function}`,
      ),
    ).toEqual(["DEFINER_CALLER_CHECK_MISSING public.open_to_public()"]);
  });

  it("fails stale exceptions when the function is removed, no longer a definer, closed to request roles, or now calls a helper", () => {
    const evaluate = api.evaluateDefinerCallerChecks!;
    const fn = "public.old_lookup(p_host text)";
    const list = exceptionList([exceptionEntry(fn)]);

    expect(
      evaluate([], list).map((f) => `${f.code} ${f.function}`),
      "removed function",
    ).toEqual([`DEFINER_CALLER_EXCEPTION_STALE ${fn}`]);

    expect(
      evaluate([definerRow(fn, "SELECT 1;", { definer: false })], list).map(
        (f) => `${f.code} ${f.function}`,
      ),
      "converted to invoker",
    ).toEqual([`DEFINER_CALLER_EXCEPTION_STALE ${fn}`]);

    expect(
      evaluate(
        [
          definerRow(fn, "SELECT 1;", {
            public_execute: false,
            anon_execute: false,
            authenticated_execute: false,
          }),
        ],
        list,
      ).map((f) => `${f.code} ${f.function}`),
      "closed to request roles",
    ).toEqual([`DEFINER_CALLER_EXCEPTION_STALE ${fn}`]);

    expect(
      evaluate([definerRow(fn, "SELECT authz.current_tenant_id();")], list).map(
        (f) => `${f.code} ${f.function}`,
      ),
      "now calls an approved helper",
    ).toEqual([`DEFINER_CALLER_EXCEPTION_STALE ${fn}`]);
  });

  it("fails malformed, duplicate, unknown-group and unused-group exception lists", () => {
    const evaluate = api.evaluateDefinerCallerChecks!;
    const fn = "public.lookup(p_host text)";

    expect(
      evaluate(
        [definerRow(fn, "SELECT 1;")],
        new Error(`${EXCEPTIONS_PATH}: ENOENT`),
      ).map((f) => f.code),
    ).toEqual([
      "DEFINER_CALLER_EXCEPTION_INVALID",
      "DEFINER_CALLER_CHECK_MISSING",
    ]);

    expect(
      evaluate(
        [definerRow(fn, "SELECT 1;")],
        exceptionList([exceptionEntry(fn, { group: "missing-group" })]),
      ).map((f) => f.code),
    ).toContain("DEFINER_CALLER_EXCEPTION_INVALID");

    expect(
      evaluate(
        [definerRow(fn, "SELECT 1;")],
        exceptionList([exceptionEntry(fn)], {
          "public-lookup": "Used group.",
          "unused-group": "Unused group.",
        }),
      ).map((f) => `${f.code} ${f.function}`),
    ).toEqual([`DEFINER_CALLER_EXCEPTION_INVALID ${EXCEPTIONS_PATH}`]);

    expect(
      evaluate(
        [definerRow(fn, "SELECT 1;")],
        exceptionList([exceptionEntry(fn), exceptionEntry(fn)]),
      ).map((f) => `${f.code} ${f.function}`),
    ).toEqual([`DEFINER_CALLER_EXCEPTION_INVALID ${fn}`]);
  });
});

describe("the reviewed definer caller-check exceptions file", () => {
  it("lists every current legitimate no-caller definer once with a non-empty group and one-sentence reason", () => {
    expect(existsSync(EXCEPTIONS_PATH)).toBe(true);
    const doc = readExceptions();
    expect(doc.description.trim()).not.toBe("");

    for (const text of Object.values(doc.reasons)) {
      expect(text.trim()).not.toBe("");
    }

    expect(new Set(doc.entries.map((e) => e.group))).toEqual(
      new Set(Object.keys(doc.reasons)),
    );
    expect(new Set(doc.entries.map((e) => e.function)).size).toBe(
      doc.entries.length,
    );

    for (const entry of doc.entries) {
      expect(entry.reason.trim()).not.toBe("");
    }
  });

  it("allows removal but no new or repurposed exception relative to origin/develop", (ctx) => {
    const base = "origin/develop";

    const listing = spawnSync(
      "git",
      ["ls-tree", "--name-only", base, "--", EXCEPTIONS_PATH],
      { encoding: "utf-8" },
    );

    if (listing.status !== 0) {
      expect(
        process.env.GITHUB_ACTIONS,
        "CI must have origin/develop",
      ).not.toBe("true");
      ctx.skip("no origin/develop in this checkout");

      return;
    }

    const current = readExceptions().entries;

    if (!listing.stdout.trim()) {
      expect(current).toHaveLength(12);

      return;
    }

    const previous = (
      JSON.parse(
        execFileSync("git", ["show", `${base}:${EXCEPTIONS_PATH}`], {
          encoding: "utf-8",
        }),
      ) as ExceptionsDoc
    ).entries;

    const allowed = new Set(previous.map((e) => e.function));
    const added = current.filter((e) => !allowed.has(e.function));
    expect(added).toEqual([]);
  });

  it("holds in evaluateTenantRlsCatalog from CATALOG_RULES_SINCE.DEFINER_CALLER_CHECK onward and skips earlier replays", () => {
    const since = api.CATALOG_RULES_SINCE.DEFINER_CALLER_CHECK;
    expect(since).toBe("20270149010000");
    expect(
      readdirSync("supabase/migrations").filter((f) =>
        f.startsWith(`${since}_`),
      ),
    ).toEqual(["20270149010000_a7b_one_admission_read.sql"]);

    const runAt = (appliedThrough?: string) =>
      api.evaluateTenantRlsCatalog(
        minimalSnapshot({
          callable_definers: [
            definerRow("public.missing_check()", "SELECT 1;"),
            definerRow("public.with_check()", "SELECT auth.uid();"),
          ],
        }),
        { entries: [] },
        { entries: [] },
        { entries: [] },
        [],
        undefined,
        [],
        { entries: [], reviewed: {} },
        undefined,
        undefined,
        appliedThrough,
        exceptionList([], {}),
      );

    const before = runAt("20261126190000");
    expect(
      before.failures.filter((f) => f.code.startsWith("DEFINER_CALLER_")),
    ).toEqual([]);
    expect(before.counts.definerCallerChecks).toBeUndefined();

    for (const version of [since, "20270199000000", undefined]) {
      const held = runAt(version);
      expect(
        held.failures
          .filter((f) => f.code.startsWith("DEFINER_CALLER_"))
          .map((f) => `${f.code} ${f.function}`),
        String(version),
      ).toEqual(["DEFINER_CALLER_CHECK_MISSING public.missing_check()"]);
      expect(held.counts.definerCallerChecks, String(version)).toEqual({
        judged: 2,
        passing: 1,
        excepted: 0,
      });
    }
  });
});

describe("storage policy rule: every request-role storage.objects policy names its bucket and binds a tenant path segment", () => {
  it("is exception-free and ships no storage-policy-exceptions.json file", () => {
    expect(existsSync(STORAGE_EXCEPTIONS_PATH)).toBe(false);
    expect(typeof api.evaluateStoragePolicies).toBe("function");
    expect(typeof api.storagePolicyExpressionScoped).toBe("function");
  });

  it("passes all eight live storage.objects policy shapes copied from the migrated catalog", () => {
    const evaluate = api.evaluateStoragePolicies!;
    expect(evaluate(LIVE_STORAGE_POLICIES)).toEqual([]);
  });

  it("passes a multi-bucket ARRAY literal combined with the tenant path-segment binding", () => {
    const evaluate = api.evaluateStoragePolicies!;

    const multi = storagePolicy(
      "shared media select",
      "SELECT",
      `((bucket_id = ANY (ARRAY['profiles'::text, 'document-uploads'::text])) AND ${TENANT_SEGMENT_EXPR})`,
      null,
    );

    expect(evaluate([multi])).toEqual([]);
  });

  it("fails an unscoped gift-files SELECT policy naming the policy", () => {
    const evaluate = api.evaluateStoragePolicies!;

    const unscoped = storagePolicy(
      "probe_gift_files_read",
      "SELECT",
      "(bucket_id = 'gift-files'::text)",
      null,
    );

    const failures = evaluate([unscoped]);
    expect(failures.map((f) => `${f.code} ${f.table}`)).toEqual([
      "STORAGE_POLICY_UNSCOPED storage.objects",
    ]);
    expect(failures[0]!.detail).toContain('policy "probe_gift_files_read"');
    expect(failures[0]!.detail).toContain("authz.caller_tenant_ids()");
  });

  it("fails a policy that names a bucket without a tenant segment, or binds a tenant segment without a named bucket", () => {
    const evaluate = api.evaluateStoragePolicies!;

    const bucketOnly = storagePolicy(
      "bucket only",
      "SELECT",
      "((bucket_id = 'profiles'::text) AND (owner = ( SELECT auth.uid() AS uid)))",
      null,
    );

    const tenantOnly = storagePolicy(
      "tenant only",
      "SELECT",
      `((owner = ( SELECT auth.uid() AS uid)) AND ${TENANT_SEGMENT_EXPR})`,
      null,
    );

    const failures = evaluate([bucketOnly, tenantOnly]);
    expect(failures.map((f) => f.code)).toEqual([
      "STORAGE_POLICY_UNSCOPED",
      "STORAGE_POLICY_UNSCOPED",
    ]);
    expect(failures[0]!.detail).toContain('policy "bucket only"');
    expect(failures[1]!.detail).toContain('policy "tenant only"');
    expect(failures[1]!.detail).toContain("bucket_id");
  });

  it("fails OR bypasses, non-literal buckets, negations, looser path helpers and incomplete UPDATE or ALL predicates", () => {
    const evaluate = api.evaluateStoragePolicies!;
    const validExpr = `((bucket_id = 'profiles'::text) AND ${TENANT_SEGMENT_EXPR})`;

    const badCases = [
      storagePolicy(
        "or bypass",
        "SELECT",
        `(${validExpr} OR (bucket_id = 'gift-files'::text))`,
        null,
      ),
      storagePolicy(
        "non-literal bucket",
        "SELECT",
        `((bucket_id = name) AND ${TENANT_SEGMENT_EXPR})`,
        null,
      ),
      storagePolicy(
        "empty bucket",
        "SELECT",
        `((bucket_id = ''::text) AND ${TENANT_SEGMENT_EXPR})`,
        null,
      ),
      storagePolicy(
        "negated bucket",
        "SELECT",
        `((bucket_id <> 'gift-files'::text) AND ${TENANT_SEGMENT_EXPR})`,
        null,
      ),
      storagePolicy(
        "not in tenant",
        "SELECT",
        "((bucket_id = 'profiles'::text) AND ((string_to_array(name, '/'::text))[2] NOT IN ( SELECT (t.t)::text AS t FROM authz.caller_tenant_ids() t(t))))",
        null,
      ),
      storagePolicy(
        "looser split_part",
        "SELECT",
        "((bucket_id = 'profiles'::text) AND (split_part(name, '/'::text, 2) IN ( SELECT (t.t)::text AS t FROM authz.caller_tenant_ids() t(t))))",
        null,
      ),
      storagePolicy(
        "insert unscoped check",
        "INSERT",
        null,
        "(bucket_id = 'profiles'::text)",
      ),
      storagePolicy("select missing using", "SELECT", null, null),
      storagePolicy(
        "update unscoped check",
        "UPDATE",
        validExpr,
        "(bucket_id = 'profiles'::text)",
      ),
      storagePolicy(
        "update unscoped using",
        "UPDATE",
        "(bucket_id = 'profiles'::text)",
        validExpr,
      ),
      storagePolicy(
        "all unscoped check",
        "ALL",
        validExpr,
        "(bucket_id = 'profiles'::text)",
      ),
    ];

    for (const bad of badCases) {
      const failures = evaluate([bad]);
      expect(
        failures.map((f) => `${f.code} ${f.table}`),
        bad.policy,
      ).toEqual(["STORAGE_POLICY_UNSCOPED storage.objects"]);
      expect(failures[0]!.detail, bad.policy).toContain(
        `policy "${bad.policy}"`,
      );
    }
  });

  it("judges anon, PUBLIC and inherited request-role policies, and ignores service_role-only or non-storage.objects policies", () => {
    const evaluate = api.evaluateStoragePolicies!;

    const ignored = [
      storagePolicy(
        "service_role internal",
        "SELECT",
        "(bucket_id = 'gift-files'::text)",
        null,
        { roles: ["service_role"], reaches_request_role: false },
      ),
      storagePolicy("other table", "SELECT", "true", null, {
        schema: "public",
        table: "donors",
      }),
    ];

    expect(evaluate(ignored)).toEqual([]);

    const judged = [
      storagePolicy(
        "anon leak",
        "SELECT",
        "(bucket_id = 'gift-files'::text)",
        null,
        { roles: ["anon"], reaches_request_role: true },
      ),
      storagePolicy(
        "public leak",
        "SELECT",
        "(bucket_id = 'gift-files'::text)",
        null,
        { roles: ["public"], reaches_request_role: true },
      ),
      storagePolicy(
        "inherited role leak",
        "SELECT",
        "(bucket_id = 'gift-files'::text)",
        null,
        { roles: ["custom_reader"], reaches_request_role: true },
      ),
    ];

    expect(evaluate(judged).map((f) => f.code)).toEqual([
      "STORAGE_POLICY_UNSCOPED",
      "STORAGE_POLICY_UNSCOPED",
      "STORAGE_POLICY_UNSCOPED",
    ]);
  });

  it("runs inside evaluateTenantRlsCatalog from CATALOG_RULES_SINCE.STORAGE_POLICY_TENANT_SCOPE onward and updates counts and summary", () => {
    const since = api.CATALOG_RULES_SINCE.STORAGE_POLICY_TENANT_SCOPE;
    expect(since).toBe("20261119135300");

    const pass = api.evaluateTenantRlsCatalog(
      minimalSnapshot({ every_policy: LIVE_STORAGE_POLICIES }),
      { entries: [] },
      { entries: [] },
      { entries: [] },
      [],
      undefined,
      [],
      { entries: [], reviewed: {} },
    );

    expect(pass.failures).toEqual([]);
    expect(pass.counts.storagePolicies).toEqual({ judged: 8 });
    expect(api.formatTenantRlsCatalogSummary(pass)).toContain(
      "8 storage.objects",
    );

    const fail = api.evaluateTenantRlsCatalog(
      minimalSnapshot({
        every_policy: [
          ...LIVE_STORAGE_POLICIES,
          storagePolicy(
            "probe_gift_files_read",
            "SELECT",
            "(bucket_id = 'gift-files'::text)",
            null,
          ),
        ],
      }),
      { entries: [] },
      { entries: [] },
      { entries: [] },
      [],
      undefined,
      [],
      { entries: [], reviewed: {} },
    );

    expect(
      fail.failures
        .filter((f) => f.code === "STORAGE_POLICY_UNSCOPED")
        .map((f) => f.detail),
    ).toEqual([expect.stringContaining('policy "probe_gift_files_read"')]);
  });
});
