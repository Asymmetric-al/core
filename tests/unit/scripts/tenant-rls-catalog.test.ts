import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";

import { assert, describe, expect, it, test } from "vitest";
import { z } from "zod";

import keyExceptions from "../../../docs/security/tenant-key-exceptions.json";
import { CAPABILITY_REGISTRY } from "../../../packages/auth/capabilities/registry";
import { EXCLUDED_SCHEMA_PATTERN } from "../../../scripts/release/schema-fingerprint.mjs";
import keys from "../../../scripts/verify/command-capabilities.json";
import {
  ownMinistryEntries,
  ownMinistryExceptions,
  WORKER_WRAPPER_ANCHOR_LOOKUPS,
  preMembershipEntries,
  reviewedOwnMinistry,
  reviewedPreMembership,
  preMembershipExceptions,
} from "../../../scripts/verify/command-entry-boundaries.mjs";
import * as entryBoundaries from "../../../scripts/verify/command-entry-boundaries.mjs";
import * as tenantRlsCatalog from "../../../scripts/verify/tenant-rls-catalog.mjs";
import {
  PARENT_SCOPED_TABLES,
  POSTED_IMMUTABLE_TABLES,
  TENANT_RLS_CATALOG_SQL,
  evaluatePostedMigrationSources,
  evaluateTenantRlsCatalog,
  formatTenantRlsCatalogSummary,
  perRowLookups,
  splitTopLevel,
  laneCheckProblem,
  stripParens,
  tenantBound,
} from "../../../scripts/verify/tenant-rls-catalog.mjs";
import {
  OWN_MINISTRY_HELPERS,
  ownMinistryCommandRows,
  ownMinistryHelperRows,
} from "../../fixtures/own-ministry-commands";
import {
  latestBody,
  preMembershipCommandRows,
} from "../../fixtures/pre-membership-commands";

const catalogFailures = z.array(
  z.looseObject({
    code: z.string(),
    table: z.string().optional(),
    function: z.string().optional(),
    detail: z.string(),
  }),
);

function compareNames(a: string, b: string) {
  if (a === b) {
    return 0;
  }

  return a < b ? -1 : 1;
}

test("allows the reviewed CMS tenant-key debt to shrink, never to grow", () => {
  const original = new Set([
    "cms.cms_users",
    "cms.media",
    "cms.ministry_updates",
    "cms.missionary_giving_pages",
    "cms.missionary_profiles",
    "cms.navigation",
    "cms.page_templates",
    "cms.pages",
    "cms.project_pages",
  ]);

  expect(keyExceptions.reason.trim()).not.toBe("");
  expect(new Set(keyExceptions.tables).size).toBe(keyExceptions.tables.length);
  expect(keyExceptions.tables.filter((name) => !original.has(name))).toEqual(
    [],
  );
});

const table = (
  name: string,
  over: { tenant?: boolean; policies?: number; owner_bypass?: boolean } = {},
) => ({
  table: name,
  tenant: true,
  rls: true,
  force: true,
  policies: 1,
  owner: "postgres",
  owner_bypass: true,
  ...over,
});

/** A compliant SECURITY DEFINER row: fixed empty search path, no PUBLIC or anon EXECUTE. */
const definer = (
  fn: string,
  owner = "postgres",
  bypass = true,
  over: {
    search_path?: string | null;
    anon_execute?: boolean;
    public_execute?: boolean;
    authenticated_execute?: boolean;
    volatility?: string;
  } = {},
) => ({
  function: fn,
  schema: fn.split(".")[0],
  owner,
  owner_bypass: bypass,
  search_path: '""',
  volatility: "v",
  public_execute: false,
  anon_execute: false,
  ...over,
});

/** The body of a human entry point that follows the convention. */
const HUMAN_BODY = `
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'people.manage_members');
  RETURN NULL;
END;
`;

/** The body of a platform command that follows the convention. */
const PLATFORM_BODY = `
DECLARE
  v_operator uuid := platform.require_operator();
BEGIN
  RETURN pg_catalog.jsonb_build_object('operator', v_operator);
END;
`;

type CommandOverrides = {
  owner?: string;
  authenticated?: boolean;
  service_role?: boolean;
  definer?: boolean;
  public_execute?: boolean;
  anon?: boolean;
  body?: string;
  language?: string;
};

/** A command-schema function row; compliant worker entry point by default. */
const command = (fn: string, over: CommandOverrides = {}) => ({
  function: fn,
  schema: fn.split(".")[0],
  owner: "tenant_guard",
  definer: true,
  authenticated: false,
  service_role: true,
  anon: false,
  public_execute: false,
  language: "plpgsql",
  body: "BEGIN PERFORM tenant_guard.enter(p_tenant_id); END;",
  ...over,
});

/** A compliant human entry point row. */
const human = (fn: string, over: CommandOverrides = {}) =>
  command(fn, {
    authenticated: true,
    service_role: false,
    body: HUMAN_BODY,
    ...over,
  });

/** A compliant platform command row. */
const platformCommand = (fn: string, over: CommandOverrides = {}) =>
  command(fn, {
    owner: "postgres",
    authenticated: true,
    service_role: false,
    body: PLATFORM_BODY,
    ...over,
  });

type WrapperOverrides = {
  definer?: boolean;
  search_path?: string | null;
  authenticated?: boolean;
  service_role?: boolean;
  public_execute?: boolean;
  anon?: boolean;
  language?: string;
};

/** A function outside the command schemas whose body calls into them; compliant service-key wrapper by default. */
const wrapper = (fn: string, body: string, over: WrapperOverrides = {}) => ({
  function: fn,
  schema: fn.split(".")[0],
  definer: false,
  search_path: '""',
  body,
  authenticated: false,
  anon: false,
  public_execute: false,
  service_role: false,
  ...over,
});

/** A table or column grant row as the catalog query reports one that no policy admits. */
const grant = (
  relation: string,
  grantee: string,
  privilege: string,
  over: { kind?: string; column?: string | null } = {},
) => ({ relation, column: null, kind: "r", grantee, privilege, ...over });

const listed = (...tables: string[]) => ({
  entries: tables.map((t) => ({ table: t, outcome: "deny_by_default" })),
});

const allow = (...fns: string[]) => ({
  entries: fns.map((f) => ({
    function: f,
    reason: "fixture",
    reviewed_by: "x",
  })),
});

describe("WP4 command boundaries", () => {
  it("pins the complete pre-membership list and its independent review (D-18, AL-2671 N4 1b: the acceptance's reviewed digest moves with issue 2877 item 1 and issue 2835 items 3, 6 and 11, and again with its fix round's R4 and R5; AL-2678 WP5 rest 2a: the claim redemption's reviewed digest moves with item zero (b) and fix round F4 of pull request 2859, which take the donor writer's lock and offer a linked login's pair to staff; WP5 rest 2b: it moves again with issue 2835's first item of 28 November, READ COMMITTED only; and the invitation acceptance's digest and reason move with invariant 11, a worker invitation's acceptance under the writer's rule; AL-2678 WP5 claim A: the claim start's and redemption's digests and reasons move with the claim's proof, the start's supersession under the writer's lock tried without waiting, and the redemption's lock on the donor's address; and again with its fix round: the proof kept in a private table, the start's supersession that never waits on the token step, and a worker row counting as linked only when another login holds it; AL-2671 donor logins: both move again, for a login that does not serve the organization)", () => {
    expect(preMembershipEntries.map((entry) => entry.function)).toEqual([
      "tenant_guard.accept_membership_invitation(p_selector text, p_verifier text)",
      "tenant_guard.start_account_claim(p_tenant_id uuid)",
      "tenant_guard.redeem_account_claim(p_tenant_id uuid, p_token text)",
    ]);
    expect(
      Object.fromEntries(
        Object.entries(reviewedPreMembership).map(([name, pin]) => [
          name,
          pin.digest,
        ]),
      ),
    ).toEqual({
      "tenant_guard.accept_membership_invitation(p_selector text, p_verifier text)":
        "86136039e0f32c83e340f13d3da1a4aa88d1e93cd87d4c6c7f9ac16bcfd767ef",
      "tenant_guard.start_account_claim(p_tenant_id uuid)":
        "5a7f5d4b86788e6aa64924424e1e08ce3a56b559486e1f6a9e8eb7db1c6ec12d",
      "tenant_guard.redeem_account_claim(p_tenant_id uuid, p_token text)":
        "a1c7cc0fdc9e3e9a660a9f2f024acd5a4aa534d8b2259355911e90c8af361c9c",
    });
    expect(
      reviewedPreMembership[
        "tenant_guard.accept_membership_invitation(p_selector text, p_verifier text)"
      ]?.reason,
    ).toBe(
      "AL-2676 WP3c R1/R14/R15: invitation acceptance admits a non-operator caller who holds no membership yet after refusing platform operators and issuer self-acceptance and verifying selector, constant-time verifier digest, live status, expiry, and confirmed non-deleted email via private.resolve_invitation_for_caller before tenant_guard.enter or any lock; AL-2678 WP5 rest part B (invariant 11): an invitation naming a worker's Party is accepted only at READ COMMITTED (25001), under the donor writer's lock taken after the organization's row and before the caller's memberships, and ties the login to that worker through private.accept_worker_invitation, refusing a worker with a login (55006) and a login tied to another Party there (21000); AL-2671 N4 1b (issue 2877 item 1, issue 2835 items 3, 6 and 11): when the request's x-asym-tenant names an organization (the verified name's, with the switch on), another organization's invitation is refused (42501) before tenant_guard.enter; a retry by the login that accepted, also one that overlapped the first (after the invitation's locked read, an invitation no longer issued asks the reader before it refuses), is answered as the first through private.accepted_invitation_answer while the membership it names is active, the organization is active and a worker invitation's login is still tied to that worker (fix round R4 and R5); a Party invitation's READ COMMITTED check precedes the organization's lock; and an active same-role membership is kept when the worker is tied",
    );

    for (const entry of preMembershipEntries) {
      expect(reviewedPreMembership[entry.function]?.reason).toBe(entry.reason);
    }
  });

  it("fails the gate when an unreviewed pre-membership entry is planted", () => {
    const plantedName = "tenant_guard.unreviewed_pre_member(p_token text)";

    const plantedRow = human(plantedName, {
      body: "BEGIN PERFORM tenant_guard.enter(p_tenant_id); RETURN NULL; END;",
    });

    const plantedEntry = {
      function: plantedName,
      reason: "planted unreviewed entry",
    };

    const res = preMembershipExceptions(
      [plantedRow],
      [...preMembershipEntries, plantedEntry],
      reviewedPreMembership,
    );

    expect(res.allowed.has(plantedName)).toBe(false);
    expect(res.failures).toContainEqual(
      expect.objectContaining({
        code: "COMMAND_EXCEPTION_UNREVIEWED",
        function: plantedName,
      }),
    );
    expect(
      codes(
        evaluateTenantRlsCatalog(
          {
            tables: [],
            definers: [],
            commands: [plantedRow],
            wrappers: [],
            grants: [],
            policies: [],
            published: [],
          },
          listed(),
          allow(),
          { entries: [] },
          undefined,
          undefined,
          [],
        ),
      ),
    ).toContain(`COMMAND_HUMAN_NO_PREAMBLE ${plantedName}`);
  });

  it("uses exactly the capability registry's sorted keys", () =>
    expect(keys).toEqual(Object.keys(CAPABILITY_REGISTRY).sort(compareNames)));

  it("admits only reviewed exceptions with matching names, reasons, bodies and lane", () => {
    const name = "tenant_guard.example(p_tenant_id uuid)";
    const row = human(name);
    const entry = { function: name, reason: "fixture: no prior membership" };

    const reviewed = {
      [name]: {
        reason: entry.reason,
        digest: createHash("sha256").update(HUMAN_BODY.trim()).digest("hex"),
      },
    };

    expect(preMembershipExceptions([row], [entry]).allowed.size).toBe(0);
    expect(
      preMembershipExceptions([row], [entry], reviewed).allowed.has(name),
    ).toBe(true);

    for (const invalid of [
      preMembershipExceptions([], [entry], reviewed),
      preMembershipExceptions(
        [row],
        [{ ...entry, reason: "different" }],
        reviewed,
      ),
      preMembershipExceptions(
        [{ ...row, body: "BEGIN RETURN; END;" }],
        [entry],
        reviewed,
      ),
      preMembershipExceptions(
        [{ ...row, service_role: true }],
        [entry],
        reviewed,
      ),
      preMembershipExceptions([row], [entry, entry], reviewed),
    ]) {
      expect(invalid.failures).toHaveLength(1);
    }
  });

  it("admits only reviewed import readers with the exact assignment check", () => {
    const name =
      "tenant_guard.read_data_import(p_tenant_id uuid, p_import_id uuid)";

    const body = `BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, NULL);
  PERFORM tenant_guard.require_import_reader(v_ctx);
  RETURN NULL;
END;`;

    const helper = command(
      "tenant_guard.require_import_reader(p_ctx tenant_guard.command_context)",
      {
        owner: "postgres",
        definer: false,
        service_role: false,
        body: `BEGIN
  IF (authz.assignment_capabilities(p_ctx.assignment_id) && ARRAY['imports.prepare', 'imports.view']) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the selected assignment does not hold the capability this command requires'
      USING ERRCODE = '42501';
  END IF;
END;`,
      },
    );

    const judge = (entry: string, sql: string, helpers: (typeof helper)[]) =>
      codes(
        evaluate([], listed(), [], [human(entry, { body: sql }), ...helpers]),
      );

    expect(judge(name, body, [helper])).toEqual([]);

    for (const answer of [
      judge(name, body, []),
      judge(name, body, [
        { ...helper, body: helper.body.replace("imports.view", "imports.run") },
      ]),
      judge(name, body.replace("PERFORM", "RETURN NULL; PERFORM"), [helper]),
      judge(name, body.replace("reader(v_ctx)", "reader(other)"), [helper]),
    ]) {
      expect(answer).toContain(`COMMAND_CAPABILITY ${name}`);
    }

    expect(
      judge(
        name,
        body.replace("END;", "EXCEPTION WHEN OTHERS THEN RETURN NULL; END;"),
        [helper],
      ),
    ).toContain(`COMMAND_HUMAN_NO_PREAMBLE ${name}`);

    const other = "tenant_guard.other(p_tenant_id uuid)";

    expect(judge(other, body, [helper])).toContain(
      `COMMAND_CAPABILITY ${other}`,
    );
  });

  it("does not exempt a changed assignment reader by name alone", () => {
    const name = "tenant_guard.resolve_command_assignment(p_tenant_id uuid)";
    expect(
      codes(
        evaluate(
          [],
          listed(),
          [],
          [
            human(name, {
              body: "BEGIN PERFORM tenant_guard.begin_human_command(p_tenant_id); RETURN; END;",
            }),
          ],
        ),
      ),
    ).toContain(`COMMAND_CAPABILITY ${name}`);
  });

  it.each([
    "p_tenant_id",
    "p_tenant_id, 'missing.key'",
    "p_tenant_id, p_capability",
  ])("requires a registered literal before a membership write (%s)", (args) => {
    const body = `BEGIN PERFORM tenant_guard.begin_human_command(${args}); UPDATE authz.memberships SET updated_at=now() WHERE false; END;`;
    expect(
      codes(
        evaluate(
          [],
          listed(),
          [],
          [human("tenant_guard.edit(uuid)", { body })],
        ),
      ),
    ).toContain("COMMAND_CAPABILITY tenant_guard.edit(uuid)");
  });

  it.each([
    { owner: "postgres" },
    { definer: false },
    { body: "BEGIN RETURN; END;" },
    {
      body: "DECLARE v uuid := private.load(); BEGIN PERFORM tenant_guard.enter(p_tenant_id); END;",
    },
  ])("rejects a service-callable helper without protected entry %j", (over) => {
    expect(
      codes(
        evaluate(
          [],
          listed(),
          [],
          [command("tenant_guard.helper(uuid)", over)],
        ),
      ),
    ).toContain("COMMAND_HELPER_EXPOSED tenant_guard.helper(uuid)");
  });

  it("rejects service EXECUTE on a wrapper of human commands alone", () => {
    expect(
      codes(
        evaluate(
          [],
          listed(),
          [],
          [human("tenant_guard.edit(uuid)")],
          allow(),
          {
            wrappers: [
              wrapper("public.edit(uuid)", "SELECT tenant_guard.edit(p)", {
                service_role: true,
              }),
            ],
          },
        ),
      ),
    ).toContain("WRAPPER_GRANTS_HUMAN public.edit(uuid)");
  });

  // Fix check G5: every signed-in command is a human target, a platform
  // command as much as a tenant_guard one, alone or beside a worker.
  it.each([
    ["alone", "SELECT platform.block(p)"],
    [
      "beside a worker",
      "SELECT platform.block(p); SELECT tenant_guard.work(p)",
    ],
  ])(
    "rejects service EXECUTE on a wrapper of a signed-in platform command %s",
    (_name, body) => {
      expect(
        codes(
          evaluate(
            [],
            listed(),
            [],
            [
              platformCommand("platform.block(uuid)"),
              command("tenant_guard.work(uuid)"),
            ],
            allow(),
            {
              wrappers: [
                wrapper("public.block(uuid)", body, { service_role: true }),
              ],
            },
          ),
        ),
      ).toContain("WRAPPER_GRANTS_HUMAN public.block(uuid)");
    },
  );

  it("judges the repository's reviewed pre-membership list unless told otherwise (D-18, AL-2678: the list is no longer empty, so the synthetic catalogs of this file judge an empty one, and this case judges the real one; AL-2680 fix round C3: with the own-ministry lane's two pinned helpers)", () => {
    const empty = {
      tables: [],
      definers: [],
      wrappers: [],
      grants: [],
      policies: [],
      published: [],
    };

    expect(
      codes(
        evaluateTenantRlsCatalog(
          { ...empty, commands: [] },
          listed(),
          undefined,
          undefined,
          undefined,
          undefined,
          [],
        ),
      ).sort(compareNames),
    ).toEqual(
      [
        ...preMembershipEntries.map((entry) => entry.function),
        ...ownMinistryEntries.map((entry) => entry.function),
        ...OWN_MINISTRY_HELPERS,
      ]
        .map((fn) => `COMMAND_EXCEPTION_UNREVIEWED ${fn}`)
        .sort(compareNames),
    );
    expect(
      evaluateTenantRlsCatalog(
        {
          ...empty,
          commands: [
            ...preMembershipCommandRows(),
            ...ownMinistryCommandRows(),
            ...ownMinistryHelperRows(),
          ],
        },
        listed(),
        undefined,
        undefined,
        undefined,
        undefined,
        [],
      ).failures,
    ).toEqual([]);
    expect(codes(evaluate([]))).toEqual([]);
  });
});

const evaluate = (
  tables: object[],
  exceptions: unknown = listed(),
  definers: object[] = [],
  commands: object[] = [],
  anonAllowlist: unknown = allow(),
  more: {
    cms?: object[];
    wrappers?: object[];
    grants?: object[];
    policies?: object[];
    tenant_helpers?: object[];
    published?: string[];
    policyExceptions?: unknown;
    serviceRole?: object[];
    serviceRoleSchemas?: string[];
    serviceRoleExceptions?: unknown;
    ownMinistry?: unknown;
    anchorFunctions?: object[];
    authenticatedDefiners?: string[];
    appliedThrough?: string | number;
  } = {},
) =>
  evaluateTenantRlsCatalog(
    {
      tables,
      definers,
      commands,
      cms: more.cms,
      wrappers: more.wrappers ?? [],
      grants: more.grants ?? [],
      policies: more.policies ?? [],
      tenant_helpers: more.tenant_helpers,
      published: more.published ?? [],
      service_role_grants: more.serviceRole ?? [],
      service_role_schemas: more.serviceRoleSchemas ?? [],
      anchor_functions: more.anchorFunctions ?? [],
    },
    exceptions,
    anonAllowlist,
    more.policyExceptions ?? { entries: [] },
    [],
    more.serviceRoleExceptions ?? { entries: [] },
    [],
    more.ownMinistry ?? { entries: [], reviewed: {} },
    undefined,
    more.authenticatedDefiners,
    more.appliedThrough,
  );

const codes = (result: ReturnType<typeof evaluate>) =>
  result.failures.map(
    (f: { code: string; table?: string; function?: string }) =>
      `${f.code} ${f.table ?? f.function ?? "-"}`,
  );

describe("Payload catalog", () => {
  const owner = "cms_owner";

  const cms = [
    { kind: "schema", name: "cms", owner },
    { kind: "role", name: owner, bypass: false },
    { kind: "role", name: "cms_runtime", bypass: false },
  ];

  const judge = (rows: object[]) =>
    codes(evaluate([], listed(), [], [], allow(), { cms: rows }));

  it("allows the empty schema before Payload, scoped tables and reviewed bookkeeping", () => {
    expect(judge(cms)).toEqual([]);
    expect(
      judge([
        ...cms,
        { kind: "table", name: "cms.pages", scoped: true, owner },
        { kind: "table", name: "cms.payload_migrations", scoped: false, owner },
        {
          kind: "grant",
          name: "cms.pages",
          grantee: "cms_runtime",
          privilege: "SELECT",
        },
      ]),
    ).toEqual([]);
  });

  it.each([
    "anon",
    "authenticated",
    "service_role",
    "tenant_guard",
    "PUBLIC",
    "unexpected",
  ])("rejects grants to %s", (grantee) => {
    expect(
      judge([
        ...cms,
        { kind: "grant", name: "cms.pages", grantee, privilege: "SELECT" },
      ]),
    ).toEqual(["CMS_GRANT cms.pages"]);
  });

  it.each(["cms_owner", "cms_runtime"])(
    "rejects bypass or a missing role for %s",
    (role) => {
      expect(
        judge(
          cms.map((row) =>
            row.name === role ? { ...row, bypass: true } : row,
          ),
        ),
      ).toEqual([`CMS_ROLE ${role}`]);
      expect(judge(cms.filter((row) => row.name !== role))).toEqual([
        `CMS_ROLE ${role}`,
      ]);
    },
  );

  it("distinguishes an absent CMS role from one with privileged attributes", () => {
    const extra = { kind: "role", name: "cms_runtime", bypass: true };
    const without = cms.filter((row) => row.name !== extra.name);

    const details = (rows: object[]) =>
      z
        .object({ detail: z.string() })
        .parse(
          evaluate([], listed(), [], [], allow(), { cms: rows }).failures[0],
        ).detail;

    expect(details(without)).toMatch(/missing/i);
    expect(details([...without, extra])).toMatch(/superuser or BYPASSRLS/i);
  });

  it("does not accept an arbitrary table or relation suffix as organization scope", () => {
    expect(
      judge([
        ...cms,
        {
          kind: "table",
          name: "cms.new_rels",
          scoped: false,
          owner: "postgres",
        },
      ]),
    ).toEqual(["CMS_OWNER cms.new_rels", "CMS_TENANT_MISSING cms.new_rels"]);
  });
});

describe("evaluateTenantRlsCatalog", () => {
  it("passes a forced table with a policy and a listed zero-policy table, and counts them", () => {
    const plain = { tenant: false, rls: false, force: false, policies: 0 };

    const result = evaluate(
      [
        table("donors"),
        table("audit_backup", { policies: 0 }),
        table("plain", { ...plain, owner_bypass: false }),
      ],
      listed("audit_backup"),
      [definer("public.f()")],
      [human("tenant_guard.cmd(uuid)"), command("tenant_guard.work(uuid)")],
      allow(),
      {
        wrappers: [
          wrapper("public.cmd(uuid)", "SELECT tenant_guard.cmd(p_tenant_id);", {
            authenticated: true,
          }),
          wrapper("public.work(uuid)", "SELECT tenant_guard.work(p);"),
          // Mentions the schema but calls nothing in it: not counted as a
          // wrapper. Amended by council round 3 (lens 1 I2 (b); record D-18):
          // it was a definer with no search path, which passed because no
          // call parsed. A function that names a command schema is now held
          // to the wrapper rules whether or not a call parses, so this one is
          // an invoker with a fixed search path; the definer is failed in
          // "council round 3 (lens 1 I2)" below.
          wrapper("public.reads()", "SELECT kind FROM platform.environment;"),
        ],
      },
    );

    expect(result.failures).toEqual([]);
    // AL-2675 (WP2b, second release; record D-18): the counts gain the
    // signed-in policies of tenant tables and their reviewed exceptions, and
    // the summary line says what the new rules hold. Every count asserted
    // before is still asserted, with the same value.
    expect(result.counts).toEqual({
      tenant: 2,
      bySchema: { public: 2, authz: 0, private: 0, platform: 0 },
      withPolicy: 1,
      listed: 1,
      stale: 0,
      definers: 1,
      anonAllowed: 0,
      humanEntryPoints: 1,
      platformCommands: 0,
      wrappers: 2,
      tenantPolicies: 0,
      policyExceptions: 0,
    });
    expect(formatTenantRlsCatalogSummary(result)).toBe(
      "PASS: tenant RLS catalog gate: 2 tenant tables enabled and forced (1 with policies, 1 listed deny-by-default, 0 stale), public 2, authz 0, private 0, platform 0, 1 SECURITY DEFINER functions with RLS-bypassing owners, a fixed search path and no PUBLIC EXECUTE (0 anon-allowlisted); command lanes: 1 human entry points, 0 platform commands, 2 wrappers; no unadmitted table or column grant; 0 signed-in policies of tenant tables carry the request's tenant with each public policy lookup once a statement (0 reviewed exceptions), none reads the token claim, no signed-in write policy stands without the grant for its command, and no tenant table is published.",
    );
  });

  it("names a forced zero-policy tenant table whose entry is removed from the real exceptions file (D-18: AL-2671 ruling-pin-tax Q2: the unlisted check replaces the list's floor)", () => {
    const real = z
      .looseObject({ entries: z.array(z.looseObject({ table: z.string() })) })
      .parse(
        JSON.parse(
          readFileSync(
            "docs/security/rls-deny-by-default-exceptions.json",
            "utf-8",
          ),
        ),
      );

    const entry1 = real.entries[0];
    assert.isDefined(entry1);
    const removed = entry1.table;

    const result = evaluate(
      real.entries.map(({ table: name }) => ({
        ...table(name.slice(name.lastIndexOf(".") + 1), { policies: 0 }),
        schema: name.includes(".") ? name.split(".")[0] : "public",
      })),
      { ...real, entries: real.entries.slice(1) },
    );

    expect(codes(result)).toContain(`NO_POLICY_UNLISTED ${removed}`);
  });

  it.each(["authz", "platform", "private"])(
    "applies tenant posture and stale entries in %s",
    (schema) => {
      const row = { ...table("memberships"), schema };
      const name = `${schema}.memberships`;

      expect(
        codes(
          evaluate([
            {
              ...row,
              rls: false,
              force: false,
              policies: 0,
              owner_bypass: false,
            },
          ]),
        ),
      ).toEqual([
        `RLS_DISABLED ${name}`,
        `FORCE_MISSING ${name}`,
        `NO_POLICY_UNLISTED ${name}`,
        `OWNER_NO_BYPASS ${name}`,
      ]);
      expect(codes(evaluate([row], listed(name)))).toEqual([
        `STALE_HAS_POLICY ${name}`,
      ]);
      expect(
        codes(evaluate([{ ...row, tenant: false }], listed(name))),
      ).toEqual([`STALE_NOT_TENANT ${name}`]);
      expect(codes(evaluate([], listed(name)))).toEqual([
        `STALE_MISSING_TABLE ${name}`,
      ]);
    },
  );

  it("does not transfer exceptions or policies between namesakes", () => {
    const rows = [
      { ...table("memberships", { policies: 0 }), schema: "authz" },
      { ...table("memberships"), schema: "public" },
    ];

    const result = evaluate(rows, listed("authz.memberships"));

    expect(result.failures).toEqual([]);
    expect(result.counts.bySchema).toEqual({
      public: 1,
      authz: 1,
      private: 0,
      platform: 0,
    });
    expect(codes(evaluate(rows, listed("memberships")))).toEqual([
      "NO_POLICY_UNLISTED authz.memberships",
      "STALE_HAS_POLICY memberships",
    ]);
  });

  it.each([
    "public.t",
    "cms.t",
    "unlisted.t",
    "authz.",
    "private.t.extra",
    " t",
    "authz.T",
  ])("refuses a noncanonical exception %s", (name) => {
    expect(
      codes(evaluate([table("t", { policies: 0 })], listed("t", name))),
    ).toEqual([`EXCEPTIONS_MALFORMED ${name}`]);
  });

  it("requires a decision on a new tenant schema and leaves named exclusions alone", () => {
    const outside = [
      "auth",
      "storage",
      "cms",
      "extensions",
      "supabase_migrations",
      "document_cutover",
      "tenant_guard",
      "new_schema",
    ].map((schema) => ({ ...table("t"), schema, rls: false }));

    expect(
      codes(
        evaluate([
          ...outside,
          { ...table("other", { tenant: false }), schema: "new_schema" },
        ]),
      ),
    ).toEqual([
      "TENANT_SCHEMA_UNLISTED document_cutover.t",
      "TENANT_SCHEMA_UNLISTED tenant_guard.t",
      "TENANT_SCHEMA_UNLISTED new_schema.t",
    ]);
  });

  it("rejects ambiguous names and publication outside public", () => {
    expect(codes(evaluate([table("authz.memberships")]))).toEqual([
      "TABLE_NAME_AMBIGUOUS authz.memberships",
    ]);
    expect(
      codes(
        evaluate(
          [{ ...table("memberships"), schema: "authz" }],
          listed(),
          [],
          [],
          allow(),
          {
            published: ["authz.memberships"],
          },
        ),
      ),
    ).toEqual(["TENANT_TABLE_PUBLISHED authz.memberships"]);
  });

  it("uses the public scope only when replaying a historical prefix", () => {
    const rows = [{ ...table("memberships"), schema: "authz", force: false }];

    const historical = evaluate(
      [...rows, table("donors")],
      listed(),
      [],
      [],
      allow(),
      {
        appliedThrough: "20270357366615",
      },
    );

    expect(historical.ok).toBe(true);
    const summary = formatTenantRlsCatalogSummary(historical);
    expect(summary).toContain("public 1");
    expect(summary).not.toMatch(/(?:authz|private|platform) [0-9]/);

    expect(
      codes(
        evaluate(rows, listed("private.later"), [], [], allow(), {
          appliedThrough: "20270357366575",
        }),
      ),
    ).toEqual([]);
    expect(
      codes(
        evaluate(rows, listed(), [], [], allow(), {
          appliedThrough: "20270357366616",
        }),
      ),
    ).toEqual(["FORCE_MISSING authz.memberships"]);
  });

  it("reports every violated rule of one table with its own code", () => {
    const bad = { rls: false, force: false, policies: 0, owner: "app" };
    const result = evaluate([table("t", { ...bad, owner_bypass: false })]);
    expect(result.ok).toBe(false);
    expect(codes(result)).toEqual([
      "RLS_DISABLED t",
      "FORCE_MISSING t",
      "NO_POLICY_UNLISTED t",
      "OWNER_NO_BYPASS t",
    ]);
  });

  it("flags each kind of stale exception and counts them", () => {
    const result = evaluate(
      [table("has_policy"), table("not_tenant", { tenant: false })],
      listed("has_policy", "not_tenant", "dropped"),
    );

    expect(codes(result)).toEqual([
      "STALE_HAS_POLICY has_policy",
      "STALE_NOT_TENANT not_tenant",
      "STALE_MISSING_TABLE dropped",
    ]);
    expect(result.counts.stale).toBe(3);
  });

  it("exempts tenant_guard-owned definers in the tenant_guard schema only, and no other non-bypass owner", () => {
    const result = evaluate([], listed(), [
      definer("tenant_guard.owned()", "tenant_guard", false),
      definer("authz.f(uuid)", "app", false),
      definer("private.g()"),
      // AL-2674 council round 1 (A1): the exemption is bound to the schema.
      definer("public.guard_owned(uuid)", "tenant_guard", false),
    ]);

    expect(codes(result)).toEqual([
      "DEFINER_OWNER_NO_BYPASS authz.f(uuid)",
      "DEFINER_OWNER_NO_BYPASS public.guard_owned(uuid)",
    ]);
  });

  it.each<[string, unknown, string[]]>([
    ["an unreadable list", new Error("ENOENT"), ["EXCEPTIONS_MALFORMED -"]],
    ["a list without entries", {}, ["EXCEPTIONS_MALFORMED -"]],
    [
      "an entry without table",
      { entries: [{ outcome: "x" }] },
      ["EXCEPTIONS_MALFORMED -", "NO_POLICY_UNLISTED t"],
    ],
    [
      "a duplicate table",
      { entries: [{ table: "t" }, { table: "t" }] },
      ["EXCEPTIONS_MALFORMED t"],
    ],
  ])(
    "fails on %s, never guessing what is listed",
    (_, exceptions, expected) => {
      const result = evaluate([table("t", { policies: 0 })], exceptions);
      expect(codes(result)).toEqual(expected);
    },
  );
});

describe("evaluateTenantRlsCatalog: SECURITY DEFINER hygiene (AL-2674, plan 5.4)", () => {
  it("fails a definer with no fixed search path, in any app schema, the guard's included", () => {
    const result = evaluate([], listed(), [
      definer("public.a()", "postgres", true, { search_path: null }),
      definer("tenant_guard.b()", "tenant_guard", false, { search_path: null }),
      definer("platform.c()", "postgres", true, { search_path: null }),
    ]);

    expect(codes(result)).toEqual([
      "DEFINER_SEARCH_PATH_UNSET public.a()",
      "DEFINER_SEARCH_PATH_UNSET tenant_guard.b()",
      "DEFINER_SEARCH_PATH_UNSET platform.c()",
    ]);
  });

  it("requires an empty search path for every application definer", () => {
    const at = (fn: string, path: string, owner = "postgres") =>
      definer(fn, owner, owner === "postgres", { search_path: path });

    const result = evaluate([], listed(), [
      at("tenant_guard.a()", '""', "tenant_guard"),
      at("tenant_guard.b()", "public", "tenant_guard"),
      at("platform.c()", '""'),
      at("platform.d()", "public, pg_temp"),
      at("public.e()", "public, pg_temp"),
      at("public.f()", "public"),
      at("authz.g()", "authz"),
      at("private.h()", "public, private"),
      at("public.i()", '"$user", public'),
      at("private.j()", 'public, "$user"'),
    ]);

    expect(codes(result)).toEqual([
      "DEFINER_SEARCH_PATH_UNSAFE tenant_guard.b()",
      "DEFINER_SEARCH_PATH_UNSAFE platform.d()",
      "DEFINER_SEARCH_PATH_UNSAFE public.e()",
      "DEFINER_SEARCH_PATH_UNSAFE public.f()",
      "DEFINER_SEARCH_PATH_UNSAFE authz.g()",
      "DEFINER_SEARCH_PATH_UNSAFE private.h()",
      "DEFINER_SEARCH_PATH_UNSAFE public.i()",
      "DEFINER_SEARCH_PATH_UNSAFE private.j()",
    ]);
  });

  it("holds the empty-path rule from the migration that establishes it: a catalog applied through an earlier migration keeps the rule it had then, and a version that is malformed or names no migration is refused (AL-2910 fix round H2)", () => {
    const since =
      tenantRlsCatalog.CATALOG_RULES_SINCE.DEFINER_SEARCH_PATH_EMPTY;

    expect(
      readdirSync("supabase/migrations").filter((f) =>
        f.startsWith(`${since}_`),
      ),
    ).toEqual(["20270142010000_audit_c2_eve_lockdown_and_definer_hygiene.sql"]);

    const at = (fn: string, path: string, owner = "postgres") =>
      definer(fn, owner, owner === "postgres", { search_path: path });

    const fns = [
      at("tenant_guard.a()", '""', "tenant_guard"),
      at("tenant_guard.b()", "public", "tenant_guard"),
      at("platform.c()", '""'),
      at("platform.d()", "public, pg_temp"),
      at("public.e()", "public, pg_temp"),
      at("public.f()", "public"),
      at("authz.g()", "authz"),
      at("private.h()", "public, private"),
      at("public.i()", '"$user", public'),
      at("private.j()", 'public, "$user"'),
    ];

    const through = (appliedThrough?: string | number) =>
      evaluate([], listed(), fns, [], allow(), { appliedThrough });

    const earlier = through("20270141010000");
    expect(codes(earlier)).toEqual([
      "DEFINER_SEARCH_PATH_UNSAFE tenant_guard.b()",
      "DEFINER_SEARCH_PATH_UNSAFE platform.d()",
      "DEFINER_SEARCH_PATH_UNSAFE public.i()",
      "DEFINER_SEARCH_PATH_UNSAFE private.j()",
    ]);
    expect(
      catalogFailures
        .parse(earlier.failures)
        .find((f: { function?: string }) => f.function === "tenant_guard.b()")
        ?.detail,
    ).toBe(
      "search_path public, not empty: use SET search_path = '' (required in tenant_guard and platform)",
    );

    for (const appliedThrough of [since, "20270199000000", undefined]) {
      expect(codes(through(appliedThrough)), String(appliedThrough)).toEqual([
        "DEFINER_SEARCH_PATH_UNSAFE tenant_guard.b()",
        "DEFINER_SEARCH_PATH_UNSAFE platform.d()",
        "DEFINER_SEARCH_PATH_UNSAFE public.e()",
        "DEFINER_SEARCH_PATH_UNSAFE public.f()",
        "DEFINER_SEARCH_PATH_UNSAFE authz.g()",
        "DEFINER_SEARCH_PATH_UNSAFE private.h()",
        "DEFINER_SEARCH_PATH_UNSAFE public.i()",
        "DEFINER_SEARCH_PATH_UNSAFE private.j()",
      ]);
    }

    for (const bad of ["2027014201", "latest", "", 20_270_142_010_000]) {
      expect(() => through(bad), String(bad)).toThrow(
        /14-digit migration version/,
      );
    }

    expect(() =>
      tenantRlsCatalog.catalogRuleHolds("NO_SUCH_RULE", undefined),
    ).toThrow(/unknown catalog rule/);

    const gateError = (appliedThrough: string) => {
      try {
        tenantRlsCatalog.runTenantRlsCatalogGate({
          authenticatedDefiners: undefined,
          databaseUrl: "postgresql://127.0.0.1:1/acc_none",
          psqlBin: "acc-no-such-psql",
          appliedThrough,
        });

        return "";
      } catch (error) {
        if (!(error instanceof Error)) {
          throw error;
        }

        return error.message;
      }
    };

    expect(gateError("20990101000000")).toBe(
      "appliedThrough 20990101000000 names no migration in supabase/migrations",
    );
    expect(gateError("2099")).toMatch(/14-digit migration version/);
    expect(gateError("20261126190000")).not.toMatch(
      /names no migration|14-digit migration version/,
    );
  });

  it("fails a definer that PUBLIC may execute, and anon with it", () => {
    const result = evaluate([], listed(), [
      definer("public.handle_new_user()", "postgres", true, {
        public_execute: true,
        anon_execute: true,
      }),
    ]);

    expect(codes(result)).toEqual([
      "DEFINER_PUBLIC_EXECUTE public.handle_new_user()",
      "DEFINER_ANON_EXECUTE public.handle_new_user()",
    ]);
  });

  it("fails a definer granted to anon by name unless it is allowlisted", () => {
    const granted = definer("public.read_x(uuid)", "postgres", true, {
      anon_execute: true,
      volatility: "s",
    });

    expect(codes(evaluate([], listed(), [granted]))).toEqual([
      "DEFINER_ANON_EXECUTE public.read_x(uuid)",
    ]);

    const result = evaluate(
      [],
      listed(),
      [granted],
      [],
      allow("public.read_x(uuid)"),
    );

    expect(result.failures).toEqual([]);
    expect(result.counts.anonAllowed).toBe(1);
  });

  it("fails an allowlisted function that is volatile or has a non-empty search path", () => {
    const result = evaluate(
      [],
      listed(),
      [
        definer("public.writes()", "postgres", true, { anon_execute: true }),
        definer("public.loose()", "postgres", true, {
          anon_execute: true,
          volatility: "s",
          search_path: "public",
        }),
      ],
      [],
      allow("public.writes()", "public.loose()"),
    );

    expect(codes(result)).toEqual([
      "DEFINER_SEARCH_PATH_UNSAFE public.loose()",
      "ANON_ALLOWLISTED_UNSAFE public.writes()",
      "ANON_ALLOWLISTED_UNSAFE public.loose()",
    ]);
  });

  it("fails an allowlist entry whose function is gone or is not a definer", () => {
    const result = evaluate([], listed(), [], [], allow("public.dropped()"));
    expect(codes(result)).toEqual(["ANON_ALLOWLIST_STALE public.dropped()"]);
  });

  it.each<[string, unknown, string[]]>([
    ["an unreadable list", new Error("ENOENT"), ["ANON_ALLOWLIST_MALFORMED -"]],
    ["a list without entries", {}, ["ANON_ALLOWLIST_MALFORMED -"]],
    [
      "an entry without function",
      { entries: [{ reason: "r" }] },
      ["ANON_ALLOWLIST_MALFORMED -"],
    ],
    [
      "an entry without reason",
      { entries: [{ function: "public.f()" }] },
      ["ANON_ALLOWLIST_MALFORMED public.f()"],
    ],
    [
      "a duplicate function",
      {
        entries: [
          { function: "public.f()", reason: "r" },
          { function: "public.f()", reason: "r" },
        ],
      },
      ["ANON_ALLOWLIST_MALFORMED public.f()"],
    ],
  ])("fails on an anon allowlist with %s", (_, list, expected) => {
    const ok = definer("public.f()", "postgres", true, {
      volatility: "s",
      anon_execute: false,
    });

    expect(codes(evaluate([], listed(), [ok], [], list))).toEqual(expected);
  });
});

describe("evaluateTenantRlsCatalog: definers authenticated may execute outside the command schemas (R-W7 MF2)", () => {
  const signedIn = (fn: string, over: Parameters<typeof definer>[3] = {}) =>
    definer(fn, "postgres", true, { authenticated_execute: true, ...over });

  const judge = (
    definers: object[],
    authenticatedDefiners: string[] | undefined,
    anonAllowlist: unknown = allow(),
  ) =>
    evaluate([], listed(), definers, [], anonAllowlist, {
      authenticatedDefiners,
    });

  it("fails one AUTHENTICATED_DEFINERS does not list, in public or authz, naming it", () => {
    const result = judge(
      [signedIn("public.leaky_donors(p_tenant uuid)"), signedIn("authz.f()")],
      [],
    );

    expect(codes(result)).toEqual([
      "DEFINER_AUTHENTICATED_UNREVIEWED public.leaky_donors(p_tenant uuid)",
      "DEFINER_AUTHENTICATED_UNREVIEWED authz.f()",
    ]);
    expect(catalogFailures.parse(result.failures)[0]?.detail).toContain(
      "AUTHENTICATED_DEFINERS (scripts/verify/tenant-rls-catalog.mjs) does not list it",
    );
  });

  it("passes a listed one, one in a command schema, an anon-allowlisted one and one authenticated may not execute", () => {
    const result = judge(
      [
        signedIn("public.reviewed(uuid)"),
        signedIn("platform.cmd(uuid)"),
        signedIn("public.read_x(text)", {
          anon_execute: true,
          volatility: "s",
        }),
        definer("public.service_only()"),
      ],
      ["public.reviewed(uuid)"],
      allow("public.read_x(text)"),
    );

    expect(result.failures).toEqual([]);
  });

  it("adds no second failure to a definer another rule already fails", () => {
    expect(
      codes(judge([signedIn("public.f()", { search_path: null })], [])),
    ).toEqual(["DEFINER_SEARCH_PATH_UNSET public.f()"]);
  });

  it("fails a listed signature that is gone or that authenticated may no longer execute", () => {
    expect(
      codes(
        judge(
          [definer("public.closed()")],
          ["public.closed()", "public.gone()"],
        ),
      ),
    ).toEqual([
      "AUTHENTICATED_DEFINER_STALE public.closed()",
      "AUTHENTICATED_DEFINER_STALE public.gone()",
    ]);
  });

  it("reads authenticated's EXECUTE on every definer; only the full-chain verifier passes the inventory, which names each signature once, outside the command schemas and the anon allowlist", () => {
    expect(codes(judge([signedIn("public.f()")], undefined))).toEqual([]);
    expect(TENANT_RLS_CATALOG_SQL).toContain(
      "'authenticated_execute', has_function_privilege('authenticated', p.oid, 'EXECUTE')",
    );
    const gate = String(tenantRlsCatalog.runTenantRlsCatalogGate);
    expect(gate).toMatch(/^\s*authenticatedDefiners,$/m);
    expect(gate).not.toMatch(/authenticatedDefiners\s*=/);
    expect(
      readFileSync("scripts/verify/supabase-migrations.mjs", "utf-8"),
    ).toContain("authenticatedDefiners: AUTHENTICATED_DEFINERS");
    const inventory: string[] = [...tenantRlsCatalog.AUTHENTICATED_DEFINERS];

    const anon = new Set(
      z
        .object({ entries: z.array(z.object({ function: z.string() })) })
        .parse(
          JSON.parse(
            readFileSync("docs/security/anon-definer-allowlist.json", "utf-8"),
          ),
        )
        .entries.map((e) => e.function),
    );

    expect(new Set(inventory).size).toBe(inventory.length);
    expect(
      inventory.filter(
        (fn) => /^(tenant_guard|platform)\./.test(fn) || anon.has(fn),
      ),
    ).toEqual([]);
  });
});

describe("evaluateTenantRlsCatalog: command lanes (AL-2674, plan 5.4)", () => {
  it("fails a tenant_guard function that both lanes may execute", () => {
    const result = evaluate(
      [],
      listed(),
      [],
      [human("tenant_guard.both(uuid)", { service_role: true })],
    );

    expect(codes(result)).toEqual([
      "COMMAND_LANE_MIXED tenant_guard.both(uuid)",
    ]);
  });

  it("fails a tenant_guard function signed-in users may execute without the human preamble", () => {
    const result = evaluate(
      [],
      listed(),
      [],
      [
        human("tenant_guard.no_preamble(uuid)", {
          body: "BEGIN RETURN NULL; END;",
        }),
        human("tenant_guard.enter(uuid)", {
          definer: false,
          owner: "postgres",
          body: "BEGIN PERFORM pg_catalog.set_config('x', '', true); END;",
        }),
        human("tenant_guard.wrong_owner(uuid)", { owner: "postgres" }),
        human("tenant_guard.ok(uuid)"),
        human("tenant_guard.perform(uuid)", {
          body: "BEGIN\n  PERFORM tenant_guard.begin_human_command(p_tenant_id, 'people.manage_members');\n  RETURN 1;\nEND;",
        }),
      ],
    );

    expect(codes(result)).toEqual([
      "COMMAND_HUMAN_NO_PREAMBLE tenant_guard.no_preamble(uuid)",
      "COMMAND_HUMAN_NO_PREAMBLE tenant_guard.enter(uuid)",
      "COMMAND_HUMAN_NO_PREAMBLE tenant_guard.wrong_owner(uuid)",
    ]);
    expect(result.counts.humanEntryPoints).toBe(5);
  });

  it("fails a platform function signed-in users may execute without the shared operator check", () => {
    const result = evaluate(
      [],
      listed(),
      [],
      [
        platformCommand("platform.unchecked(uuid)", {
          body: "BEGIN RETURN NULL; END;",
        }),
        platformCommand("platform.invoker(uuid)", { definer: false }),
        platformCommand("platform.provision(text)"),
        command("platform.health()", { owner: "postgres", definer: true }),
      ],
    );

    expect(codes(result)).toEqual([
      "PLATFORM_COMMAND_NO_OPERATOR_CHECK platform.unchecked(uuid)",
      "PLATFORM_COMMAND_NO_OPERATOR_CHECK platform.invoker(uuid)",
    ]);
    expect(result.counts.platformCommands).toBe(3);
  });

  it("fails any command-schema function PUBLIC or anon may execute, definer or not", () => {
    const result = evaluate(
      [],
      listed(),
      [],
      [
        command("tenant_guard.helper()", {
          definer: false,
          owner: "postgres",
          service_role: false,
          public_execute: true,
          anon: true,
          body: HUMAN_BODY,
        }),
        command("platform.read()", {
          owner: "postgres",
          service_role: false,
          anon: true,
        }),
      ],
    );

    expect(codes(result)).toEqual([
      "COMMAND_PUBLIC_EXECUTE tenant_guard.helper()",
      "COMMAND_PUBLIC_EXECUTE platform.read()",
    ]);
  });
});

describe("evaluateTenantRlsCatalog: the guard owner and the platform owner (AL-2674 council round 1, A1)", () => {
  it("fails a function owned by tenant_guard outside the tenant_guard schema, definer or invoker, in any schema", () => {
    const result = evaluate(
      [],
      listed(),
      [definer("public.act_as_guard(uuid)", "tenant_guard", false)],
      [
        // The council's case: a definer in public, owned by the guard, with a
        // fixed path, EXECUTE for authenticated and a body that enters a tenant.
        human("public.act_as_guard(uuid)", {
          body: "BEGIN PERFORM tenant_guard.enter(p_tenant_id); END;",
        }),
        command("private.helper()", { definer: false, service_role: false }),
        command("cms.elsewhere()", { authenticated: false }),
        human("tenant_guard.ok(uuid)"),
      ],
    );

    expect(codes(result)).toEqual([
      "DEFINER_OWNER_NO_BYPASS public.act_as_guard(uuid)",
      "GUARD_OWNED_OUTSIDE_SCHEMA public.act_as_guard(uuid)",
      "GUARD_OWNED_OUTSIDE_SCHEMA private.helper()",
      "GUARD_OWNED_OUTSIDE_SCHEMA cms.elsewhere()",
    ]);
    // A guard-owned function outside the schema is not counted as an entry point.
    expect(result.counts.humanEntryPoints).toBe(1);
  });

  it("fails a platform definer that postgres does not own, even one owned by a bypass role (plan 7.2)", () => {
    const result = evaluate([], listed(), [
      definer("platform.ok()", "postgres", true),
      definer("platform.guard()", "tenant_guard", false),
      definer("platform.admin()", "supabase_admin", true),
      definer("platform.app()", "app", false),
      // Outside platform, any owner that bypasses RLS may own a definer.
      definer("public.other()", "supabase_admin", true),
    ]);

    expect(codes(result)).toEqual([
      "DEFINER_OWNER_NO_BYPASS platform.guard()",
      "PLATFORM_DEFINER_OWNER platform.guard()",
      "PLATFORM_DEFINER_OWNER platform.admin()",
      "DEFINER_OWNER_NO_BYPASS platform.app()",
      "PLATFORM_DEFINER_OWNER platform.app()",
    ]);
  });
});

describe("evaluateTenantRlsCatalog: wrappers of the command lanes (AL-2674 council round 1, A2)", () => {
  const lanes = [
    human("tenant_guard.resolve(uuid)"),
    command("tenant_guard.acquire_claim(uuid)"),
    platformCommand("platform.provision(text)"),
    command("platform.health()", { owner: "postgres" }),
  ];

  const judge = (wrappers: object[]) =>
    evaluate([], listed(), [], lanes, allow(), { wrappers });

  it("passes invoker wrappers with a fixed path, granted to the lane their target belongs to", () => {
    const result = judge([
      wrapper("public.resolve(uuid)", "SELECT tenant_guard.resolve(p);", {
        authenticated: true,
      }),
      wrapper(
        "public.acquire_claim(uuid)",
        "SELECT tenant_guard.acquire_claim(p);",
      ),
      wrapper("public.provision(text)", "SELECT platform.provision(p);", {
        authenticated: true,
        search_path: "public",
      }),
      wrapper("public.platform_health()", "SELECT platform.health();"),
    ]);

    expect(result.failures).toEqual([]);
    expect(result.counts.wrappers).toBe(4);
  });

  it("fails the council's case: a postgres-owned definer wrapper that hands a worker entry point to signed-in users", () => {
    const result = judge([
      wrapper(
        "public.claim_for_anyone(uuid)",
        "SELECT tenant_guard.acquire_claim(p);",
        {
          definer: true,
          authenticated: true,
        },
      ),
    ]);

    expect(codes(result)).toEqual([
      "WRAPPER_DEFINER public.claim_for_anyone(uuid)",
      "WRAPPER_GRANTS_WORKER public.claim_for_anyone(uuid)",
    ]);
  });

  it("fails a wrapper with no fixed path or one naming $user, and one PUBLIC or anon may execute", () => {
    const result = judge([
      wrapper("public.a(uuid)", "SELECT tenant_guard.resolve(p);", {
        search_path: null,
      }),
      wrapper("public.b(uuid)", "SELECT tenant_guard.resolve(p);", {
        search_path: '"$user", public',
      }),
      wrapper("public.c(uuid)", "SELECT tenant_guard.resolve(p);", {
        public_execute: true,
      }),
      wrapper("public.d()", "SELECT platform.health();", { anon: true }),
    ]);

    expect(codes(result)).toEqual([
      "WRAPPER_SEARCH_PATH public.a(uuid)",
      "WRAPPER_SEARCH_PATH public.b(uuid)",
      "WRAPPER_PUBLIC_EXECUTE public.c(uuid)",
      "WRAPPER_PUBLIC_EXECUTE public.d()",
    ]);
  });

  it("lets signed-in users execute a wrapper only when every target is a human entry point or a platform command", () => {
    const result = judge([
      wrapper("public.health_for_all()", "SELECT platform.health();", {
        authenticated: true,
      }),
      wrapper(
        "public.enter_any(uuid)",
        "BEGIN PERFORM tenant_guard.enter(p); END;",
        {
          authenticated: true,
        },
      ),
      wrapper(
        "public.two(uuid)",
        'SELECT tenant_guard.resolve(p), "tenant_guard"."acquire_claim"(p);',
        { authenticated: true },
      ),
    ]);

    expect(codes(result)).toEqual([
      "WRAPPER_GRANTS_WORKER public.health_for_all()",
      "WRAPPER_GRANTS_WORKER public.enter_any(uuid)",
      "WRAPPER_GRANTS_WORKER public.two(uuid)",
    ]);
  });

  it("counts a call made through dynamic SQL, and ignores one that appears only in a comment", () => {
    const result = judge([
      wrapper(
        "public.dynamic(uuid)",
        "BEGIN EXECUTE 'SELECT tenant_guard.acquire_claim($1)' USING p; END;",
        { definer: true },
      ),
      wrapper(
        "public.commented()",
        "-- calls tenant_guard.acquire_claim(p) in a later release\n/* platform.health() */ SELECT 1;",
        { definer: true },
      ),
    ]);

    expect(codes(result)).toEqual(["WRAPPER_DEFINER public.dynamic(uuid)"]);
    expect(result.counts.wrappers).toBe(1);
  });
});

describe("evaluateTenantRlsCatalog: the preamble is the real first step (AL-2674 council round 1, A4)", () => {
  const humanWith = (body: string) =>
    evaluate([], listed(), [], [human("tenant_guard.cmd(uuid)", { body })]);

  const platformWith = (body: string) =>
    evaluate(
      [],
      listed(),
      [],
      [platformCommand("platform.cmd(uuid)", { body })],
    );

  const HUMAN_FAIL = ["COMMAND_HUMAN_NO_PREAMBLE tenant_guard.cmd(uuid)"];

  const PLATFORM_FAIL = [
    "PLATFORM_COMMAND_NO_OPERATOR_CHECK platform.cmd(uuid)",
  ];

  it.each<[string, string]>([
    [
      "a preamble whose refusal an EXCEPTION clause swallows",
      "BEGIN PERFORM tenant_guard.begin_human_command(p); EXCEPTION WHEN OTHERS THEN NULL; END;",
    ],
    [
      "the same, with the handler after a nested block and a CASE",
      `BEGIN
         v := tenant_guard.begin_human_command(p);
         BEGIN x := 1; EXCEPTION WHEN unique_violation THEN x := 2; END;
         y := CASE WHEN x = 1 THEN 'a' ELSE 'b' END;
         IF x = 1 THEN y := 'c'; END IF;
       EXCEPTION WHEN insufficient_privilege THEN RETURN NULL;
       END;`,
    ],
    [
      "a preamble that appears only in a comment",
      "BEGIN\n  -- v := tenant_guard.begin_human_command(p);\n  RETURN NULL;\nEND;",
    ],
    [
      "a preamble inside a block comment",
      "BEGIN /* PERFORM tenant_guard.begin_human_command(p); */ RETURN NULL; END;",
    ],
    [
      "a preamble that is not the first statement",
      "BEGIN PERFORM public.write_something(); PERFORM tenant_guard.begin_human_command(p); END;",
    ],
    [
      "a preamble inside a string",
      "BEGIN PERFORM 'tenant_guard.begin_human_command(p)'; END;",
    ],
    [
      "an EXCEPTION clause hidden from a naive comment strip by a string",
      "BEGIN PERFORM tenant_guard.begin_human_command(p); x := '/*'; EXCEPTION WHEN OTHERS THEN NULL; x := '*/'; END;",
    ],
  ])("fails a human entry point with %s", (_name, body) => {
    expect(codes(humanWith(body))).toEqual(HUMAN_FAIL);
  });

  it("fails a human entry point or a platform command written in SQL, not PL/pgSQL", () => {
    const result = evaluate(
      [],
      listed(),
      [],
      [
        human("tenant_guard.cmd(uuid)", {
          language: "sql",
          body: "SELECT tenant_guard.begin_human_command(p)",
        }),
        platformCommand("platform.cmd(uuid)", {
          language: "sql",
          body: "SELECT platform.require_operator()",
        }),
      ],
    );

    expect(codes(result)).toEqual([...HUMAN_FAIL, ...PLATFORM_FAIL]);
  });

  it.each<[string, string]>([
    ["the convention's form", HUMAN_BODY],
    [
      "PERFORM, comments and a nested handler that does not enclose the preamble",
      `-- resolve the assignment first
       DECLARE v_x int; /* a note */
       BEGIN
         PERFORM tenant_guard.begin_human_command(p_tenant_id, 'people.manage_members'); -- refuses
         BEGIN
           INSERT INTO public.t VALUES (1);
         EXCEPTION WHEN unique_violation THEN
           RAISE EXCEPTION 'tenant_guard: duplicate';
         END;
         v_x := CASE WHEN true THEN 1 END;
         FOR i IN 1..2 LOOP v_x := v_x + 1; END LOOP;
         RETURN v_x;
       END;`,
    ],
    [
      "a label, quoted words and a string that holds comment markers",
      `<<outer>>
       DECLARE v_note text;
       BEGIN
         v := tenant_guard.begin_human_command(p, 'people.manage_members');
         v_note := 'it''s -- not a comment';
         RAISE NOTICE E'\\' EXCEPTION WHEN OTHERS';
         RETURN $q$ EXCEPTION WHEN OTHERS THEN $q$;
       END outer;`,
    ],
  ])("passes a human entry point with %s", (_name, body) => {
    expect(humanWith(body).failures).toEqual([]);
  });

  it.each<[string, string]>([
    [
      "an operator check whose refusal an EXCEPTION clause swallows",
      "BEGIN PERFORM platform.require_operator(); EXCEPTION WHEN OTHERS THEN NULL; END;",
    ],
    [
      "an operator check in the body instead of the DECLARE section",
      "DECLARE v uuid; BEGIN v := platform.require_operator(); RETURN v; END;",
    ],
    [
      "an operator check that appears only in a comment",
      "DECLARE v uuid; -- := platform.require_operator();\nBEGIN RETURN v; END;",
    ],
    [
      "an operator check wrapped in another call",
      "DECLARE v uuid := coalesce(platform.require_operator(), NULL); BEGIN RETURN v; END;",
    ],
    [
      "an operator check in a nested block's DECLARE",
      "BEGIN DECLARE v uuid := platform.require_operator(); BEGIN NULL; END; EXCEPTION WHEN OTHERS THEN NULL; END;",
    ],
  ])("fails a platform command with %s", (_name, body) => {
    expect(codes(platformWith(body))).toEqual(PLATFORM_FAIL);
  });

  it.each<[string, string]>([
    ["the convention's form", PLATFORM_BODY],
    [
      "DEFAULT, more declarations and a handler (a declaration's error is outside its block's handler)",
      `DECLARE
         v_reason text := p_reason;
         v_operator uuid DEFAULT platform.require_operator();
       BEGIN
         RETURN v_operator;
       EXCEPTION WHEN unique_violation THEN RETURN NULL;
       END;`,
    ],
  ])("passes a platform command with %s", (_name, body) => {
    expect(platformWith(body).failures).toEqual([]);
  });
});

describe("evaluateTenantRlsCatalog: table grants in public (AL-2674 council round 1, A5)", () => {
  it("fails each kind of grant the default-privileges migration closed, naming the relation", () => {
    const result = evaluate([], listed(), [], [], allow(), {
      grants: [
        grant("donors", "PUBLIC", "SELECT"),
        grant("donors", "anon", "TRUNCATE"),
        grant("donor_view", "authenticated", "REFERENCES"),
        grant("funds", "authenticated", "TRIGGER"),
        grant("funds", "anon", "MAINTAIN"),
        grant("donations", "anon", "SELECT"),
        grant("donations", "authenticated", "DELETE"),
      ],
    });

    expect(codes(result)).toEqual([
      "GRANT_TO_PUBLIC donors",
      "GRANT_UNSAFE_PRIVILEGE donors",
      "GRANT_UNSAFE_PRIVILEGE donor_view",
      "GRANT_UNSAFE_PRIVILEGE funds",
      "GRANT_UNSAFE_PRIVILEGE funds",
      "GRANT_WITHOUT_POLICY donations",
      "GRANT_WITHOUT_POLICY donations",
    ]);
    expect(catalogFailures.parse(result.failures)[5]?.detail).toContain(
      "anon holds SELECT",
    );
  });

  it("R-W7 MF3: counts a privilege anon or authenticated reaches through roles it can SET ROLE to and then inherits, the owner's included, admits it only by a policy that reaches that API role, and names the chain", () => {
    const sql = tenantRlsCatalog.UNADMITTED_TABLE_GRANTS_SQL;
    expect(sql).not.toContain("a.grantee in (0, 'anon'::regrole");
    expect(sql).toContain("join pg_auth_members m on m.member = chain.oid");
    expect(sql).toContain(
      "where m.inherit_option or (chain.settable and m.set_option)",
    );
    expect(sql).toContain("chain.settable and m.set_option");
    expect(sql).not.toContain("pg_has_role(r, oid,");
    expect(sql).toContain("join grantee g on g.oid = a.grantee");
    expect(sql).toContain(
      "aclexplode(coalesce(c.relacl, acldefault('r', c.relowner)))",
    );
    expect(sql).toContain("where pg_has_role(g.r, x.rid, 'USAGE')");
    expect(sql).not.toContain("p.polroles @> array[a.grantee]");

    const result = evaluate([], listed(), [], [], allow(), {
      grants: [
        grant(
          "posted_gift_effective_lines",
          "authenticated > r1 > r2",
          "SELECT",
          {
            kind: "v",
          },
        ),
      ],
    });

    expect(result.failures).toEqual([
      expect.objectContaining({
        code: "GRANT_ON_VIEW",
        table: "posted_gift_effective_lines",
      }),
    ]);
    expect(catalogFailures.parse(result.failures)[0]?.detail).toContain(
      "authenticated > r1 > r2 holds SELECT",
    );
  });
});

describe("evaluateTenantRlsCatalog: service_role's table privileges and schema CREATE (issue 2841, amending D-111)", () => {
  const holding = (
    relation: string,
    privilege: string,
    over: { kind?: string; column?: string | null } = {},
  ) => ({ relation, column: null, kind: "r", privilege, ...over });

  const reviewed = (entry: {
    relation?: string;
    column?: string;
    schema?: string;
    privilege: string;
  }) => ({
    reason: "fixture",
    reviewed_by: "x",
    ...entry,
  });

  it("fails each of TRUNCATE, REFERENCES, TRIGGER and MAINTAIN that service_role holds on a relation in public or on a column of one, and CREATE on a schema of the chain, naming each", () => {
    const result = evaluate([], listed(), [], [], allow(), {
      serviceRole: [
        holding("staged_gifts", "TRUNCATE"),
        holding("staged_gift_allocations", "TRIGGER"),
        holding("donations", "REFERENCES", { column: "amount" }),
        holding("donor_view", "MAINTAIN", { kind: "v" }),
      ],
      serviceRoleSchemas: ["authz"],
    });

    expect(codes(result)).toEqual([
      "SERVICE_ROLE_UNSAFE_PRIVILEGE staged_gifts",
      "SERVICE_ROLE_UNSAFE_PRIVILEGE staged_gift_allocations",
      "SERVICE_ROLE_UNSAFE_PRIVILEGE donations",
      "SERVICE_ROLE_UNSAFE_PRIVILEGE donor_view",
      "SERVICE_ROLE_SCHEMA_CREATE authz",
    ]);
    expect(catalogFailures.parse(result.failures)[0]?.detail).toContain(
      "service_role holds TRUNCATE:",
    );
    expect(catalogFailures.parse(result.failures)[2]?.detail).toContain(
      "service_role holds REFERENCES on column amount",
    );
    expect(catalogFailures.parse(result.failures)[4]?.detail).toContain(
      "service_role holds CREATE on schema",
    );
    expect(result.ok).toBe(false);
  });

  it("passes a holding a reviewed exception names, and fails an exception that is stale, has no reason or reviewer, or names another privilege", () => {
    const result = evaluate([], listed(), [], [], allow(), {
      serviceRole: [
        holding("donations", "TRIGGER"),
        holding("funds", "REFERENCES", { column: "name" }),
      ],
      serviceRoleSchemas: ["authz"],
      serviceRoleExceptions: {
        entries: [
          reviewed({ relation: "donations", privilege: "TRIGGER" }),
          reviewed({
            relation: "funds",
            column: "name",
            privilege: "REFERENCES",
          }),
          reviewed({ schema: "authz", privilege: "CREATE" }),
          reviewed({ relation: "tenants", privilege: "TRUNCATE" }),
          { relation: "profiles", privilege: "TRIGGER", reviewed_by: "x" },
          { schema: "platform", privilege: "CREATE", reason: "fixture" },
          reviewed({ relation: "missionaries", privilege: "SELECT" }),
          reviewed({ schema: "private", privilege: "USAGE" }),
        ],
      },
    });

    expect(codes(result)).toEqual([
      "SERVICE_ROLE_EXCEPTIONS_MALFORMED profiles",
      "SERVICE_ROLE_EXCEPTIONS_MALFORMED platform",
      "SERVICE_ROLE_EXCEPTIONS_MALFORMED missionaries",
      "SERVICE_ROLE_EXCEPTIONS_MALFORMED private",
      "SERVICE_ROLE_EXCEPTION_STALE tenants",
    ]);
  });

  it("fails a malformed exception list, and an exception for one column that a table-wide holding does not match", () => {
    expect(
      codes(
        evaluate([], listed(), [], [], allow(), {
          serviceRoleExceptions: { entries: "none" },
        }),
      ),
    ).toEqual(["SERVICE_ROLE_EXCEPTIONS_MALFORMED -"]);
    expect(
      codes(
        evaluate([], listed(), [], [], allow(), {
          serviceRole: [holding("funds", "REFERENCES")],
          serviceRoleExceptions: {
            entries: [
              reviewed({
                relation: "funds",
                column: "name",
                privilege: "REFERENCES",
              }),
            ],
          },
        }),
      ),
    ).toEqual([
      "SERVICE_ROLE_UNSAFE_PRIVILEGE funds",
      "SERVICE_ROLE_EXCEPTION_STALE funds",
    ]);
  });

  it("reads what service_role holds in public, as Postgres decides it (a grant to it, to PUBLIC or to a role it belongs to), on a table or a column, and its CREATE on every schema the release fingerprint covers", () => {
    expect(TENANT_RLS_CATALOG_SQL).toContain("'service_role_grants'");
    expect(TENANT_RLS_CATALOG_SQL).toContain("'service_role_schemas'");
    expect(TENANT_RLS_CATALOG_SQL).toContain(EXCLUDED_SCHEMA_PATTERN);
  });

  it("R4: fails an exception entry that is null, a number, a string or an array as malformed, and does not throw", () => {
    expect(
      codes(
        evaluate([], listed(), [], [], allow(), {
          serviceRoleExceptions: { entries: [null, 7, "authz", []] },
        }),
      ),
    ).toEqual([
      "SERVICE_ROLE_EXCEPTIONS_MALFORMED -",
      "SERVICE_ROLE_EXCEPTIONS_MALFORMED -",
      "SERVICE_ROLE_EXCEPTIONS_MALFORMED -",
      "SERVICE_ROLE_EXCEPTIONS_MALFORMED -",
    ]);
  });

  it("R2: reads every role service_role can use or SET ROLE to, not only what it inherits, for its table, column and schema privileges", () => {
    expect(TENANT_RLS_CATALOG_SQL).toContain(
      "pg_has_role('service_role', r.oid, 'USAGE') or pg_has_role('service_role', r.oid, 'SET')",
    );
    expect(TENANT_RLS_CATALOG_SQL).toContain(
      "has_table_privilege(r.oid, c.oid, p.privilege)",
    );
    expect(TENANT_RLS_CATALOG_SQL).toContain(
      "has_column_privilege(r.oid, c.oid, att.attnum, 'REFERENCES')",
    );
    expect(TENANT_RLS_CATALOG_SQL).toContain(
      "has_schema_privilege(r.oid, n.oid, 'CREATE')",
    );
  });
});

describe("evaluateTenantRlsCatalog: council round 2 (A3)", () => {
  const lanes = [
    human("tenant_guard.resolve(uuid)"),
    command("tenant_guard.acquire_claim(uuid)"),
  ];

  const judge = (wrappers: object[]) =>
    evaluate([], listed(), [], lanes, allow(), { wrappers });

  it("reads a SQL-standard body as the catalog deparses it: a definer wrapper that hands a worker to signed-in users fails", () => {
    const result = judge([
      wrapper(
        "public.atomic_claim(uuid)",
        "\nBEGIN ATOMIC\n SELECT tenant_guard.acquire_claim(atomic_claim.p);\nEND",
        { definer: true, authenticated: true },
      ),
    ]);

    expect(codes(result)).toEqual([
      "WRAPPER_DEFINER public.atomic_claim(uuid)",
      "WRAPPER_GRANTS_WORKER public.atomic_claim(uuid)",
    ]);
  });

  it.each<[string, string]>([
    ["the guard schema alone", "tenant_guard"],
    ["the platform schema quoted, among others", '"platform", public'],
    ["the guard schema after pg_catalog", "pg_catalog, tenant_guard"],
  ])(
    "fails a function outside the command schemas whose search path names %s, whatever its body",
    (_name, searchPath) => {
      const result = judge([
        wrapper("public.unqualified(uuid)", "SELECT acquire_claim(p);", {
          definer: true,
          authenticated: true,
          search_path: searchPath,
        }),
      ]);

      expect(codes(result)).toEqual([
        "COMMAND_SCHEMA_ON_SEARCH_PATH public.unqualified(uuid)",
      ]);
    },
  );

  it.each<[string, string]>([
    ["an empty path", '""'],
    ["a path of ordinary schemas", "pg_catalog, public"],
    ["a schema whose name only contains a command schema's", "tenant_guard_x"],
    ["a quoted name that differs in case", '"Platform"'],
  ])("passes a function whose search path is %s", (_name, searchPath) => {
    const result = judge([
      wrapper("public.plain()", "SELECT 1;", { search_path: searchPath }),
    ]);

    expect(result.failures).toEqual([]);
  });

  const humanWith = (body: string) =>
    evaluate([], listed(), [], [human("tenant_guard.cmd(uuid)", { body })]);

  const platformWith = (body: string) =>
    evaluate(
      [],
      listed(),
      [],
      [platformCommand("platform.cmd(uuid)", { body })],
    );

  it.each<[string, string]>([
    [
      "PERFORM ... WHERE false, which never calls it",
      "BEGIN PERFORM tenant_guard.begin_human_command(p) WHERE false; RETURN 1; END;",
    ],
    [
      "a call inside a larger expression",
      "BEGIN v := tenant_guard.begin_human_command(p) IS NULL AND false; RETURN 1; END;",
    ],
    [
      "PERFORM ... FROM an empty set",
      "BEGIN PERFORM tenant_guard.begin_human_command(p) FROM pg_catalog.generate_series(1, 0); END;",
    ],
    [
      "a call that is never closed",
      "BEGIN PERFORM tenant_guard.begin_human_command(p; END;",
    ],
  ])("fails a human entry point whose first statement is %s", (_n, body) => {
    expect(codes(humanWith(body))).toEqual([
      "COMMAND_HUMAN_NO_PREAMBLE tenant_guard.cmd(uuid)",
    ]);
  });

  it.each<[string, string]>([
    [
      "nested parentheses in its arguments",
      "BEGIN v := tenant_guard.begin_human_command(coalesce(p, (NULL)::uuid), 'x)'); RETURN v; END;",
    ],
    [
      "a quoted identifier that holds a parenthesis",
      'BEGIN PERFORM tenant_guard.begin_human_command(p."odd)name" ) ; END;',
    ],
  ])("parses %s but does not admit an unregistered argument", (_n, body) => {
    expect(
      laneCheckProblem({ schema: "tenant_guard", language: "plpgsql", body }),
    ).toBeNull();
    expect(codes(humanWith(body))).toEqual([
      "COMMAND_CAPABILITY tenant_guard.cmd(uuid)",
    ]);
  });

  it("fails a platform command whose operator check is part of a larger initialiser", () => {
    expect(
      codes(
        platformWith(
          "DECLARE v boolean := platform.require_operator() IS NULL AND false; BEGIN RETURN v; END;",
        ),
      ),
    ).toEqual(["PLATFORM_COMMAND_NO_OPERATOR_CHECK platform.cmd(uuid)"]);
  });

  it("fails a grant to a Data API role on a view, a materialized view or a foreign table, and a column grant no policy admits", () => {
    const result = evaluate([], listed(), [], [], allow(), {
      grants: [
        grant("donor_view", "authenticated", "SELECT", { kind: "v" }),
        grant("donor_totals", "anon", "SELECT", { kind: "m" }),
        grant("donor_view", "authenticated", "UPDATE", {
          kind: "v",
          column: "name",
        }),
        grant("donations", "authenticated", "SELECT", { column: "amount" }),
        grant("donations", "anon", "REFERENCES", { column: "id" }),
      ],
    });

    expect(codes(result)).toEqual([
      "GRANT_ON_VIEW donor_view",
      "GRANT_ON_VIEW donor_totals",
      "GRANT_ON_VIEW donor_view",
      "GRANT_WITHOUT_POLICY donations",
      "GRANT_UNSAFE_PRIVILEGE donations",
    ]);
    expect(catalogFailures.parse(result.failures)[3]?.detail).toContain(
      "authenticated holds SELECT on column amount",
    );
  });
});

// Council round 3, lens 1 I2: the defeats of the scanner that were cheap to
// close. (b) a call no parser reads still makes a wrapper; (c) comments are
// ignored where the gate decides what is a wrapper; (e) a quoted identifier
// cannot hide or fake a keyword in the lane check.
describe("evaluateTenantRlsCatalog: council round 3 (lens 1 I2)", () => {
  const lanes = [
    human("tenant_guard.resolve(uuid)"),
    command("tenant_guard.acquire_claim(uuid)"),
  ];

  const judge = (wrappers: object[]) =>
    evaluate([], listed(), [], lanes, allow(), { wrappers });

  const DYNAMIC =
    "DECLARE r jsonb; BEGIN EXECUTE 'select tenant_guard.' || 'acquire_claim($1)' INTO r USING p; RETURN r; END;";

  it.each<[string, WrapperOverrides, string]>([
    ["is SECURITY DEFINER", { definer: true }, "WRAPPER_DEFINER"],
    ["has no fixed search path", { search_path: null }, "WRAPPER_SEARCH_PATH"],
    [
      "lets PUBLIC execute it",
      { public_execute: true },
      "WRAPPER_PUBLIC_EXECUTE",
    ],
  ])(
    "(b) fails a function whose call into a command schema no parser reads, when it %s",
    (_name, over, code) => {
      expect(
        codes(judge([wrapper("public.dynamic(uuid)", DYNAMIC, over)])),
      ).toEqual([`${code} public.dynamic(uuid)`]);
    },
  );

  it("holds a definer that names a command schema without calling into it to the wrapper rules", () => {
    expect(
      codes(
        judge([
          wrapper("public.reads()", "SELECT kind FROM platform.environment;", {
            definer: true,
            search_path: null,
          }),
        ]),
      ),
    ).toEqual([
      "WRAPPER_DEFINER public.reads()",
      "WRAPPER_SEARCH_PATH public.reads()",
    ]);
  });

  it("(c) reads a call that has a comment between the schema and its dot", () => {
    expect(
      codes(
        judge([
          wrapper(
            "public.comment_dot(uuid)",
            "SELECT tenant_guard/**/.acquire_claim(p);",
            {
              definer: true,
              authenticated: true,
            },
          ),
        ]),
      ),
    ).toEqual([
      "WRAPPER_DEFINER public.comment_dot(uuid)",
      "WRAPPER_GRANTS_WORKER public.comment_dot(uuid)",
    ]);
  });

  it("passes a definer that names a command schema only in a comment", () => {
    expect(
      judge([
        wrapper(
          "public.comment_only()",
          "-- tenant_guard.acquire_claim(p) is not called here\n/* nor platform.health() */ SELECT 1;",
          { definer: true, authenticated: true },
        ),
      ]).failures,
    ).toEqual([]);
  });

  const humanWith = (body: string) =>
    evaluate([], listed(), [], [human("tenant_guard.cmd(uuid)", { body })]);

  it.each<[string, string]>([
    [
      '(e) a quoted "end" that hides the outer EXCEPTION section',
      'DECLARE "end" int := 0; BEGIN PERFORM tenant_guard.begin_human_command(p); "end" := 1; RETURN 1; EXCEPTION WHEN others THEN RETURN 0; END;',
    ],
    [
      '(e) a quoted "case" that hides it',
      'DECLARE "case" int := 0; BEGIN PERFORM tenant_guard.begin_human_command(p); "case" := 1; RETURN 1; EXCEPTION WHEN others THEN RETURN 0; END;',
    ],
    [
      "a quoted identifier that holds a BEGIN and a fake preamble (the old recorded limit 1)",
      'DECLARE "begin perform tenant_guard.begin_human_command(p);" int; BEGIN RETURN 1; END;',
    ],
  ])("fails a human entry point with %s", (_name, body) => {
    expect(codes(humanWith(body))).toEqual([
      "COMMAND_HUMAN_NO_PREAMBLE tenant_guard.cmd(uuid)",
    ]);
  });

  it('passes a human entry point whose quoted identifiers are only names: v."end", "case"', () => {
    expect(
      humanWith(
        'DECLARE "case" int; BEGIN v_ctx := tenant_guard.begin_human_command(p, \'people.manage_members\'); "case" := v."end"; RETURN v_ctx; END;',
      ).failures,
    ).toEqual([]);
  });
});

// AL-2674 A9 (plan 15.2): on Supabase's own image the guard cannot be granted
// anything on `auth`, so no function in a command schema may name it.
describe("evaluateTenantRlsCatalog: command schemas never use auth (A9)", () => {
  const helper = (fn: string, body: string, language = "sql") =>
    command(fn, {
      owner: "postgres",
      definer: false,
      service_role: false,
      language,
      body,
    });

  it.each<[string, object]>([
    [
      "a guard helper that calls auth.uid()",
      helper("tenant_guard.caller_id()", "SELECT auth.uid();"),
    ],
    [
      "a platform check that reads auth.jwt()",
      helper(
        "platform.require_operator()",
        "DECLARE v uuid; BEGIN IF auth.jwt() ->> 'aal' <> 'aal2' THEN RAISE EXCEPTION 'x'; END IF; RETURN v; END;",
        "plpgsql",
      ),
    ],
    [
      "a quoted schema name with spaces",
      helper("tenant_guard.who()", 'SELECT "auth" . uid();'),
    ],
    [
      "a SQL-standard body as the catalog deparses it",
      helper(
        "tenant_guard.who()",
        "\nBEGIN ATOMIC\n SELECT auth.uid() AS uid;\nEND",
      ),
    ],
    [
      "dynamic SQL",
      helper(
        "tenant_guard.who()",
        "BEGIN EXECUTE 'select auth.uid()'; END;",
        "plpgsql",
      ),
    ],
    [
      "a human entry point",
      human("tenant_guard.cmd(uuid)", {
        body: HUMAN_BODY.replace("RETURN NULL;", "RETURN auth.uid();"),
      }),
    ],
  ])("fails %s", (_name, row) => {
    const result = evaluate([], listed(), [], [row]);
    expect(
      codes(result).filter((code: string) =>
        code.startsWith("COMMAND_READS_AUTH"),
      ),
    ).toHaveLength(1);
  });

  it.each<[string, string]>([
    [
      "the claims settings",
      "SELECT pg_catalog.current_setting('request.jwt.claims', true)::jsonb ->> 'sub';",
    ],
    ["authz", "SELECT m.id FROM authz.memberships AS m;"],
    [
      "a comment that names auth.uid()",
      "-- not auth.uid(): the claims setting\nSELECT tenant_guard.caller_id();",
    ],
    [
      "a name that only ends in auth",
      "SELECT tenant_guard.request_auth_x(), v_auth.id FROM x AS v_auth;",
    ],
  ])("passes a body that reads %s", (_name, body) => {
    const result = evaluate(
      [],
      listed(),
      [],
      [helper("tenant_guard.ok()", body)],
    );

    expect(result.failures).toEqual([]);
  });
});

describe("TENANT_RLS_CATALOG_SQL", () => {
  it("reads SQL-standard bodies and search paths that name a command schema, and checks column grants", () => {
    expect(
      TENANT_RLS_CATALOG_SQL.match(/pg_get_function_sqlbody\(p\.oid\)/g),
      "commands, wrappers, request-tenant helpers and the caller prefilter (AL-2675), the session reader callers' digest (AL-2671 N6), the staff session reach's two reads and the two reads of agents' tokens (AL-2898) read the deparsed body",
    ).toHaveLength(11);
    expect(TENANT_RLS_CATALOG_SQL).toMatch(
      /search_path=%' limit 1\) ~\* '\(tenant_guard\|platform\)'/,
    );
    expect(TENANT_RLS_CATALOG_SQL).toContain("aclexplode(att.attacl)");
    expect(TENANT_RLS_CATALOG_SQL).toContain("or c.relkind not in ('r', 'p')");
    expect(TENANT_RLS_CATALOG_SQL).toContain("'callable_definers'");
    expect(TENANT_RLS_CATALOG_SQL).toContain("'reaches_request_role'");
  });

  it("selects command rows by schema or by the guard owner, the wrappers outside the command schemas, and the unadmitted table grants", () => {
    expect(TENANT_RLS_CATALOG_SQL).toMatch(
      /n\.nspname in \('tenant_guard', 'platform'\)\s+or r\.rolname = 'tenant_guard'/,
    );
    expect(TENANT_RLS_CATALOG_SQL).toContain("'wrappers'");
    expect(TENANT_RLS_CATALOG_SQL).toContain("'grants'");
    expect(TENANT_RLS_CATALOG_SQL).toMatch(
      /'agent_token_readers'[\s\S]*?has_function_privilege\('service_role', p\.oid, 'EXECUTE'\)[\s\S]*?~\* 'agent_\(tokens\|authorization_requests\)'/,
    );
    expect(TENANT_RLS_CATALOG_SQL).toContain(
      "a.privilege_type in ('TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN')",
    );
  });
});

/**
 * AL-2675 (WP2b, second release; plan 12, WP2 exit; record D-25): the tenant
 * condition on every signed-in policy of a tenant table, each lookup once for
 * a statement, no token claim, no published tenant table, and the reviewed
 * exceptions pinned to their text (docs/security/tenant-policy-exceptions.json).
 * Policy text below is as Postgres deparses it.
 */
describe("evaluateTenantRlsCatalog: the request's tenant on every signed-in policy (AL-2675)", () => {
  const T =
    "(tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id))";

  const STAFF =
    "( SELECT authz.assignment_is('staff'::authz.membership_role) AS assignment_is)";

  const DONOR_OWN =
    "(( SELECT authz.assignment_is('donor'::authz.membership_role) AS assignment_is) AND (profile_id IN ( SELECT authz.caller_profile_ids() AS caller_profile_ids)))";

  const SUPER = "( SELECT authz.is_super_admin() AS is_super_admin)";
  const HELPER = "( SELECT authz.staff_read() AS staff_read)";

  const policy = (
    tableName: string,
    using: string | null,
    over: {
      policy?: string;
      cmd?: string;
      roles?: string[];
      using?: string | null;
      check?: string | null;
      granted?: boolean;
      permissive?: boolean;
      writable?: boolean;
    } = {},
  ) => ({
    table: tableName,
    policy: `${tableName} read`,
    cmd: "SELECT",
    roles: ["authenticated"],
    using,
    check: null,
    granted: true,
    permissive: true,
    writable: true,
    ...over,
  });

  it("checks membership isolation and its exact pin without imposing the public lookup rule", () => {
    const row = { ...table("memberships"), schema: "authz" };

    const own = policy("authz.memberships", "(user_id = auth.uid())", {
      policy: "authz memberships select own",
    });

    const pin = {
      ...own,
      reason: "Select an organization from the caller's own memberships",
    };

    const judge = (policies: object[], entries: object[]) =>
      codes(
        evaluate([row], listed(), [], [], allow(), {
          policies,
          policyExceptions: { entries },
        }),
      );

    expect(judge([own], [pin])).toEqual([]);
    expect(judge([own], [])).toEqual([
      "TENANT_CONDITION_MISSING authz.memberships",
    ]);
    expect(judge([{ ...own, using: "true" }], [pin])).toEqual([
      "POLICY_EXCEPTION_CHANGED authz.memberships",
    ]);
    expect(judge([], [pin])).toEqual([
      "POLICY_EXCEPTION_STALE authz.memberships",
    ]);
  });

  const HELPERS = [
    "authz.current_tenant_id()",
    "authz.request_tenant_id()",
    "authz.request_assignment_id()",
    "authz.request_assignment()",
  ].map((fn) => ({
    function: fn,
    body: "SELECT a.tenant_id FROM authz.request_assignment() AS a",
    // Amended by fixcheck F4 (record D-18): the gate now reads each helper's
    // search path, which the migrated helpers fix empty.
    search_path: '""',
    root: true,
  }));

  /** What the helpers call: auth.uid(), which reads the token's subject only. */
  const UID = {
    function: "auth.uid()",
    body: "SELECT COALESCE( NULLIF(current_setting('request.jwt.claim.sub', true), ''), (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub') )::uuid",
    root: false,
  };

  const TABLES = [
    table("donors"),
    table("posts"),
    table("post_comments"),
    table("currency_metadata", { tenant: false }),
  ];

  const run = (
    policies: object[],
    more: {
      tenant_helpers?: object[];
      published?: string[];
      policyExceptions?: unknown;
    } = {},
  ) =>
    evaluate(TABLES, listed(), [], [], allow(), {
      policies,
      tenant_helpers: more.tenant_helpers ?? HELPERS,
      published: more.published,
      policyExceptions: more.policyExceptions,
    });

  // Council R3: a pin freezes the command, the sorted roles and whether the
  // policy is permissive, beside its text.
  const pin = (p: {
    table: string;
    policy: string;
    using: string | null;
    cmd?: string;
    roles?: string[];
  }) => ({
    entries: [
      {
        table: p.table,
        policy: p.policy,
        using: p.using,
        check: null,
        cmd: p.cmd ?? "SELECT",
        roles: p.roles ?? ["authenticated"],
        permissive: true,
        reason: "fixture",
        ends: "WP7",
      },
    ],
  });

  it("reads deparsed text: strips enclosing parentheses and splits at the top level, outside quotes", () => {
    expect(stripParens("((a = 1))")).toBe("a = 1");
    expect(stripParens("(a = 1) AND (b = 2)")).toBe("(a = 1) AND (b = 2)");
    expect(splitTopLevel(`(${T} AND ${STAFF})`, "AND")).toEqual([T, STAFF]);
    expect(splitTopLevel(`((name = ' OR x') AND ${T})`, "OR")).toHaveLength(1);
  });

  it("passes the tenant condition with a class term and a deny-all policy, and fails a super-admin branch beside it and the branch alone (D-18: council R2: the branch alone fails; AL-2675, WP2c rest B: the branch beside the tenant condition fails too, and the read's class term is the staff-read helper)", () => {
    const result = run([
      policy("donors", `(${T} AND ${HELPER})`),
      policy("donors", `(${T} AND (${HELPER} OR ${DONOR_OWN}))`, {
        policy: "own",
      }),
      policy("donors", "false", { policy: "deny", cmd: "ALL", check: "false" }),
    ]);

    expect(result.failures).toEqual([]);
    expect(result.counts.tenantPolicies).toBe(3);
    expect(
      codes(
        run([
          policy(
            "donors",
            `(${SUPER} OR (${T} AND (${HELPER} OR ${DONOR_OWN})))`,
            {
              policy: "own",
            },
          ),
        ]),
      ),
    ).toEqual([
      "TENANT_CONDITION_MISSING donors",
      "POLICY_SUPER_ADMIN_BRANCH donors",
    ]);

    for (const alone of [SUPER, `(${SUPER})`]) {
      expect(
        codes(run([policy("donors", alone, { policy: "super" })])),
        alone,
      ).toEqual([
        "TENANT_CONDITION_MISSING donors",
        "POLICY_SUPER_ADMIN_BRANCH donors",
      ]);
    }
  });

  // Council R2: Postgres reads a missing USING as true for every row, and a
  // missing WITH CHECK as the USING; the gate judges what each command
  // effectively admits, not only the text that is there.
  it("judges each command's effective predicate: a missing USING admits every row, a missing WITH CHECK is the USING (D-18, AL-2675: the read stands on the staff-read helper, the writes keep the bare staff check)", () => {
    const T_STAFF = `(${T} AND ${STAFF})`;

    for (const [cmd, using, check] of [
      ["SELECT", null, null],
      ["DELETE", null, null],
      ["UPDATE", null, T_STAFF],
      ["ALL", null, T_STAFF],
      ["ALL", null, null],
      ["INSERT", null, null],
    ] as const) {
      const open = policy("donors", using, { policy: "open", cmd, check });
      expect(codes(run([open])), `${cmd} ${using} ${check}`).toContain(
        "TENANT_CONDITION_MISSING donors",
      );
    }

    for (const [cmd, using, check] of [
      ["UPDATE", T_STAFF, null],
      ["ALL", T_STAFF, null],
      ["INSERT", null, T_STAFF],
      ["SELECT", `(${T} AND ${HELPER})`, null],
    ] as const) {
      expect(
        run([policy("donors", using, { policy: "bound", cmd, check })])
          .failures,
        `${cmd} ${using} ${check}`,
      ).toEqual([]);
    }
  });

  it("fails a policy that admits a row without the tenant condition, naming it", () => {
    for (const using of [
      // Membership alone, today's form (NR-01).
      "authz.has_staff_membership(tenant_id, NULL::authz.staff_role[])",
      // An own-row branch beside the tenant-bound one.
      `((${T} AND ${STAFF}) OR (profile_id IN ( SELECT authz.caller_profile_ids() AS caller_profile_ids)))`,
      // The global rows of a table are not the tenant condition.
      `((tenant_id IS NULL) OR ${T})`,
    ]) {
      const result = run([policy("donors", using)]);
      expect(codes(result), using).toContain("TENANT_CONDITION_MISSING donors");
    }
  });

  it("Q6, since WP2c's rest: accepts no super-admin disjunct beside the tenant condition and fails any other disjunct (D-18, AL-2675: Q6's one super-admin disjunct no longer passes)", () => {
    expect(tenantBound(`(${SUPER} OR (${T} AND ${HELPER}))`)).toBe(false);
    expect(tenantBound(`(${SUPER} OR ${SUPER} OR (${T} AND ${HELPER}))`)).toBe(
      false,
    );
    expect(tenantBound(`((${T} AND ${HELPER}) OR (${T} AND ${STAFF}))`)).toBe(
      true,
    );

    for (const other of [
      "( SELECT authz.has_membership(( SELECT authz.current_tenant_id() AS current_tenant_id)) AS has_membership)",
      "(( SELECT auth.uid() AS uid) IS NOT NULL)",
      "authz.is_super_admin()",
      SUPER,
    ]) {
      const result = run([
        policy("donors", `(${other} OR (${T} AND ${HELPER}))`),
      ]);

      expect(codes(result), other).toContain("TENANT_CONDITION_MISSING donors");
    }
  });

  it("fails a lookup that runs once for every row: a bare call, a call that takes a column, and the constant-argument form TP1 measured", () => {
    expect(perRowLookups(`(${T} AND ${STAFF})`)).toEqual([]);
    // A cast to an authz type is not a call.
    expect(perRowLookups("(role = 'staff'::authz.membership_role)")).toEqual(
      [],
    );

    for (const using of [
      `(${T} AND authz.assignment_is('staff'::authz.membership_role))`,
      `(${T} AND ( SELECT authz.has_staff_membership(donors.tenant_id, NULL::authz.staff_role[]) AS has_staff_membership))`,
      `(${T} AND authz.has_staff_membership(( SELECT authz.current_tenant_id() AS current_tenant_id), NULL::authz.staff_role[]))`,
    ]) {
      const result = run([policy("donors", using)]);
      expect(codes(result), using).toContain("POLICY_LOOKUP_PER_ROW donors");
    }
  });

  it("fails a policy anywhere in public, and a tenant helper, that reads the token claim", () => {
    const claim =
      "(tenant_id = (((auth.jwt() -> 'app_metadata'::text) ->> 'tenant_id'::text))::uuid)";

    expect(codes(run([policy("post_comments", claim)]))).toContain(
      "POLICY_READS_TOKEN_CLAIM post_comments",
    );

    const helper = run([], {
      tenant_helpers: [
        ...HELPERS.slice(1),
        {
          function: "authz.current_tenant_id()",
          body: "SELECT ((auth.jwt() -> 'app_metadata') ->> 'tenant_id')::uuid",
        },
      ],
    });

    expect(codes(helper)).toContain(
      "TENANT_HELPER_READS_CLAIM authz.current_tenant_id()",
    );

    // A comment that mentions the claim is not a read of it.
    const commented = run([], {
      tenant_helpers: HELPERS.map((h) => ({
        ...h,
        body: `-- no longer reads app_metadata\n${h.body}`,
      })),
    });

    expect(commented.failures).toEqual([]);
    expect(codes(run([], { tenant_helpers: HELPERS.slice(1) }))).toContain(
      "TENANT_HELPER_MISSING authz.current_tenant_id",
    );
  });

  // Council R12 (a): the helpers' bodies are not all they run. The gate
  // reads every overload of each helper, keyed by signature so that one
  // cannot hide another, and every function they call: none may read the
  // tenant from the token, and a function they call may read its subject only.
  it("fails an overload of a helper and a function a helper calls that reads the token claim, and passes auth.uid()'s read of the subject", () => {
    expect(run([], { tenant_helpers: [...HELPERS, UID] }).failures).toEqual([]);

    const overload = {
      function: "authz.current_tenant_id(uuid)",
      body: "SELECT ((auth.jwt() -> 'app_metadata') ->> 'tenant_id')::uuid",
      // Amended by fixcheck F4 (record D-18): an empty search path, so the
      // case judges the claim read alone.
      search_path: '""',
      root: true,
    };

    for (const order of [
      [...HELPERS, overload],
      [overload, ...HELPERS],
    ]) {
      expect(codes(run([], { tenant_helpers: order }))).toEqual([
        "TENANT_HELPER_READS_CLAIM authz.current_tenant_id(uuid)",
      ]);
    }

    for (const body of [
      "SELECT ((auth.jwt() -> 'app_metadata') ->> 'tenant_id')::uuid",
      "SELECT (current_setting('request.jwt.claims', true)::jsonb ->> 'tenant_id')::uuid",
      "SELECT current_setting('request.jwt.claim.app_metadata', true)",
    ]) {
      const called = {
        function: "private.tenant_of_token()",
        body,
        root: false,
      };

      expect(
        codes(run([], { tenant_helpers: [...HELPERS, UID, called] })),
        body,
      ).toEqual(["TENANT_HELPER_READS_CLAIM private.tenant_of_token()"]);
    }

    // The helpers themselves may not read the subject from the claims either.
    expect(
      codes(
        run([], {
          tenant_helpers: [
            ...HELPERS.slice(1),
            { ...HELPERS[0], body: UID.body },
          ],
        }),
      ),
    ).toEqual(["TENANT_HELPER_READS_CLAIM authz.current_tenant_id()"]);
  });

  // Council R12 (b): a row compared with a bare auth.uid() runs it once for
  // every row; the rule saw only authz calls.
  it("fails a bare auth.uid() in a policy as a per-row lookup, and passes it as a whole sub-select", () => {
    const bare = `(${T} AND (author_id = auth.uid()))`;
    expect(perRowLookups(bare)).toEqual(["auth.uid()"]);
    expect(codes(run([policy("donors", bare)]))).toEqual([
      "POLICY_LOOKUP_PER_ROW donors",
    ]);
    const wrapped = `(${T} AND (author_id = ( SELECT auth.uid() AS uid)))`;
    expect(perRowLookups(wrapped)).toEqual([]);
    expect(run([policy("donors", wrapped)]).failures).toEqual([]);
  });

  it("Q3, Q4: pins a reviewed exception to its text, on a tenant table or not, and fails it when the text changes or the policy is gone", () => {
    const posts = policy(
      "posts",
      "((status = 'published'::text) AND (visibility = 'public'::text))",
      { policy: "tanstack browser read" },
    );

    const comments = policy(
      "post_comments",
      "(EXISTS ( SELECT 1 FROM posts p WHERE (p.id = post_comments.post_id)))",
      { policy: "tanstack browser read" },
    );

    expect(run([posts], { policyExceptions: pin(posts) }).failures).toEqual([]);
    expect(
      run([comments], { policyExceptions: pin(comments) }).failures,
    ).toEqual([]);
    expect(codes(run([posts]))).toContain("TENANT_CONDITION_MISSING posts");
    const widened = { ...posts, using: "(status = 'published'::text)" };
    expect(codes(run([widened], { policyExceptions: pin(posts) }))).toEqual([
      "POLICY_EXCEPTION_CHANGED posts",
    ]);
    const opened = { ...comments, using: "true" };
    expect(codes(run([opened], { policyExceptions: pin(comments) }))).toEqual([
      "POLICY_EXCEPTION_CHANGED post_comments",
    ]);
    expect(codes(run([], { policyExceptions: pin(posts) }))).toEqual([
      "POLICY_EXCEPTION_STALE posts",
    ]);

    const malformed = {
      entries: [{ table: "posts", policy: "x", using: null, check: null }],
    };

    expect(codes(run([], { policyExceptions: malformed }))).toEqual([
      "POLICY_EXCEPTIONS_MALFORMED posts",
    ]);
  });

  // Council R3: a pin freezes what was reviewed, not only the text. The same
  // text recreated FOR ALL, for other roles, or restrictive, is another policy.
  it("fails a pinned exception recreated for another command, other roles or as restrictive, and an entry that does not pin them", () => {
    const roles = ["anon", "authenticated"];

    const posts = policy(
      "posts",
      "((status = 'published'::text) AND (visibility = 'public'::text))",
      { policy: "tanstack browser read", roles },
    );

    const pinned = pin({ ...posts, roles });
    expect(run([posts], { policyExceptions: pinned }).failures).toEqual([]);
    // Roles are compared sorted.
    expect(
      run([{ ...posts, roles: ["authenticated", "anon"] }], {
        policyExceptions: pinned,
      }).failures,
    ).toEqual([]);

    for (const changed of [
      { ...posts, cmd: "ALL" },
      { ...posts, roles: ["public"] },
      { ...posts, roles: ["authenticated"] },
      { ...posts, permissive: false },
    ]) {
      expect(
        codes(run([changed], { policyExceptions: pinned })),
        JSON.stringify(changed),
      ).toEqual(["POLICY_EXCEPTION_CHANGED posts"]);
    }

    const [pinnedPolicy] = pinned.entries;
    assert.isDefined(pinnedPolicy);

    for (const field of ["cmd", "roles", "permissive"]) {
      const entry = Object.fromEntries(
        Object.entries(pinnedPolicy).filter(([key]) => key !== field),
      );

      expect(
        codes(run([posts], { policyExceptions: { entries: [entry] } })),
        field,
      ).toContain("POLICY_EXCEPTIONS_MALFORMED posts");
    }
  });

  it("leaves no table on the parent-scoped list once the four post tables carry their own tenant (WP7 pull request 1, AL-2680): post_comments is judged as a tenant table, its signed-in read needs the request's tenant, and its anonymous read stands only as a pinned exception", () => {
    expect(PARENT_SCOPED_TABLES).toEqual([]);

    const parent =
      "(EXISTS ( SELECT 1 FROM posts parent_post WHERE (parent_post.id = post_comments.post_id)))";

    const signedIn = policy("post_comments", `(${T} AND ${parent})`, {
      policy: "post_comments tenant read",
    });

    expect(run([signedIn]).failures).toEqual([]);

    const unbound = policy("post_comments", parent, {
      policy: "post_comments tenant read",
    });

    expect(codes(run([unbound]))).toEqual([
      "TENANT_CONDITION_MISSING post_comments",
    ]);

    const anonymous = policy("post_comments", parent, {
      policy: "post_comments anonymous read",
      roles: ["anon"],
    });

    expect(codes(run([signedIn, anonymous]))).toEqual([
      "TENANT_CONDITION_MISSING post_comments",
    ]);
    expect(
      run([signedIn, anonymous], {
        policyExceptions: pin({ ...anonymous, roles: ["anon"] }),
      }).failures,
    ).toEqual([]);
    expect(run([policy("currency_metadata", "true")]).failures).toEqual([]);
  });

  // Council R3: a FOR ALL policy also writes. Where signed-in users hold no
  // write grant, only a plain deny may stand.
  it("fails a FOR ALL policy that is not a plain deny where no signed-in role holds a write privilege", () => {
    const T_STAFF = `(${T} AND ${STAFF})`;

    const all = (over: Parameters<typeof policy>[2]) =>
      policy("donors", T_STAFF, { policy: "all", cmd: "ALL", ...over });

    expect(codes(run([all({ check: T_STAFF, writable: false })]))).toEqual([
      "WRITE_POLICY_WITHOUT_GRANT donors",
    ]);
    expect(run([all({ check: T_STAFF, writable: true })]).failures).toEqual([]);

    for (const check of ["false", null]) {
      expect(
        run([all({ using: "false", check, writable: false })]).failures,
        String(check),
      ).toEqual([]);
    }
  });

  // The coordinator's follow-up on activation review Q7: no signed-in write
  // policy on a table where signed-in users hold no write grant, so a grant
  // that comes back by accident fails CI instead of being admitted.
  it("fails an INSERT, UPDATE or DELETE policy whose command no signed-in role holds a privilege for (D-18, AL-2675: the staff-wide read beside it calls the staff-read helper)", () => {
    const T_STAFF = `(${T} AND ${STAFF})`;

    for (const cmd of ["INSERT", "UPDATE", "DELETE"]) {
      const write = policy("donors", cmd === "INSERT" ? null : T_STAFF, {
        policy: `donors ${cmd.toLowerCase()}`,
        cmd,
        check: cmd === "DELETE" ? null : T_STAFF,
        granted: false,
      });

      expect(codes(run([write])), cmd).toEqual([
        "WRITE_POLICY_WITHOUT_GRANT donors",
      ]);
      expect(run([{ ...write, granted: true }]).failures, cmd).toEqual([]);
    }

    // A FOR ALL policy also governs reads, as the finance tables' deny-all
    // policies do beside their SELECT grant; a read policy is not a write.
    expect(
      run([
        policy("donors", "false", {
          cmd: "ALL",
          check: "false",
          granted: false,
        }),
        policy("donors", `(${T} AND ${HELPER})`, {
          policy: "read",
          granted: false,
        }),
      ]).failures,
    ).toEqual([]);
  });

  it("fails a tenant table in a publication, the post tables among them since WP7 pull request 1 (AL-2680), and passes a published table with no tenant", () => {
    expect(codes(run([], { published: ["donors"] }))).toEqual([
      "TENANT_TABLE_PUBLISHED donors",
    ]);
    expect(codes(run([], { published: ["post_comments"] }))).toEqual([
      "TENANT_TABLE_PUBLISHED post_comments",
    ]);
    expect(run([], { published: ["currency_metadata"] }).failures).toEqual([]);
  });

  // Fixcheck F4: a request-tenant helper sets an empty search path, so a call
  // it makes without a schema resolves in pg_catalog only; a function it calls
  // is read for what it reads, as before.
  it("fails a request-tenant helper without an empty search path, and passes a function it calls without one", () => {
    for (const search_path of [null, "public", '"$user", public']) {
      expect(
        codes(
          run([], {
            tenant_helpers: [
              { ...HELPERS[0], search_path },
              ...HELPERS.slice(1),
            ],
          }),
        ),
        String(search_path),
      ).toEqual(["TENANT_HELPER_SEARCH_PATH authz.current_tenant_id()"]);
    }

    expect(
      run([], { tenant_helpers: [...HELPERS, { ...UID, search_path: null }] })
        .failures,
    ).toEqual([]);
  });

  it("selects every signed-in policy of public, the request-tenant helpers and the published tables (D-18, AL-2675, record D-109 (g): a role reaches a policy as Postgres applies it, by USAGE; issue 2675's real-stack gate case plants a role held WITH INHERIT FALSE)", () => {
    expect(TENANT_RLS_CATALOG_SQL).toContain("'policies'");
    // Amended by fixcheck F4 (record D-18): the selection named PUBLIC and
    // authenticated only; it is now every policy that names PUBLIC or a role
    // that authenticated or anon holds by membership, which the real-stack
    // cases of issue 2675 plant ("the catalog gate").
    expect(TENANT_RLS_CATALOG_SQL).not.toContain(
      "p.polroles && array[0::oid, 'authenticated'::regrole::oid]",
    );
    expect(TENANT_RLS_CATALOG_SQL).toContain(
      "unnest(array['authenticated', 'anon']) g(r)",
    );
    expect(TENANT_RLS_CATALOG_SQL).toContain(
      "pg_has_role(g.r, x.rid, 'USAGE')",
    );
    expect(TENANT_RLS_CATALOG_SQL).toContain("'search_path', (select substr");
    expect(TENANT_RLS_CATALOG_SQL).toMatch(
      /p\.proname in \('current_tenant_id', 'request_tenant_id', 'request_assignment_id', 'request_assignment'\)/,
    );
    expect(TENANT_RLS_CATALOG_SQL).toContain("from pg_publication_tables t");
    // The privilege each write policy's command needs, for authenticated,
    // and for anon as well when the policy is TO public.
    expect(TENANT_RLS_CATALOG_SQL).toContain("'granted'");
    expect(TENANT_RLS_CATALOG_SQL).toContain(
      "has_any_column_privilege(g.r, c.oid, 'INSERT')",
    );
    expect(TENANT_RLS_CATALOG_SQL).toContain(
      "has_table_privilege(g.r, c.oid, 'DELETE')",
    );
    // Council R3: whether the policy is permissive, and whether a signed-in
    // role holds any write privilege (for FOR ALL policies).
    expect(TENANT_RLS_CATALOG_SQL).toContain("'permissive', p.polpermissive");
    expect(TENANT_RLS_CATALOG_SQL).toContain("'writable'");
    // Council R12 (a): every function the helpers reach, marked root or not.
    expect(TENANT_RLS_CATALOG_SQL).toContain("with recursive reach");
    expect(TENANT_RLS_CATALOG_SQL).toContain("'root'");
  });
});

describe("tenant keys", () => {
  const judge = (
    tenant_keys: { table: string; keyed: boolean }[],
    payload_installed: boolean,
  ) =>
    codes(
      evaluateTenantRlsCatalog(
        {
          tables: [],
          definers: [],
          commands: [],
          wrappers: [],
          grants: [],
          policies: [],
          published: [],
          tenant_delete_violations: [],
          tenant_update_violations: [],
          tenant_keys,
          payload_installed,
        },
        listed(),
        allow(),
        { entries: [] },
        [],
        undefined,
        [],
        { entries: [], reviewed: {} },
      ),
    );

  const cms = (keyed: (table: string) => boolean) =>
    keyExceptions.tables.map((name) => ({ table: name, keyed: keyed(name) }));

  it("admits the listed CMS selectors and fails an unlisted table without a key", () => {
    expect(
      judge(
        cms(() => false),
        true,
      ),
    ).toEqual([]);
    expect(
      judge(
        [...cms(() => false), { table: "public.planted", keyed: false }],
        true,
      ),
    ).toEqual(["TENANT_KEY_MISSING public.planted"]);
  });

  it("lists no CMS tenant selector any more, so an unkeyed cms tenant_id table fails as any other (D-18: WP6 part 2b drops the prototype's tenant_id tables and empties the list)", () => {
    expect(keyExceptions.tables).toEqual([]);
    expect(judge([{ table: "cms.pages", keyed: false }], true)).toEqual([
      "TENANT_KEY_MISSING cms.pages",
    ]);
    expect(judge([], false)).toEqual([]);
  });
});

describe("WP8a worker wrapper rules (TP2 section 11)", () => {
  const lanes = [
    command(
      "tenant_guard.apply_account_event(p_tenant_id uuid, p_event_id uuid, p_attempt integer)",
    ),
    command(
      "tenant_guard.acquire_workflow_work_claim(p_tenant_id uuid, p_subject_type text, p_subject_id text, p_claimed_by text, p_ttl_seconds integer)",
    ),
    command(
      "tenant_guard.release_workflow_work_claim(p_tenant_id uuid, p_claim_id uuid, p_status text)",
    ),
  ];

  const judge = (wrappers: object[]) =>
    evaluate([], listed(), [], lanes, allow(), { wrappers });

  it("passes a compliant worker wrapper that derives the tenant from a stored anchor and performs no writes (D-18, R1b, #2776's third item: the anchor is one whole single-table read; the JOIN this fixture read through fails now, as E4 shows)", () => {
    const body = `
      DECLARE v_tenant uuid;
      BEGIN
        SELECT e.tenant_id INTO v_tenant
          FROM public.stripe_connect_events AS e
         WHERE e.id = p_event_id;
        IF v_tenant IS NULL THEN
          RETURN pg_catalog.jsonb_build_object('event_id', p_event_id, 'outcome', 'unknown_anchor');
        END IF;
        RETURN tenant_guard.apply_account_event(v_tenant, p_event_id, p_attempt);
      END;
    `;

    const result = judge([
      wrapper(
        "public.apply_account_event(p_event_id uuid, p_attempt integer)",
        body,
        {
          service_role: true,
        },
      ),
    ]);

    expect(result.failures).toEqual([]);
  });

  it("allows a tenant expectation only as a restrictive equality on the stored worker anchor", () => {
    const fn =
      "public.check_event(p_expected_tenant_id uuid, p_event_id uuid, p_attempt integer)";

    const judgePredicate = (predicate: string, tenant = "v_t") =>
      judge([
        wrapper(
          fn,
          `DECLARE v_t uuid; BEGIN
      SELECT e.tenant_id INTO v_t FROM public.stripe_connect_events AS e WHERE ${predicate};
      IF v_t IS NULL THEN RAISE EXCEPTION 'absent'; END IF;
      RETURN tenant_guard.apply_account_event(${tenant},p_event_id,p_attempt); END;`,
          { service_role: true, language: "plpgsql" },
        ),
      ]);

    const expected = "e.tenant_id = p_expected_tenant_id AND e.id = p_event_id";
    expect(judgePredicate(expected).failures).toEqual([]);

    for (const predicate of [
      "e.id = p_event_id",
      "e.id = p_expected_tenant_id AND e.id = p_event_id",
      "e.tenant_id = p_expected_tenant_id AND true",
      "e.tenant_id = p_expected_tenant_id AND e.id = e.id",
      "e.tenant_id = p_expected_tenant_id AND e.tenant_id = p_event_id",
      `${expected} OR e.id = p_event_id`,
    ]) {
      expect(codes(judgePredicate(predicate))).toContain(
        `WORKER_WRAPPER_TENANT_ARGUMENT ${fn}`,
      );
    }

    expect(codes(judgePredicate(expected, "p_expected_tenant_id"))).toContain(
      `WORKER_WRAPPER_TENANT_ARGUMENT ${fn}`,
    );
  });

  it.each<[string, (body: string) => string]>([
    [
      "a positional argument",
      (body) => body.replace("v_t,p_event_id,", "v_t,$1,"),
    ],
    [
      "an expectation inside COALESCE",
      (body) =>
        body.replace(
          "= p_expected_tenant_id",
          "= COALESCE(p_expected_tenant_id,p_event_id)",
        ),
    ],
    [
      "a local copy of the expectation",
      (body) =>
        body
          .replace(
            "v_t uuid;",
            "v_t uuid; v_copy uuid := p_expected_tenant_id;",
          )
          .replace("= p_expected_tenant_id AND", "= v_copy AND"),
    ],
    [
      "an alias for the event key",
      (body) =>
        body.replace("v_key uuid := p_event_id", "v_key ALIAS FOR p_event_id"),
    ],
    [
      "the expectation forwarded again",
      (body) => body.replace("v_t,p_event_id,", "v_t,p_expected_tenant_id,"),
    ],
    [
      "a selected column other than tenant_id",
      (body) => body.replace("SELECT e.tenant_id", "SELECT e.id"),
    ],
    [
      "a lookup function in place of the stored row",
      (body) =>
        body.replace(
          "public.stripe_connect_events AS e",
          "public.resolve_verified_host(p_host) AS e",
        ),
    ],
  ])("refuses a worker expectation with %s", (_label, change) => {
    const fn =
      "public.check_event(p_expected_tenant_id uuid, p_event_id uuid, p_attempt integer, p_host text)";

    const body = `DECLARE v_key uuid := p_event_id; v_t uuid; BEGIN
      SELECT e.tenant_id INTO v_t FROM public.stripe_connect_events AS e
       WHERE e.tenant_id = p_expected_tenant_id AND e.id = v_key;
      RETURN tenant_guard.apply_account_event(v_t,p_event_id,p_attempt); END;`;

    const judgeSql = (sql: string) =>
      judge([wrapper(fn, sql, { service_role: true, language: "plpgsql" })]);

    expect(judgeSql(body).failures).toEqual([]);
    expect(codes(judgeSql(change(body)))).toContain(
      `WORKER_WRAPPER_TENANT_ARGUMENT ${fn}`,
    );
  });

  it("allows only the listed P1 workflow claim wrappers to pass a tenant argument", () => {
    const result = judge([
      wrapper(
        "public.acquire_workflow_work_claim(p_tenant_id uuid, p_subject_type text, p_subject_id text, p_claimed_by text, p_ttl_seconds integer)",
        "BEGIN RETURN tenant_guard.acquire_workflow_work_claim(p_tenant_id, p_subject_type, p_subject_id, p_claimed_by, p_ttl_seconds); END;",
        { service_role: true },
      ),
      wrapper(
        "public.release_workflow_work_claim(p_tenant_id uuid, p_claim_id uuid, p_status text)",
        "BEGIN RETURN tenant_guard.release_workflow_work_claim(p_tenant_id, p_claim_id, p_status); END;",
        { service_role: true },
      ),
    ]);

    expect(result.failures).toEqual([]);
  });

  it.each<[string, string, string]>([
    [
      "passes a named p_tenant_id parameter as first argument",
      "public.bad_named(p_tenant_id uuid, p_event_id uuid, p_attempt integer)",
      "BEGIN RETURN tenant_guard.apply_account_event(p_tenant_id, p_event_id, p_attempt); END;",
    ],
    [
      "passes a differently named parameter as first argument",
      "public.bad_alias(p_org uuid, p_event_id uuid, p_attempt integer)",
      "BEGIN RETURN tenant_guard.apply_account_event(p_org, p_event_id, p_attempt); END;",
    ],
    [
      "passes positional parameter $1 as first argument",
      "public.bad_positional(uuid, uuid, integer)",
      "SELECT tenant_guard.apply_account_event($1, $2, $3);",
    ],
    [
      "declares a tenant parameter copied through a local variable",
      "public.bad_copy(p_tenant_id uuid, p_event_id uuid, p_attempt integer)",
      "DECLARE v_t uuid; BEGIN v_t := p_tenant_id; RETURN tenant_guard.apply_account_event(v_t, p_event_id, p_attempt); END;",
    ],
    [
      "mimics workflow claim under another wrapper name",
      "public.bad_claim_copy(p_tenant_id uuid)",
      "SELECT tenant_guard.acquire_workflow_work_claim(p_tenant_id, 'a', 'b', 'c', 60);",
    ],
  ])(
    "fails WORKER_WRAPPER_TENANT_ARGUMENT when wrapper %s",
    (_label, fn, body) => {
      const result = judge([wrapper(fn, body, { service_role: true })]);
      expect(codes(result)).toEqual([`WORKER_WRAPPER_TENANT_ARGUMENT ${fn}`]);
    },
  );

  it.each<[string, string]>([
    [
      "INSERT INTO",
      "DECLARE v_tenant uuid; BEGIN SELECT e.tenant_id INTO v_tenant FROM public.stripe_connect_events AS e WHERE e.id = p_event_id; INSERT INTO public.audit_logs(tenant_id) VALUES (v_tenant); RETURN tenant_guard.apply_account_event(v_tenant, p_event_id, p_attempt); END;",
    ],
    [
      "UPDATE ... SET",
      "DECLARE v_tenant uuid; BEGIN SELECT e.tenant_id INTO v_tenant FROM public.stripe_connect_events AS e WHERE e.id = p_event_id; UPDATE public.stripe_raw_events SET processing_status = 'processing' WHERE id = p_event_id; RETURN tenant_guard.apply_account_event(v_tenant, p_event_id, p_attempt); END;",
    ],
    [
      "DELETE FROM",
      "DECLARE v_tenant uuid; BEGIN SELECT e.tenant_id INTO v_tenant FROM public.stripe_connect_events AS e WHERE e.id = p_event_id; DELETE FROM public.stripe_raw_events WHERE id = p_event_id; RETURN tenant_guard.apply_account_event(v_tenant, p_event_id, p_attempt); END;",
    ],
    [
      "MERGE INTO",
      "DECLARE v_tenant uuid; BEGIN SELECT e.tenant_id INTO v_tenant FROM public.stripe_connect_events AS e WHERE e.id = p_event_id; MERGE INTO public.stripe_raw_events t USING (SELECT p_event_id id) s ON t.id = s.id WHEN MATCHED THEN DO NOTHING; RETURN tenant_guard.apply_account_event(v_tenant, p_event_id, p_attempt); END;",
    ],
    [
      "dynamic EXECUTE UPDATE",
      "DECLARE v_tenant uuid; BEGIN SELECT e.tenant_id INTO v_tenant FROM public.stripe_connect_events AS e WHERE e.id = p_event_id; EXECUTE 'UPDATE public.stripe_raw_events SET processing_status = ''x'' WHERE id = $1' USING p_event_id; RETURN tenant_guard.apply_account_event(v_tenant, p_event_id, p_attempt); END;",
    ],
  ])("fails WORKER_WRAPPER_WRITES when wrapper contains %s", (_label, body) => {
    const fn = "public.writing_wrapper(p_event_id uuid, p_attempt integer)";
    const result = judge([wrapper(fn, body, { service_role: true })]);
    expect(codes(result)).toEqual([`WORKER_WRAPPER_WRITES ${fn}`]);
  });

  it("does not false-positive WORKER_WRAPPER_WRITES on FOR NO KEY UPDATE or prose error literals (D-18, R1b, #2776's third item: a single-table read, since a JOIN no longer passes the anchor rule)", () => {
    const fn =
      "public.readonly_lock_wrapper(p_event_id uuid, p_attempt integer)";

    const body = `
      DECLARE v_tenant uuid;
      BEGIN
        SELECT e.tenant_id INTO v_tenant
          FROM public.stripe_connect_events AS e
         WHERE e.id = p_event_id
           FOR NO KEY UPDATE;
        IF v_tenant IS NULL THEN
          RAISE EXCEPTION 'cannot update or delete unknown anchor';
        END IF;
        RETURN tenant_guard.apply_account_event(v_tenant, p_event_id, p_attempt);
      END;
    `;

    const result = judge([wrapper(fn, body, { service_role: true })]);
    expect(result.failures).toEqual([]);
  });

  it.each<[string, string, string]>([
    [
      "passes a caller value through a SELECT that reads no stored row",
      "public.bad_select(p_owner uuid, p_event_id uuid, p_attempt integer)",
      "SELECT tenant_guard.apply_account_event((SELECT p_owner), p_event_id, p_attempt);",
    ],
    [
      "copies a caller value into the variable it passes",
      "public.bad_assign(p_owner uuid, p_event_id uuid, p_attempt integer)",
      "DECLARE v_t uuid; BEGIN v_t := p_owner; RETURN tenant_guard.apply_account_event(v_t, p_event_id, p_attempt); END;",
    ],
    [
      "selects a caller value into the variable without reading a table",
      "public.bad_select_into(p_owner uuid, p_event_id uuid, p_attempt integer)",
      "DECLARE v_t uuid; BEGIN SELECT p_owner INTO v_t; RETURN tenant_guard.apply_account_event(v_t, p_event_id, p_attempt); END;",
    ],
    [
      "overwrites the stored read with a caller value",
      "public.bad_overwrite(p_owner uuid, p_event_id uuid, p_attempt integer)",
      "DECLARE v_t uuid; BEGIN SELECT e.tenant_id INTO v_t FROM public.stripe_connect_events AS e WHERE e.id = p_event_id; v_t := p_owner; RETURN tenant_guard.apply_account_event(v_t, p_event_id, p_attempt); END;",
    ],
    [
      "reads the tenant through a function the gate cannot see into",
      "public.bad_lookup(p_owner uuid, p_event_id uuid, p_attempt integer)",
      "SELECT tenant_guard.apply_account_event((SELECT public.lookup_owner(p_owner)), p_event_id, p_attempt);",
    ],
  ])(
    "fails WORKER_WRAPPER_TENANT_ARGUMENT when the first argument is not a verifiable read of a stored anchor: %s",
    (_label, fn, body) => {
      const result = judge([wrapper(fn, body, { service_role: true })]);
      expect(codes(result)).toContain(`WORKER_WRAPPER_TENANT_ARGUMENT ${fn}`);
    },
  );

  it("accepts the stored-anchor read as a scalar subquery and through a variable read once from a table", () => {
    const result = judge([
      wrapper(
        "public.scalar_anchor(p_event_id uuid, p_attempt integer)",
        "SELECT tenant_guard.apply_account_event((SELECT e.tenant_id FROM public.stripe_connect_events AS e WHERE e.id = p_event_id), p_event_id, p_attempt);",
        { service_role: true, language: "sql" },
      ),
      wrapper(
        "public.variable_anchor(p_event_id uuid, p_attempt integer)",
        "DECLARE v_tenant uuid; BEGIN SELECT e.tenant_id INTO v_tenant FROM public.stripe_connect_events AS e WHERE e.id = p_event_id; IF v_tenant IS NULL THEN RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor'); END IF; RETURN tenant_guard.apply_account_event(v_tenant, p_event_id, p_attempt); END;",
        { service_role: true, language: "plpgsql" },
      ),
    ]);

    expect(result.failures).toEqual([]);
  });

  it.each<[string, string, string | undefined]>([
    [
      "TRUNCATE",
      "DECLARE v_tenant uuid; BEGIN SELECT e.tenant_id INTO v_tenant FROM public.stripe_connect_events AS e WHERE e.id = p_event_id; TRUNCATE public.fixture_rows; RETURN tenant_guard.apply_account_event(v_tenant, p_event_id, p_attempt); END;",
      "plpgsql",
    ],
    [
      "a call to a function that may write",
      "DECLARE v_tenant uuid; BEGIN SELECT e.tenant_id INTO v_tenant FROM public.stripe_connect_events AS e WHERE e.id = p_event_id; PERFORM public.rebuild_fixture(p_event_id); RETURN tenant_guard.apply_account_event(v_tenant, p_event_id, p_attempt); END;",
      "plpgsql",
    ],
    [
      "a session setting change",
      "DECLARE v_tenant uuid; BEGIN SELECT e.tenant_id INTO v_tenant FROM public.stripe_connect_events AS e WHERE e.id = p_event_id; PERFORM pg_catalog.set_config('app.flag', 'on', true); RETURN tenant_guard.apply_account_event(v_tenant, p_event_id, p_attempt); END;",
      "plpgsql",
    ],
    [
      "dynamic SQL whose text the gate cannot read",
      "DECLARE v_tenant uuid; BEGIN SELECT e.tenant_id INTO v_tenant FROM public.stripe_connect_events AS e WHERE e.id = p_event_id; EXECUTE pg_catalog.format('SELECT %s', 1); RETURN tenant_guard.apply_account_event(v_tenant, p_event_id, p_attempt); END;",
      "plpgsql",
    ],
    [
      "a SQL-language SELECT INTO, which creates a table",
      "SELECT e.* INTO public.event_copy FROM public.stripe_connect_events AS e; SELECT tenant_guard.apply_account_event((SELECT e.tenant_id FROM public.stripe_connect_events AS e WHERE e.id = p_event_id), p_event_id, p_attempt);",
      "sql",
    ],
  ])(
    "fails WORKER_WRAPPER_WRITES on a write the detector does not model: %s",
    (_label, body, language) => {
      const fn =
        "public.unmodelled_wrapper(p_event_id uuid, p_attempt integer)";

      const result = judge([
        wrapper(fn, body, { service_role: true, language }),
      ]);

      expect(codes(result)).toContain(`WORKER_WRAPPER_WRITES ${fn}`);
    },
  );

  const forward =
    "RETURN tenant_guard.apply_account_event(v_t, p_event_id, p_attempt);";

  it.each<[string, string, string, string]>([
    [
      "E1: the scalar form followed by UNION SELECT p_owner",
      "public.e1_union(p_owner uuid, p_event_id uuid, p_attempt integer)",
      "SELECT tenant_guard.apply_account_event((SELECT e.tenant_id FROM public.stripe_connect_events AS e WHERE e.id = p_event_id UNION SELECT p_owner), p_event_id, p_attempt);",
      "sql",
    ],
    [
      "E2: the INTO form reading through CROSS JOIN (SELECT p_owner AS tenant_id) x",
      "public.e2_cross(p_owner uuid, p_event_id uuid, p_attempt integer)",
      `DECLARE v_t uuid; BEGIN SELECT x.tenant_id INTO v_t FROM public.stripe_connect_events AS e CROSS JOIN (SELECT p_owner AS tenant_id) x WHERE e.id = p_event_id; ${forward} END;`,
      "plpgsql",
    ],
    [
      "E3: a comma source",
      "public.e3_comma(p_owner uuid, p_event_id uuid, p_attempt integer)",
      `DECLARE v_t uuid; BEGIN SELECT o.tenant_id INTO v_t FROM public.stripe_connect_events AS e, (SELECT p_owner AS tenant_id) AS o WHERE e.id = p_event_id; ${forward} END;`,
      "plpgsql",
    ],
    [
      "E4: a JOIN public.payment_provider_accounts",
      "public.e4_join(p_event_id uuid, p_attempt integer)",
      `DECLARE v_t uuid; BEGIN SELECT a.tenant_id INTO v_t FROM public.stripe_raw_events AS e JOIN public.payment_provider_accounts AS a ON a.provider_account_id = e.stripe_account AND a.livemode = e.livemode WHERE e.id = p_event_id; ${forward} END;`,
      "plpgsql",
    ],
    [
      "E5: a subquery in the predicate",
      "public.e5_subquery(p_owner uuid, p_event_id uuid, p_attempt integer)",
      `DECLARE v_t uuid; BEGIN SELECT e.tenant_id INTO v_t FROM public.stripe_connect_events AS e WHERE e.id = p_event_id OR e.tenant_id = (SELECT p_owner); ${forward} END;`,
      "plpgsql",
    ],
    [
      "E5: a trailing LIMIT 1",
      "public.e5_limit(p_event_id uuid, p_attempt integer)",
      `DECLARE v_t uuid; BEGIN SELECT e.tenant_id INTO v_t FROM public.stripe_connect_events AS e WHERE e.id = p_event_id LIMIT 1; ${forward} END;`,
      "plpgsql",
    ],
    [
      "E5: the scalar form with a trailing ORDER BY",
      "public.e5_order(p_event_id uuid, p_attempt integer)",
      "SELECT tenant_guard.apply_account_event((SELECT e.tenant_id FROM public.stripe_connect_events AS e WHERE e.id = p_event_id ORDER BY e.created_at), p_event_id, p_attempt);",
      "sql",
    ],
    [
      "E8: a leading WITH",
      "public.e8_with(p_owner uuid, p_event_id uuid, p_attempt integer)",
      `DECLARE v_t uuid; BEGIN WITH o AS (SELECT p_owner AS id) SELECT e.tenant_id INTO v_t FROM public.stripe_connect_events AS e WHERE e.id = p_event_id; ${forward} END;`,
      "plpgsql",
    ],
    [
      "E8: an alias spelled join",
      "public.e8_alias(p_event_id uuid, p_attempt integer)",
      `DECLARE v_t uuid; BEGIN SELECT join.tenant_id INTO v_t FROM public.stripe_connect_events join WHERE join.id = p_event_id; ${forward} END;`,
      "plpgsql",
    ],
    [
      "E8: a lower-case join after the relation",
      "public.e8_lower_join(p_event_id uuid, p_attempt integer)",
      `DECLARE v_t uuid; BEGIN SELECT a.tenant_id INTO v_t FROM public.stripe_raw_events join public.payment_provider_accounts AS a ON a.provider_account_id = public.stripe_raw_events.stripe_account WHERE public.stripe_raw_events.id = p_event_id; ${forward} END;`,
      "plpgsql",
    ],
  ])(
    "fails WORKER_WRAPPER_TENANT_ARGUMENT unless the anchor read is one whole statement of one schema-qualified relation (#2776's third item, R1b): %s",
    (_label, fn, body, language) => {
      const result = judge([
        wrapper(fn, body, { service_role: true, language }),
      ]);

      expect(codes(result)).toEqual([`WORKER_WRAPPER_TENANT_ARGUMENT ${fn}`]);
    },
  );

  const lowerBody = (call: string) =>
    `DECLARE v_t uuid; v_label text; BEGIN SELECT e.tenant_id INTO v_t FROM public.stripe_connect_events AS e WHERE e.id = p_event_id; v_label := ${call}('A'); ${forward} END;`;

  it.each<[string, string | undefined]>([
    ["search_path public", "public"],
    ["no search_path", undefined],
  ])(
    "E6: an unqualified read-only built-in under %s fails WORKER_WRAPPER_WRITES (#2776's third item, R1b: only an empty path resolves it in pg_catalog alone)",
    (_label, searchPath) => {
      const fn = "public.e6_lower(p_event_id uuid, p_attempt integer)";

      const result = judge([
        wrapper(fn, lowerBody("lower"), {
          service_role: true,
          language: "plpgsql",
          search_path: searchPath,
        }),
      ]);

      expect(codes(result)).toContain(`WORKER_WRAPPER_WRITES ${fn}`);
    },
  );

  const definitionBody = (text: string, name: string) => {
    const at = text.search(
      new RegExp(
        `^CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+${name.replace(".", "\\.")}\\(`,
        "m",
      ),
    );

    if (at < 0) {
      throw new Error(`no definition of ${name}`);
    }

    const next = text
      .slice(at + 1)
      .search(/\bCREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\b/i);

    const definition =
      next < 0 ? text.slice(at) : text.slice(at, at + 1 + next);

    const opening = /\bAS\s+(\$[A-Za-z_]*\$)/.exec(definition);

    if (!opening) {
      throw new Error(`no opening delimiter in ${name}`);
    }

    const tag = opening[1];
    assert.isDefined(tag);
    const start = opening.index + opening[0].length;
    const end = definition.indexOf(tag, start);

    if (end === -1) {
      throw new Error(`no closing ${tag} in ${name}`);
    }

    return definition.slice(start, end);
  };

  const migrationBody = (file: string, name: string) =>
    definitionBody(
      readFileSync(
        new URL(`../../../supabase/migrations/${file}`, import.meta.url),
        "utf-8",
      ),
      name,
    );

  it("G4 (bot round): the fixture reader takes the named definition's own delimiters, never a mention in a comment, fails when either is missing, and each migration fixture reaches the worker-wrapper check", () => {
    const text = [
      "--   DROP FUNCTION public.second(uuid),",
      "CREATE FUNCTION public.first(p_id uuid) RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN RETURN tenant_guard.apply_account_event(NULL, p_id, 1); END; $$;",
      "CREATE FUNCTION public.second(p_id uuid) RETURNS jsonb LANGUAGE plpgsql AS $fn$ BEGIN RETURN NULL; END; $fn$;",
      "CREATE FUNCTION public.third(p_id uuid) RETURNS jsonb LANGUAGE sql RETURN NULL;",
      "CREATE FUNCTION public.fifth(p_id uuid) RETURNS jsonb LANGUAGE plpgsql AS $x$ BEGIN RETURN NULL; END;",
    ].join("\n");

    expect(definitionBody(text, "public.first")).toBe(
      " BEGIN RETURN tenant_guard.apply_account_event(NULL, p_id, 1); END; ",
    );
    expect(definitionBody(text, "public.second")).toBe(
      " BEGIN RETURN NULL; END; ",
    );
    expect(() => definitionBody(text, "public.fifth")).toThrow(
      "no closing $x$ in public.fifth",
    );
    expect(() => definitionBody(text, "public.third")).toThrow(
      "no opening delimiter in public.third",
    );
    expect(() => definitionBody(text, "public.fourth")).toThrow(
      "no definition of public.fourth",
    );
    const r1a = "20261126020200_wp8a2_provider_operation_commands.sql";
    const part1 = "20261123030300_wp8a_task_guard_and_event_leases.sql";

    for (const [fn, file, name] of [
      [
        "public.claim_provider_operation(p_operation_id uuid, p_lease_seconds integer)",
        r1a,
        "public.claim_provider_operation",
      ],
      [
        "public.record_provider_operation_result(p_operation_id uuid, p_attempt integer, p_result jsonb)",
        r1a,
        "public.record_provider_operation_result",
      ],
      [
        "public.confirm_payment_account_onboarding(p_stripe_event_id text, p_livemode boolean, p_snapshot jsonb)",
        part1,
        "public.confirm_payment_account_onboarding",
      ],
    ] as const) {
      const body = migrationBody(file, name);

      const probed = body.replace(
        /\bBEGIN\b/,
        "BEGIN PERFORM public.r1b_probe();",
      );

      expect(probed).not.toBe(body);
      expect(
        codes(
          judge([
            wrapper(fn, probed, { service_role: true, language: "plpgsql" }),
          ]),
        ),
      ).toEqual([`WORKER_WRAPPER_WRITES ${fn}`]);
    }
  });

  it("E7 (guard): an unqualified built-in under the empty path, pg_catalog.lower under public, R1a's two wrappers and the onboarding wrapper as migrated (a cast in the predicate), a row lock after the WHERE and INTO STRICT all pass", () => {
    const r1a = "20261126020200_wp8a2_provider_operation_commands.sql";
    const part1 = "20261123030300_wp8a_task_guard_and_event_leases.sql";

    const result = judge([
      wrapper(
        "public.e7_empty_path(p_event_id uuid, p_attempt integer)",
        lowerBody("lower"),
        {
          service_role: true,
          language: "plpgsql",
        },
      ),
      wrapper(
        "public.e7_qualified(p_event_id uuid, p_attempt integer)",
        lowerBody("pg_catalog.lower"),
        { service_role: true, language: "plpgsql", search_path: "public" },
      ),
      wrapper(
        "public.claim_provider_operation(p_operation_id uuid, p_lease_seconds integer)",
        migrationBody(r1a, "public.claim_provider_operation"),
        { service_role: true, language: "plpgsql" },
      ),
      wrapper(
        "public.record_provider_operation_result(p_operation_id uuid, p_attempt integer, p_result jsonb)",
        migrationBody(r1a, "public.record_provider_operation_result"),
        { service_role: true, language: "plpgsql" },
      ),
      wrapper(
        "public.confirm_payment_account_onboarding(p_stripe_event_id text, p_livemode boolean, p_snapshot jsonb)",
        migrationBody(part1, "public.confirm_payment_account_onboarding"),
        { service_role: true, language: "plpgsql" },
      ),
      wrapper(
        "public.e7_lock(p_event_id uuid, p_attempt integer)",
        `DECLARE v_t uuid; BEGIN SELECT e.tenant_id INTO v_t FROM public.stripe_connect_events AS e WHERE e.id = p_event_id FOR NO KEY UPDATE; ${forward} END;`,
        { service_role: true, language: "plpgsql" },
      ),
      wrapper(
        "public.e7_strict(p_event_id uuid, p_attempt integer)",
        `DECLARE v_t uuid; BEGIN SELECT e.tenant_id INTO STRICT v_t FROM public.stripe_connect_events AS e WHERE e.id = p_event_id FOR UPDATE SKIP LOCKED; ${forward} END;`,
        { service_role: true, language: "plpgsql" },
      ),
      wrapper(
        "public.e7_own_name(p_event_id uuid, p_attempt integer)",
        `DECLARE v_t uuid; BEGIN SELECT stripe_connect_events.tenant_id INTO v_t FROM public.stripe_connect_events WHERE stripe_connect_events.id = p_event_id; ${forward} END;`,
        { service_role: true, language: "plpgsql" },
      ),
      wrapper(
        "public.e7_parenthesised(p_event_id uuid, p_attempt integer)",
        "SELECT tenant_guard.apply_account_event(((SELECT e.tenant_id FROM public.stripe_connect_events AS e WHERE (e.id = p_event_id))), p_event_id, p_attempt);",
        { service_role: true, language: "sql" },
      ),
    ]);

    expect(result.failures).toEqual([]);
  });

  it.each<[string, string, string, string]>([
    [
      "a column qualified by a row-typed parameter (p_row.tenant_id)",
      "public.f2_row(p_row public.stripe_connect_events, p_event_id uuid, p_attempt integer)",
      `DECLARE v_t uuid; BEGIN SELECT p_row.tenant_id INTO v_t FROM public.stripe_connect_events AS e WHERE e.id = p_event_id; ${forward} END;`,
      "plpgsql",
    ],
    [
      "a declared local variable selected unqualified (SELECT v_copy INTO v_t)",
      "public.f2_copy(p_owner uuid, p_event_id uuid, p_attempt integer)",
      `DECLARE v_copy uuid := p_owner; v_t uuid; BEGIN SELECT v_copy INTO v_t FROM public.stripe_connect_events AS e WHERE e.id = p_event_id; ${forward} END;`,
      "plpgsql",
    ],
    [
      "a column selected unqualified from an aliased relation",
      "public.f2_bare(p_event_id uuid, p_attempt integer)",
      `DECLARE v_t uuid; BEGIN SELECT tenant_id INTO v_t FROM public.stripe_connect_events AS e WHERE e.id = p_event_id; ${forward} END;`,
      "plpgsql",
    ],
    [
      "the relation's own name as qualifier when it has an alias",
      "public.f2_shadowed(p_event_id uuid, p_attempt integer)",
      `DECLARE v_t uuid; BEGIN SELECT stripe_connect_events.tenant_id INTO v_t FROM public.stripe_connect_events AS e WHERE e.id = p_event_id; ${forward} END;`,
      "plpgsql",
    ],
    [
      "a qualifier that is another alias",
      "public.f2_other(p_event_id uuid, p_attempt integer)",
      `DECLARE v_t uuid; BEGIN SELECT x.tenant_id INTO v_t FROM public.stripe_connect_events AS e WHERE e.id = p_event_id; ${forward} END;`,
      "plpgsql",
    ],
    [
      "a parameter named like the alias",
      "public.f2_param_alias(e public.stripe_connect_events, p_event_id uuid, p_attempt integer)",
      `DECLARE v_t uuid; BEGIN SELECT e.tenant_id INTO v_t FROM public.stripe_connect_events AS e WHERE e.id = p_event_id; ${forward} END;`,
      "plpgsql",
    ],
    [
      "a declared variable named like the alias",
      "public.f2_var_alias(p_owner uuid, p_event_id uuid, p_attempt integer)",
      `DECLARE e record; v_t uuid; BEGIN SELECT e.tenant_id INTO v_t FROM public.stripe_connect_events AS e WHERE e.id = p_event_id; ${forward} END;`,
      "plpgsql",
    ],
    [
      "a declared variable named like the relation it reads without an alias",
      "public.f2_var_rel(p_event_id uuid, p_attempt integer)",
      `DECLARE stripe_connect_events record; v_t uuid; BEGIN SELECT stripe_connect_events.tenant_id INTO v_t FROM public.stripe_connect_events WHERE stripe_connect_events.id = p_event_id; ${forward} END;`,
      "plpgsql",
    ],
    [
      "(SELECT …) || (p_owner) as the scalar argument",
      "public.f2_concat(p_owner uuid, p_event_id uuid, p_attempt integer)",
      "SELECT tenant_guard.apply_account_event((SELECT e.tenant_id FROM public.stripe_connect_events AS e WHERE e.id = p_event_id) || (p_owner), p_event_id, p_attempt);",
      "sql",
    ],
    [
      "an unbalanced predicate",
      "public.f2_unbalanced(p_owner uuid, p_event_id uuid, p_attempt integer)",
      `DECLARE v_t uuid; BEGIN SELECT e.tenant_id INTO v_t FROM public.stripe_connect_events AS e WHERE (e.id = p_event_id)) OR (true; ${forward} END;`,
      "plpgsql",
    ],
  ])(
    "F2 (review finding 2): fails WORKER_WRAPPER_TENANT_ARGUMENT unless the selected column is qualified by the read relation's alias, or its name when it has none, and that qualifier is neither a parameter nor a declared name, with balanced parentheses: %s",
    (_label, fn, body, language) => {
      const result = judge([
        wrapper(fn, body, { service_role: true, language }),
      ]);

      expect(codes(result)).toEqual([`WORKER_WRAPPER_TENANT_ARGUMENT ${fn}`]);
    },
  );

  it.each<[string, string, string]>([
    [
      'L1: two quoted names that are not plain identifiers, of equal length, as qualifier and alias ("e-1" a row-typed parameter)',
      'public.l1_equal("e-1" public.stripe_connect_events, p_event_id uuid, p_attempt integer)',
      `DECLARE v_t uuid; BEGIN SELECT "e-1".tenant_id INTO v_t FROM public.stripe_connect_events AS "x-1" WHERE "x-1".id = p_event_id; ${forward} END;`,
    ],
    [
      "L1: a quoted function name as qualifier and a quoted parameter as column, behind a quoted alias of the same length",
      'public."my-fn"("p-owner" uuid, p_event_id uuid, p_attempt integer)',
      `DECLARE v_t uuid; BEGIN SELECT "my-fn"."p-owner" INTO v_t FROM public.stripe_connect_events AS "ab-cd" WHERE "ab-cd".id = p_event_id; ${forward} END;`,
    ],
    [
      'L2: #variable_conflict use_variable with a variable "begin" declared before a row variable named like the alias',
      "public.l2_begin(p_owner uuid, p_event_id uuid, p_attempt integer)",
      `#variable_conflict use_variable
       DECLARE "begin" integer; e public.stripe_connect_events; v_t uuid; BEGIN e.tenant_id := p_owner; SELECT e.tenant_id INTO v_t FROM public.stripe_connect_events AS e WHERE e.id = p_event_id; ${forward} END;`,
    ],
    [
      'L2: a quoted "begin" declared before a row variable named like the alias, without the pragma',
      "public.l2_quoted_begin(p_owner uuid, p_event_id uuid, p_attempt integer)",
      `DECLARE "begin" integer; e public.stripe_connect_events; v_t uuid; BEGIN SELECT e.tenant_id INTO v_t FROM public.stripe_connect_events AS e WHERE e.id = p_event_id; ${forward} END;`,
    ],
    [
      "L2: #variable_conflict in an otherwise compliant worker wrapper",
      "public.l2_pragma(p_event_id uuid, p_attempt integer)",
      `#variable_conflict use_column
       DECLARE v_t uuid; BEGIN SELECT e.tenant_id INTO v_t FROM public.stripe_connect_events AS e WHERE e.id = p_event_id; ${forward} END;`,
    ],
    [
      "L3: the variable initialised with a plain = in its declaration",
      "public.l3_equals(p_owner uuid, p_event_id uuid, p_attempt integer)",
      `DECLARE v_t uuid = p_owner; BEGIN IF p_attempt > 99 THEN SELECT e.tenant_id INTO v_t FROM public.stripe_connect_events AS e WHERE e.id = p_event_id; END IF; ${forward} END;`,
    ],
    [
      "L4: the function's own name as the column",
      "public.tenant_id(p_event_id uuid, p_attempt integer)",
      `DECLARE v_t uuid; BEGIN SELECT e.tenant_id INTO v_t FROM public.stripe_connect_events AS e WHERE e.id = p_event_id; ${forward} END;`,
    ],
    [
      "L4 (guard): a block label as the qualifier",
      "public.l4_label(p_event_id uuid, p_attempt integer)",
      `<<e>> DECLARE v_t uuid; BEGIN SELECT e.tenant_id INTO v_t FROM public.stripe_connect_events AS e WHERE e.id = p_event_id; ${forward} END e;`,
    ],
    [
      "L4 (guard): a FOR loop variable as the qualifier",
      "public.l4_loop(p_event_id uuid, p_attempt integer)",
      `DECLARE v_t uuid; BEGIN FOR e IN 1..2 LOOP SELECT e.tenant_id INTO v_t FROM public.stripe_connect_events AS e WHERE e.id = p_event_id; END LOOP; ${forward} END;`,
    ],
    [
      "L4 (guard): the function's own name as the qualifier",
      "public.ev(p_event_id uuid, p_attempt integer)",
      `DECLARE v_t uuid; BEGIN SELECT ev.tenant_id INTO v_t FROM public.stripe_connect_events AS ev WHERE ev.id = p_event_id; ${forward} END;`,
    ],
  ])(
    "the last step (L1 to L4): fails WORKER_WRAPPER_TENANT_ARGUMENT when %s",
    (_label, fn, body) => {
      const result = judge([
        wrapper(fn, body, { service_role: true, language: "plpgsql" }),
      ]);

      expect(codes(result)).toEqual([`WORKER_WRAPPER_TENANT_ARGUMENT ${fn}`]);
    },
  );

  it.each<[string, string]>([
    [
      "a quoted function name that is not a plain identifier",
      'public."do-write"',
    ],
    ["a quoted schema that is not a plain identifier", '"my schema".fn'],
    ["a quoted function name that is a keyword", 'public."select"'],
  ])(
    "the last step (guard): a call through %s still fails WORKER_WRAPPER_WRITES",
    (_label, callee) => {
      const fn = "public.quoted_call(p_event_id uuid, p_attempt integer)";

      const result = judge([
        wrapper(
          fn,
          `DECLARE v_t uuid; BEGIN SELECT e.tenant_id INTO v_t FROM public.stripe_connect_events AS e WHERE e.id = p_event_id; PERFORM ${callee}(p_event_id); ${forward} END;`,
          { service_role: true, language: "plpgsql" },
        ),
      ]);

      expect(codes(result)).toEqual([`WORKER_WRAPPER_WRITES ${fn}`]);
    },
  );

  it.each<[string, string]>([
    [
      "ALIAS FOR a parameter, read only under a condition",
      `DECLARE v_t ALIAS FOR p_owner; BEGIN IF p_attempt > 99 THEN SELECT e.tenant_id INTO v_t FROM public.stripe_connect_events AS e WHERE e.id = p_event_id; END IF; ${forward} END;`,
    ],
    [
      "ALIAS FOR a positional parameter, beside the anchor variable",
      `DECLARE v_owner ALIAS FOR $1; v_t uuid; BEGIN SELECT e.tenant_id INTO v_t FROM public.stripe_connect_events AS e WHERE e.id = p_event_id; ${forward} END;`,
    ],
  ])(
    "G1 (bot round): a worker wrapper whose DECLARE holds ALIAS fails WORKER_WRAPPER_TENANT_ARGUMENT: %s",
    (_label, body) => {
      const fn =
        "public.g1_alias(p_owner uuid, p_event_id uuid, p_attempt integer)";

      const result = judge([
        wrapper(fn, body, { service_role: true, language: "plpgsql" }),
      ]);

      expect(codes(result)).toEqual([`WORKER_WRAPPER_TENANT_ARGUMENT ${fn}`]);
    },
  );

  it("G3 (bot round): the tenant-argument failure names the form the rule requires: a qualified column whose qualifier is the read relation's alias, or its name when it has none", () => {
    const fn = "public.g3_message(p_event_id uuid, p_attempt integer)";

    const result = judge([
      wrapper(
        fn,
        `DECLARE v_t uuid; BEGIN SELECT tenant_id INTO v_t FROM public.stripe_connect_events AS e WHERE e.id = p_event_id; ${forward} END;`,
        { service_role: true, language: "plpgsql" },
      ),
    ]);

    const failure = catalogFailures
      .parse(result.failures)
      .find((f) => f.code === "WORKER_WRAPPER_TENANT_ARGUMENT");

    expect(failure?.detail).toContain(
      "SELECT <qualifier>.<column> INTO <variable> FROM <schema>.<relation> [[AS] <alias>] WHERE <predicate> [row lock]",
    );
    expect(failure?.detail).toContain(
      "the qualifier is the relation's alias, or its name when it has none",
    );
  });
});

const DONOR_STOP_OPENING =
  "tenant_guard.begin_donor_stop_command(p_tenant_id uuid)";

const DONOR_STOP_OPENING_BODY =
  /^CREATE FUNCTION tenant_guard\.begin_donor_stop_command\(p_tenant_id uuid\)[\s\S]*?^AS \$function\$([\s\S]*?)\$function\$;/m.exec(
    readFileSync(
      new URL(
        "../../../supabase/migrations/20270255010000_al2671_suspended_donor_stop.sql",
        import.meta.url,
      ),
      "utf-8",
    ),
  )?.[1] ?? "";

const donorStopOpening = (over: CommandOverrides = {}) =>
  command(DONOR_STOP_OPENING, {
    owner: "postgres",
    definer: false,
    authenticated: false,
    service_role: false,
    body: DONOR_STOP_OPENING_BODY,
    ...over,
  });

describe("AL-2685 recurring commands for the signed-in donor", () => {
  const signatures = [
    "tenant_guard.donor_recurring_commitments(p_tenant uuid, p_limit integer)",
    "tenant_guard.change_recurring_amount(p_tenant uuid, p_group uuid, p_line uuid, p_cents bigint, p_fee bigint, p_rev integer, p_key text)",
    "tenant_guard.prepare_recurring_pm_setup(p_tenant uuid, p_group uuid, p_rev integer)",
    "tenant_guard.attach_recurring_setup(p_tenant uuid, p_setup uuid, p_setup_intent_id text)",
    "tenant_guard.set_recurring_pm(p_tenant uuid, p_group uuid, p_setup uuid, p_pm_id text, p_card jsonb, p_rev integer, p_key text)",
    "tenant_guard.cancel_recurring(p_tenant uuid, p_group uuid, p_rev integer, p_key text)",
    "tenant_guard.skip_recurring_gift(p_tenant uuid, p_group uuid, p_date date, p_rev integer, p_key text)",
    "tenant_guard.pause_recurring_gift(p_tenant uuid, p_group uuid, p_starts_on date, p_resumes_on date, p_rev integer, p_key text)",
    "tenant_guard.preview_recurring_pause(p_tenant uuid, p_group uuid, p_action text, p_resumes_on date)",
    "tenant_guard.resume_recurring_gift(p_tenant uuid, p_group uuid, p_ends_on date, p_rev integer, p_key text)",
    "tenant_guard.change_recurring_destination(p_tenant uuid, p_group uuid, p_line uuid, p_fund uuid, p_missionary uuid, p_next date, p_rev integer, p_key text)",
    "tenant_guard.set_recurring_last_date(p_tenant uuid, p_group uuid, p_line uuid, p_last date, p_next date, p_rev integer, p_key text)",
    "tenant_guard.end_recurring_line(p_tenant uuid, p_group uuid, p_line uuid, p_next date, p_rev integer, p_key text)",
    "tenant_guard.change_recurring_next_date(p_tenant uuid, p_group uuid, p_date date, p_next date, p_rev integer, p_key text)",
    "tenant_guard.preview_recurring_change(p_tenant uuid, p_group uuid, p_action text, p_line uuid, p_fund uuid, p_missionary uuid, p_date date)",
    "tenant_guard.list_recurring_destinations(p_tenant uuid, p_group uuid, p_search text)",
    "tenant_guard.donor_live_recurring_commitments(p_tenant uuid, p_limit integer)",
  ];

  const judge = (signature: string, body: string) =>
    codes(
      evaluate(
        [],
        listed(),
        [],
        [donorStopOpening(), human(signature, { body })],
      ),
    );

  it.each(signatures)(
    "keeps the disabled schema and rollback stub of %s closed to active use",
    (signature) => {
      const disabled = `BEGIN
  PERFORM tenant_guard.begin_human_command(p_tenant, 'contributions.view_detail');
  RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
END;`;

      expect(judge(signature, disabled)).toEqual([]);

      const active = disabled.replace(
        "RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';",
        "RETURN NULL;",
      );

      expect(judge(signature, active)).toContain(
        `COMMAND_CAPABILITY ${signature}`,
      );
    },
  );

  it.each([
    ...signatures.map((signature) => [signature, "v_donor IS NULL"] as const),
    [
      "tenant_guard.request_recurring_proof(p_tenant uuid, p_group uuid)",
      "r.user_id = v_ctx.actor_id",
    ],
    [
      "tenant_guard.redeem_recurring_proof(p_tenant_id uuid, p_token text, p_selector text, p_landing_digest bytea)",
      "v_link.expires_at <= pg_catalog.clock_timestamp()",
    ],
  ] as const)(
    "admits only the reviewed body of %s and leaves its public wrapper outside the definer inventory",
    (signature, guard) => {
      const body = latestBody(signature.slice(0, signature.indexOf("(")));
      expect(judge(signature, body)).toEqual([]);
      expect(tenantRlsCatalog.AUTHENTICATED_DEFINERS).not.toContain(
        signature.replace("tenant_guard.", "public."),
      );

      for (const changed of [
        body.replace("v_ctx.role IS DISTINCT FROM 'donor'", "false"),
        body.replace("v_ctx.actor_id", "p_tenant"),
        body.replace("v_ctx.assignment_id", "p_tenant"),
        body.replace(guard, "false"),
        body.replace("END;", "PERFORM 1; END;"),
      ]) {
        expect(changed).not.toBe(body);
        expect(judge(signature, changed)).toContain(
          `COMMAND_CAPABILITY ${signature}`,
        );
      }

      const other = signature.replace("tenant_guard.", "tenant_guard.other_");
      expect(judge(other, body)).toContain(`COMMAND_CAPABILITY ${other}`);
    },
  );
});

describe("WP7 (AL-2680) PR 1: the own-ministry lane admits only reviewed commands opening with begin_human_command(<tenant>, NULL)", () => {
  const OWN_BODY = `
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, NULL);
  IF v_ctx.role IS DISTINCT FROM 'missionary' THEN
    RAISE EXCEPTION 'own ministry only' USING ERRCODE = '42501';
  END IF;
  RETURN NULL;
END;
`;

  const name = "tenant_guard.submit_example(p_tenant_id uuid, p_title text)";
  const entry = { function: name, reason: "fixture: own ministry" };

  const reviewedFor = (body: string) => ({
    [name]: {
      reason: entry.reason,
      digest: createHash("sha256").update(body.trim()).digest("hex"),
    },
  });

  const run = (
    row: ReturnType<typeof human>,
    list?: {
      entries: (typeof entry)[];
      reviewed: ReturnType<typeof reviewedFor>;
    },
  ) =>
    codes(
      evaluateTenantRlsCatalog(
        {
          tables: [],
          definers: [],
          commands: [row],
          wrappers: [],
          grants: [],
          policies: [],
          published: [],
        },
        listed(),
        allow(),
        { entries: [] },
        [],
        { entries: [] },
        [],
        list,
      ),
    );

  it("fails a planted unlisted command that opens with a NULL capability (a guard: refused today too)", () => {
    expect(run(human(name, { body: OWN_BODY }))).toContain(
      `COMMAND_CAPABILITY ${name}`,
    );
  });

  it("passes a listed one whose body is the reviewed body", () => {
    expect(
      run(human(name, { body: OWN_BODY }), {
        entries: [entry],
        reviewed: reviewedFor(OWN_BODY),
      }),
    ).toEqual([]);
  });

  it("fails a listed one whose body changed since its review", () => {
    const changed = OWN_BODY.replace("RETURN NULL;", "RETURN 1;");

    const result = run(human(name, { body: changed }), {
      entries: [entry],
      reviewed: reviewedFor(OWN_BODY),
    });

    expect(result).toContain(`COMMAND_EXCEPTION_UNREVIEWED ${name}`);
    expect(result).toContain(`COMMAND_CAPABILITY ${name}`);
  });

  it.each([
    [
      "a capability literal",
      OWN_BODY.replace(
        "begin_human_command(p_tenant_id, NULL)",
        "begin_human_command(p_tenant_id, 'people.manage_members')",
      ),
    ],
    [
      "one argument",
      OWN_BODY.replace(
        "begin_human_command(p_tenant_id, NULL)",
        "begin_human_command(p_tenant_id)",
      ),
    ],
    [
      "a declaration initialiser first",
      OWN_BODY.replace(
        "v_ctx tenant_guard.command_context;",
        "v_ctx tenant_guard.command_context;\n  v_x int := 1;",
      ),
    ],
  ])(
    "fails a listed one that opens with %s instead of begin_human_command(<tenant>, NULL)",
    (_label, body) => {
      expect(
        run(human(name, { body }), {
          entries: [entry],
          reviewed: reviewedFor(body),
        }),
      ).toContain(`COMMAND_EXCEPTION_UNREVIEWED ${name}`);
    },
  );

  it("fails a listed one that service_role may also execute", () => {
    expect(
      run(human(name, { body: OWN_BODY, service_role: true }), {
        entries: [entry],
        reviewed: reviewedFor(OWN_BODY),
      }),
    ).toContain(`COMMAND_EXCEPTION_UNREVIEWED ${name}`);
  });

  it("keeps every shipped entry reviewed: same names, reasons and one entry each", () => {
    expect(
      ownMinistryEntries.map((e) => e.function).sort(compareNames),
    ).toEqual(Object.keys(reviewedOwnMinistry).sort(compareNames));

    for (const e of ownMinistryEntries) {
      expect(reviewedOwnMinistry[e.function]?.reason).toBe(e.reason);
    }

    const res = ownMinistryExceptions(
      [human(name, { body: OWN_BODY })],
      [entry],
      reviewedFor(OWN_BODY),
    );

    expect([...res.allowed]).toEqual([name]);
    expect(res.failures).toEqual([]);
  });
});

describe("W8-R41: one reviewed lookup may anchor a worker wrapper's tenant (AL-2681 PR 2a, ruling on the intake's organization)", () => {
  const lookup = "public.resolve_verified_host(p_host text)";

  const lookupDefiner = definer(lookup, "postgres", true, {
    volatility: "s",
    anon_execute: true,
  });

  const lanes = [command("tenant_guard.begin_line_gift(uuid, text, text)")];

  const judge = (wrappers: object[], anon: unknown = allow(lookup)) =>
    evaluate([], listed(), [lookupDefiner], lanes, anon, { wrappers });

  const sig = "public.begin_line_gift(p_host text, p_surface text)";

  const body = (from: string) =>
    `DECLARE v_tenant uuid; BEGIN SELECT h.tenant_id INTO v_tenant FROM ${from} AS h WHERE h.state = 'active'; IF v_tenant IS NULL THEN RAISE EXCEPTION 'host_not_admitted' USING ERRCODE = '42501'; END IF; RETURN tenant_guard.begin_line_gift(v_tenant, p_host, p_surface); END;`;

  const worker = (fn: string, text: string) =>
    wrapper(fn, text, { service_role: true, language: "plpgsql" });

  it("the list is frozen and names only the reviewed single-host lookup", () => {
    expect(WORKER_WRAPPER_ANCHOR_LOOKUPS).toEqual([
      "public.resolve_verified_host",
    ]);
    expect(Object.isFrozen(WORKER_WRAPPER_ANCHOR_LOOKUPS)).toBe(true);
  });

  it("admits the lookup called with one of the wrapper's own parameters, with or without an alias and a plain predicate", () => {
    expect(
      codes(judge([worker(sig, body("public.resolve_verified_host(p_host)"))])),
    ).toEqual([]);
    expect(
      codes(
        judge([
          worker(
            sig,
            "DECLARE v_tenant uuid; BEGIN SELECT resolve_verified_host.tenant_id INTO v_tenant FROM public.resolve_verified_host(p_host); RETURN tenant_guard.begin_line_gift(v_tenant, p_host, p_surface); END;",
          ),
        ]),
      ),
    ).toEqual([]);
  });

  it.each<[string, string]>([
    ["an unlisted function", "public.lookup_owner(p_host)"],
    [
      "an expression argument",
      "public.resolve_verified_host(pg_catalog.lower(p_host))",
    ],
    ["a literal argument", "public.resolve_verified_host('give.example.org')"],
    ["two arguments", "public.resolve_verified_host(p_host, p_surface)"],
    ["an unqualified call", "resolve_verified_host(p_host)"],
    [
      "a locked read of the lookup",
      "public.resolve_verified_host(p_host) FOR SHARE",
    ],
  ])("refuses %s as the anchor", (_label, from) => {
    expect(codes(judge([worker(sig, body(from))]))).toContain(
      `WORKER_WRAPPER_TENANT_ARGUMENT ${sig}`,
    );
  });

  it("refuses an organization parameter as the lookup's argument", () => {
    const fn = "public.begin_line_gift(p_tenant_host text, p_surface text)";

    const text = body("public.resolve_verified_host(p_tenant_host)").replace(
      "begin_line_gift(v_tenant, p_host,",
      "begin_line_gift(v_tenant, p_tenant_host,",
    );

    expect(codes(judge([worker(fn, text)]))).toContain(
      `WORKER_WRAPPER_TENANT_ARGUMENT ${fn}`,
    );
  });

  it("refuses the lookup while it is not on the anon-definer allowlist, where it is reviewed as a STABLE definer with an empty path", () => {
    expect(
      codes(
        judge(
          [worker(sig, body("public.resolve_verified_host(p_host)"))],
          allow(),
        ),
      ),
    ).toEqual(
      expect.arrayContaining([
        `WORKER_WRAPPER_ANCHOR_LOOKUP_UNREVIEWED ${sig}`,
      ]),
    );
  });

  it("F8: a quoted call of the lookup is the same call: it is refused while the lookup is not on the allowlist", () => {
    expect(
      codes(
        judge(
          [worker(sig, body('public."resolve_verified_host"(p_host)'))],
          allow(),
        ),
      ),
    ).toEqual(
      expect.arrayContaining([
        `WORKER_WRAPPER_ANCHOR_LOOKUP_UNREVIEWED ${sig}`,
      ]),
    );
  });

  it("AL-2681 PR 2b, issue 2857 item 39: another overload of the lookup on the allowlist does not stand for the reviewed signature: refused", () => {
    const other = "public.resolve_verified_host(p_host text, p_surface text)";
    expect(
      codes(
        evaluate(
          [],
          listed(),
          [
            definer(other, "postgres", true, {
              volatility: "s",
              anon_execute: true,
            }),
          ],
          lanes,
          allow(other),
          {
            wrappers: [
              worker(sig, body("public.resolve_verified_host(p_host)")),
            ],
          },
        ),
      ),
    ).toEqual(
      expect.arrayContaining([
        `WORKER_WRAPPER_ANCHOR_LOOKUP_UNREVIEWED ${sig}`,
      ]),
    );
  });

  it("AL-2681 part C item 58: another overload of the reviewed lookup beside the reviewed one refuses the wrapper, whatever its arguments or security", () => {
    const name = "public.resolve_verified_host";

    for (const other of [
      "public.resolve_verified_host(p_host character varying)",
      "public.resolve_verified_host(p_host text, p_surface text DEFAULT 'website'::text)",
      "public.resolve_verified_host(VARIADIC p_hosts text[])",
    ]) {
      expect(
        codes(
          evaluate([], listed(), [lookupDefiner], lanes, allow(lookup), {
            wrappers: [
              worker(sig, body("public.resolve_verified_host(p_host)")),
            ],
            anchorFunctions: [
              { function: lookup, name },
              { function: other, name },
            ],
          }),
        ),
        other,
      ).toContain(`WORKER_WRAPPER_ANCHOR_LOOKUP_OVERLOADED ${sig}`);
    }
  });

  it("AL-2681 part C item 58: the reviewed lookup alone in the catalog is admitted", () => {
    expect(
      codes(
        evaluate([], listed(), [lookupDefiner], lanes, allow(lookup), {
          wrappers: [worker(sig, body("public.resolve_verified_host(p_host)"))],
          anchorFunctions: [
            { function: lookup, name: "public.resolve_verified_host" },
          ],
        }),
      ),
    ).toEqual([]);
  });

  it("an unlisted lookup is still a call the wrapper may not make", () => {
    expect(
      codes(judge([worker(sig, body("public.lookup_owner(p_host)"))])),
    ).toContain(`WORKER_WRAPPER_WRITES ${sig}`);
  });
});

const PINNED_REFUSE_POSTED_BODY = `BEGIN
  RAISE EXCEPTION 'posted_fact_immutable'
    USING ERRCODE = '23514',
          DETAIL = pg_catalog.format(
            '%s is refused on immutable table %I.%I.',
            TG_OP,
            TG_TABLE_SCHEMA,
            TG_TABLE_NAME
          );
END;`;

describe("AL-2681 WP8b PR 2a posted tables ENABLE ALWAYS immutability gate", () => {
  const alwaysTriggersFor = (tables: readonly string[]) =>
    tables.flatMap((t) => [
      {
        table: t,
        trigger: `${t}_no_mutate`,
        enabled: "A",
        definition: `CREATE TRIGGER ${t}_no_mutate BEFORE UPDATE OR DELETE ON public.${t} FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation()`,
        function: "private.refuse_posted_fact_mutation()",
        function_owner: "postgres",
        function_language: "plpgsql",
        function_search_path: '""',
        function_body: PINNED_REFUSE_POSTED_BODY,
      },
      {
        table: t,
        trigger: `${t}_no_truncate`,
        enabled: "A",
        definition: `CREATE TRIGGER ${t}_no_truncate BEFORE TRUNCATE ON public.${t} FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation()`,
        function: "private.refuse_posted_fact_mutation()",
        function_owner: "postgres",
        function_language: "plpgsql",
        function_search_path: '""',
        function_body: PINNED_REFUSE_POSTED_BODY,
      },
    ]);

  it("refuses Data API access to private receipt-reissue work and staff evidence", () => {
    const receiptGrant = {
      table: "private.receipt_resend_authorizations",
      grantee: "authenticated",
    };

    const result = evaluateTenantRlsCatalog(
      {
        tables: [],
        definers: [],
        commands: [],
        wrappers: [],
        grants: [],
        receipt_reissue_exposures: [receiptGrant],
      },
      { entries: [] },
    );

    expect(result.failures).toContainEqual(
      expect.objectContaining({
        code: "RECEIPT_REISSUE_EXPOSED",
        table: receiptGrant.table,
      }),
    );
  });

  it("pins the four immutable posted and receipt-facts tables and passes when all have ENABLE ALWAYS triggers and zero mutation grants", () => {
    expect(POSTED_IMMUTABLE_TABLES).toEqual([
      "posted_gifts",
      "posted_gift_lines",
      "posted_gift_entries",
      "gift_receipt_facts",
      "posted_gift_successors",
      "contribution_dating_facts",
    ]);

    const res = evaluateTenantRlsCatalog(
      {
        tables: POSTED_IMMUTABLE_TABLES.map((t) => table(t)),
        definers: [],
        commands: [],
        wrappers: [],
        grants: [],
        policies: [],
        published: [],
        posted_triggers: alwaysTriggersFor(POSTED_IMMUTABLE_TABLES),
        posted_mutation_grants: [],
      },
      listed(),
      allow(),
      { entries: [] },
      [],
      { entries: [] },
      [],
      { entries: [], reviewed: {} },
    );

    expect(res.failures).toEqual([]);
  });

  it("fails when a posted table misses an ENABLE ALWAYS row or truncate trigger, lowers tgenabled from 'A', or grants UPDATE/DELETE/TRUNCATE", () => {
    const missingTrunc = alwaysTriggersFor(POSTED_IMMUTABLE_TABLES).filter(
      (t) =>
        !(t.table === "posted_gifts" && t.trigger.endsWith("_no_truncate")),
    );

    const originOnly = alwaysTriggersFor(POSTED_IMMUTABLE_TABLES).map((t) =>
      t.table === "gift_receipt_facts" && t.trigger.endsWith("_no_mutate")
        ? { ...t, enabled: "O" }
        : t,
    );

    const withMutationGrant = {
      tables: POSTED_IMMUTABLE_TABLES.map((t) => table(t)),
      definers: [],
      commands: [],
      wrappers: [],
      grants: [],
      policies: [],
      published: [],
      posted_triggers: alwaysTriggersFor(POSTED_IMMUTABLE_TABLES),
      posted_mutation_grants: [
        {
          table: "posted_gift_lines",
          grantee: "tenant_guard",
          privilege: "UPDATE",
        },
      ],
    };

    const failCodes = (snap: typeof withMutationGrant) =>
      evaluateTenantRlsCatalog(
        snap,
        listed(),
        allow(),
        { entries: [] },
        [],
        { entries: [] },
        [],
        {
          entries: [],
          reviewed: {},
        },
      ).failures.map((f: { code: string; table?: string }) =>
        `${f.code} ${f.table ?? ""}`.trim(),
      );

    expect(
      failCodes({
        tables: POSTED_IMMUTABLE_TABLES.map((t) => table(t)),
        definers: [],
        commands: [],
        wrappers: [],
        grants: [],
        policies: [],
        published: [],
        posted_triggers: missingTrunc,
        posted_mutation_grants: [],
      }),
    ).toContain("POSTED_IMMUTABILITY_TRIGGER_MISSING posted_gifts");

    expect(
      failCodes({
        tables: POSTED_IMMUTABLE_TABLES.map((t) => table(t)),
        definers: [],
        commands: [],
        wrappers: [],
        grants: [],
        policies: [],
        published: [],
        posted_triggers: originOnly,
        posted_mutation_grants: [],
      }),
    ).toContain("POSTED_IMMUTABILITY_TRIGGER_NOT_ALWAYS gift_receipt_facts");

    expect(failCodes(withMutationGrant)).toContain(
      "POSTED_MUTATION_GRANT posted_gift_lines",
    );
  });

  it("fails when any migration disables a posted immutability trigger or sets session_replication_role outside comments", () => {
    expect(
      evaluatePostedMigrationSources([
        {
          file: "20261130051000_clean.sql",
          sql: "-- comment about session_replication_role\nCREATE TABLE public.posted_gifts ();",
        },
      ]),
    ).toEqual([]);

    expect(
      evaluatePostedMigrationSources([
        {
          file: "20261201000000_bad_disable.sql",
          sql: "ALTER TABLE public.posted_gifts DISABLE TRIGGER posted_gifts_no_mutate;",
        },
      ]).map((f: { code: string }) => f.code),
    ).toContain("MIGRATION_DISABLES_POSTED_IMMUTABILITY");

    expect(
      evaluatePostedMigrationSources([
        {
          file: "20261201000001_bad_replica.sql",
          sql: "SET LOCAL session_replication_role = replica;",
        },
      ]).map((f: { code: string }) => f.code),
    ).toContain("MIGRATION_SETS_REPLICATION_ROLE");
  });

  it("refuses all five review I1 static probes and allows only the defining migration to create the refusal function (R1a)", () => {
    expect(
      evaluatePostedMigrationSources([
        {
          file: "20261130051000_wp8b_2a_posted_tables_and_ready_to_post.sql",
          sql: `CREATE FUNCTION private.refuse_posted_fact_mutation() RETURNS TRIGGER LANGUAGE plpgsql AS $$ ${PINNED_REFUSE_POSTED_BODY} $$; ALTER FUNCTION private.refuse_posted_fact_mutation() OWNER TO postgres;`,
        },
      ]),
    ).toEqual([]);

    const probes: [string, string, string][] = [
      [
        "ALTER TABLE IF EXISTS ... DISABLE TRIGGER",
        "20261201000002_if_exists_disable.sql",
        "ALTER TABLE IF EXISTS public.posted_gifts DISABLE TRIGGER posted_gifts_no_mutate;",
      ],
      [
        "multi-action ALTER TABLE with DISABLE TRIGGER after another clause",
        "20261201000003_multi_action_disable.sql",
        "ALTER TABLE public.posted_gifts ALTER COLUMN site_id DROP DEFAULT, DISABLE TRIGGER posted_gifts_no_mutate;",
      ],
      [
        "CREATE OR REPLACE FUNCTION private.refuse_posted_fact_mutation in a later migration",
        "20261201000004_replace_refusal_fn.sql",
        "CREATE OR REPLACE FUNCTION private.refuse_posted_fact_mutation() RETURNS TRIGGER LANGUAGE plpgsql AS $$ BEGIN RETURN COALESCE(NEW, OLD); END; $$;",
      ],
      [
        "ALTER TABLE ... ALTER COLUMN ... TYPE rewrite on a posted table",
        "20261201000005_rewrite_type.sql",
        "ALTER TABLE public.posted_gifts ALTER COLUMN amount TYPE bigint USING amount * 2;",
      ],
      [
        "ALTER TABLE ... ALTER COLUMN ... SET DATA TYPE rewrite on a posted table",
        "20261201000006_rewrite_set_data_type.sql",
        "ALTER TABLE IF EXISTS public.posted_gift_lines ALTER COLUMN amount SET DATA TYPE bigint;",
      ],
      [
        "DROP TRIGGER on a posted table",
        "20261201000007_drop_trigger.sql",
        "DROP TRIGGER IF EXISTS posted_gift_entries_no_mutate ON public.posted_gift_entries;",
      ],
      [
        "CREATE OR REPLACE TRIGGER on a posted table",
        "20261201000008_replace_trigger.sql",
        "CREATE OR REPLACE TRIGGER gift_receipt_facts_no_mutate BEFORE UPDATE OR DELETE ON public.gift_receipt_facts FOR EACH ROW EXECUTE FUNCTION private.noop();",
      ],
      [
        "ALTER FUNCTION private.refuse_posted_fact_mutation in a later migration",
        "20261201000009_alter_refusal_fn.sql",
        "ALTER FUNCTION private.refuse_posted_fact_mutation() RENAME TO old_refuse;",
      ],
      [
        "DROP FUNCTION private.refuse_posted_fact_mutation in a later migration",
        "20261201000010_drop_refusal_fn.sql",
        "DROP FUNCTION IF EXISTS private.refuse_posted_fact_mutation();",
      ],
      [
        "multi-action ALTER TABLE downgrading trigger to ENABLE REPLICA TRIGGER",
        "20261201000011_downgrade_replica.sql",
        "ALTER TABLE IF EXISTS public.posted_gift_lines ALTER COLUMN amount SET NOT NULL, ENABLE REPLICA TRIGGER posted_gift_lines_no_mutate;",
      ],
    ];

    for (const [label, file, sql] of probes) {
      const failures = evaluatePostedMigrationSources([{ file, sql }]);
      expect(failures.length, label).toBeGreaterThan(0);
    }
  });

  it("fails the catalog check when a posted trigger calls another function or a replaced pass-through body (R1b)", () => {
    expect(TENANT_RLS_CATALOG_SQL).toContain("'function_body'");
    expect(TENANT_RLS_CATALOG_SQL).toContain("'function_owner'");

    const failCodes = (posted_triggers: unknown[]) =>
      evaluateTenantRlsCatalog(
        {
          tables: POSTED_IMMUTABLE_TABLES.map((t) => table(t)),
          definers: [],
          commands: [],
          wrappers: [],
          grants: [],
          policies: [],
          published: [],
          posted_triggers,
          posted_mutation_grants: [],
        },
        listed(),
        allow(),
        { entries: [] },
        [],
        { entries: [] },
        [],
        { entries: [], reviewed: {} },
      ).failures.map((f: { code: string; table?: string }) =>
        `${f.code} ${f.table ?? ""}`.trim(),
      );

    const passThroughBody = alwaysTriggersFor(POSTED_IMMUTABLE_TABLES).map(
      (t) =>
        t.table === "posted_gifts" && t.trigger.endsWith("_no_mutate")
          ? { ...t, function_body: "BEGIN RETURN COALESCE(NEW, OLD); END;" }
          : t,
    );

    expect(failCodes(passThroughBody)).toContain(
      "POSTED_IMMUTABILITY_FUNCTION_CHANGED posted_gifts",
    );

    const wrongFunction = alwaysTriggersFor(POSTED_IMMUTABLE_TABLES).map((t) =>
      t.table === "posted_gift_lines" && t.trigger.endsWith("_no_truncate")
        ? { ...t, function: "private.noop()" }
        : t,
    );

    expect(failCodes(wrongFunction)).toContain(
      "POSTED_IMMUTABILITY_FUNCTION_CHANGED posted_gift_lines",
    );
  });

  it("exports the migrate-job runtime owner immutability probe and plainly documents the dynamic-SQL scan limit (R1c/d)", () => {
    const buildProbe = tenantRlsCatalog.buildPostedImmutabilityProbe;

    expect(buildProbe).toBeTypeOf("function");
    const sql = buildProbe();

    for (const t of POSTED_IMMUTABLE_TABLES) {
      expect(sql).toContain(t);
    }

    expect(sql).toContain("origin");
    expect(sql).toContain("replica");
    expect(sql).toContain("UPDATE");
    expect(sql).toContain("DELETE");
    expect(sql).toContain("TRUNCATE");
    expect(sql).toContain("ROLLBACK");

    const migrateScript = readFileSync(
      "scripts/verify/supabase-migrations.mjs",
      "utf-8",
    );

    expect(migrateScript).toContain("buildPostedImmutabilityProbe");
    expect(migrateScript).toContain("POSTED_IMMUTABILITY_SCAN_LIMIT");

    const scanLimit = tenantRlsCatalog.POSTED_IMMUTABILITY_SCAN_LIMIT;

    expect(scanLimit).toBeTypeOf("string");
    expect(scanLimit).toMatch(/dynamic SQL|EXECUTE/i);
    expect(scanLimit).toMatch(/reviewer/i);

    const failureDetail = catalogFailures.parse(
      evaluatePostedMigrationSources([
        {
          file: "20261201000000_bad_disable.sql",
          sql: "ALTER TABLE public.posted_gifts DISABLE TRIGGER posted_gifts_no_mutate;",
        },
      ]),
    )[0]?.detail;

    expect(failureDetail).toMatch(/dynamic SQL|EXECUTE/i);

    const doc = readFileSync("docs/security/tenant-guard.md", "utf-8");
    expect(doc).toMatch(/dynamic SQL[\s\S]{0,160}posted/i);
  });

  it("A2 Part 1: fails catalog check on narrowed UPDATE OF columns, WHEN clauses, wrong level/events, or renamed/missing posted tables", () => {
    expect(TENANT_RLS_CATALOG_SQL).toContain("'columns'");
    expect(TENANT_RLS_CATALOG_SQL).toContain("'has_when'");
    expect(TENANT_RLS_CATALOG_SQL).toContain("'posted_tables'");

    const fullTriggers = POSTED_IMMUTABLE_TABLES.flatMap((t, idx) => [
      {
        table: t,
        table_schema: "public",
        table_oid: 1000 + idx,
        trigger: `${t}_no_mutate`,
        enabled: "A",
        timing: "BEFORE",
        level: "ROW",
        events: ["DELETE", "UPDATE"],
        columns: new Array<string>(),
        has_when: false,
        deferrable: false,
        definition: `CREATE TRIGGER ${t}_no_mutate BEFORE UPDATE OR DELETE ON public.${t} FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation()`,
        function: "private.refuse_posted_fact_mutation()",
        function_owner: "postgres",
        function_language: "plpgsql",
        function_search_path: '""',
        function_body: PINNED_REFUSE_POSTED_BODY,
      },
      {
        table: t,
        table_schema: "public",
        table_oid: 1000 + idx,
        trigger: `${t}_no_truncate`,
        enabled: "A",
        timing: "BEFORE",
        level: "STATEMENT",
        events: ["TRUNCATE"],
        columns: new Array<string>(),
        has_when: false,
        deferrable: false,
        definition: `CREATE TRIGGER ${t}_no_truncate BEFORE TRUNCATE ON public.${t} FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation()`,
        function: "private.refuse_posted_fact_mutation()",
        function_owner: "postgres",
        function_language: "plpgsql",
        function_search_path: '""',
        function_body: PINNED_REFUSE_POSTED_BODY,
      },
    ]);

    const fullPostedTables = POSTED_IMMUTABLE_TABLES.map((t, idx) => ({
      canonical: t,
      schema: "public",
      table: t,
      oid: 1000 + idx,
    }));

    const evalSnap = (overrides: {
      tables?: ReturnType<typeof table>[];
      posted_tables?: typeof fullPostedTables;
      posted_triggers?: typeof fullTriggers;
    }) =>
      evaluateTenantRlsCatalog(
        {
          tables: POSTED_IMMUTABLE_TABLES.map((t) => table(t)),
          definers: [],
          commands: [],
          wrappers: [],
          grants: [],
          policies: [],
          published: [],
          posted_tables: fullPostedTables,
          posted_immutability_expected: [...POSTED_IMMUTABLE_TABLES],
          posted_triggers: fullTriggers,
          posted_mutation_grants: [],
          ...overrides,
        },
        listed(),
        allow(),
        { entries: [] },
        [],
        { entries: [] },
        [],
        { entries: [], reviewed: {} },
      ).failures.map((f: { code: string; table?: string }) =>
        `${f.code} ${f.table ?? ""}`.trim(),
      );

    expect(
      evalSnap({
        posted_triggers: fullTriggers.map((t) =>
          t.table === "posted_gifts" && t.trigger.endsWith("_no_mutate")
            ? {
                ...t,
                columns: ["amount"],
                definition:
                  "CREATE TRIGGER posted_gifts_no_mutate BEFORE DELETE OR UPDATE OF amount ON public.posted_gifts FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation()",
              }
            : t,
        ),
      }),
    ).toContain("POSTED_IMMUTABILITY_TRIGGER_NARROWED posted_gifts");

    expect(
      evalSnap({
        posted_triggers: fullTriggers.map((t) =>
          t.table === "posted_gifts" && t.trigger.endsWith("_no_mutate")
            ? {
                ...t,
                has_when: true,
                definition:
                  "CREATE TRIGGER posted_gifts_no_mutate BEFORE UPDATE OR DELETE ON public.posted_gifts FOR EACH ROW WHEN ((current_setting('app.x', true) IS DISTINCT FROM 'on')) EXECUTE FUNCTION private.refuse_posted_fact_mutation()",
              }
            : t,
        ),
      }),
    ).toContain("POSTED_IMMUTABILITY_TRIGGER_NARROWED posted_gifts");

    expect(
      evalSnap({
        posted_triggers: fullTriggers.map((t) =>
          t.table === "posted_gift_lines" && t.trigger.endsWith("_no_mutate")
            ? { ...t, level: "STATEMENT" }
            : t,
        ),
      }),
    ).toContain("POSTED_IMMUTABILITY_TRIGGER_NARROWED posted_gift_lines");

    expect(
      evalSnap({
        tables: POSTED_IMMUTABLE_TABLES.filter((t) => t !== "posted_gifts").map(
          (t) => table(t),
        ),
        posted_tables: fullPostedTables.map((pt) =>
          pt.canonical === "posted_gifts"
            ? { ...pt, schema: "scratch", table: "posted_gifts_moved" }
            : pt,
        ),
      }),
    ).toContain("POSTED_IMMUTABILITY_TABLE_MOVED posted_gifts");

    expect(
      evalSnap({
        tables: POSTED_IMMUTABLE_TABLES.filter(
          (t) => t !== "gift_receipt_facts",
        ).map((t) => table(t)),
        posted_tables: fullPostedTables.filter(
          (pt) => pt.canonical !== "gift_receipt_facts",
        ),
      }),
    ).toContain("POSTED_IMMUTABILITY_TABLE_MISSING gift_receipt_facts");
  });

  it("A2 Part 2: scan decodes E-strings and U& identifiers and refuses DROP TABLE, RENAME, SET SCHEMA and DROP COLUMN on posted tables", () => {
    const bypasses: [string, string, string][] = [
      [
        "E-string with escaped quote before DISABLE TRIGGER",
        "20261201000020_estring_disable.sql",
        "ALTER TABLE public.posted_gift_lines ALTER COLUMN currency SET DEFAULT E'\\';', DISABLE TRIGGER posted_gift_lines_no_mutate;",
      ],
      [
        "U& unicode-escaped posted table name",
        "20261201000021_unicode_table.sql",
        'ALTER TABLE public.U&"posted_gift_line\\0073" DISABLE TRIGGER posted_gift_lines_no_mutate;',
      ],
      [
        "U& unicode-escaped posted table name with custom UESCAPE",
        "20261201000022_unicode_table_uescape.sql",
        "ALTER TABLE public.U&\"posted_gift_line!0073\" UESCAPE '!' DISABLE TRIGGER posted_gift_lines_no_mutate;",
      ],
      [
        "U& unicode-escaped refusal function name",
        "20261201000023_unicode_fn.sql",
        'CREATE OR REPLACE FUNCTION private.U&"refuse_posted_fact_mutatio\\006E"() RETURNS TRIGGER LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END; $$;',
      ],
      [
        "ALTER TABLE RENAME TO on posted table",
        "20261201000024_rename_table.sql",
        "ALTER TABLE public.posted_gift_lines RENAME TO pgl_tmp;",
      ],
      [
        "ALTER TABLE SET SCHEMA on posted table",
        "20261201000025_set_schema.sql",
        "ALTER TABLE public.posted_gift_lines SET SCHEMA scratch;",
      ],
      [
        "ALTER TABLE DROP COLUMN on posted table",
        "20261201000026_drop_column.sql",
        "ALTER TABLE public.posted_gift_lines DROP COLUMN amount CASCADE;",
      ],
      [
        "ALTER TABLE DROP (implicit COLUMN) on posted table",
        "20261201000027_drop_column_short.sql",
        "ALTER TABLE public.posted_gift_lines DROP amount CASCADE;",
      ],
      [
        "ALTER TABLE RENAME COLUMN on posted table",
        "20261201000028_rename_column.sql",
        "ALTER TABLE public.posted_gift_lines RENAME COLUMN amount_new TO amount;",
      ],
      [
        "DROP TABLE on posted table",
        "20261201000029_drop_table.sql",
        "DROP TABLE public.gift_receipt_facts;",
      ],
      [
        "multi-target DROP TABLE naming a posted table",
        "20261201000030_drop_table_multi.sql",
        "DROP TABLE IF EXISTS public.other_tmp, public.posted_gifts CASCADE;",
      ],
    ];

    for (const [label, file, sql] of bypasses) {
      const failures = evaluatePostedMigrationSources([{ file, sql }]);
      expect(failures.length, label).toBeGreaterThan(0);
    }
  });

  it("A2 Part 3: states truthfully in gate limit and tenant-guard.md what no layer can see (row edit leaving catalog as found, by any spelling)", () => {
    const scanLimit = tenantRlsCatalog.POSTED_IMMUTABILITY_SCAN_LIMIT;

    expect(scanLimit).toMatch(/posted rows/i);
    expect(scanLimit).toMatch(/leaves the catalog as it found it/i);
    expect(scanLimit).toMatch(/by any spelling/i);
    expect(scanLimit).toMatch(/reviewer/i);

    const doc = readFileSync("docs/security/tenant-guard.md", "utf-8");
    expect(doc).toMatch(
      /changes posted rows and leaves the catalog as it found it/i,
    );
    expect(doc).toMatch(/by any spelling/i);
  });

  it("A1: excuses contribution_refund_attempts only before 20261130051200 creates its policy, and fails closed once 20261130051200 has run", () => {
    expect(TENANT_RLS_CATALOG_SQL).toContain("'retired_rls_exceptions_open'");
    expect(TENANT_RLS_CATALOG_SQL).toContain("contribution_refund_attempts");

    const baseSnap = (
      retiredOpen: string[],
      policies: number,
      extraTables: ReturnType<typeof table>[] = [],
    ) => ({
      tables: [
        table("contribution_refund_attempts", { policies }),
        ...extraTables,
      ],
      definers: [],
      commands: [],
      wrappers: [],
      grants: [],
      policies: [],
      published: [],
      retired_rls_exceptions_open: retiredOpen,
      posted_tables: [],
      posted_immutability_expected: [],
      posted_triggers: [],
      posted_mutation_grants: [],
    });

    const evalCodes = (snap: ReturnType<typeof baseSnap>, exc = listed()) =>
      evaluateTenantRlsCatalog(
        snap,
        exc,
        allow(),
        { entries: [] },
        [],
        { entries: [] },
        [],
        {
          entries: [],
          reviewed: {},
        },
      ).failures.map((f: { code: string; table?: string }) =>
        `${f.code} ${f.table ?? ""}`.trim(),
      );

    expect(evalCodes(baseSnap(["contribution_refund_attempts"], 0))).toEqual(
      [],
    );

    expect(evalCodes(baseSnap([], 0))).toContain(
      "NO_POLICY_UNLISTED contribution_refund_attempts",
    );

    const unknownMarkerCodes = evalCodes(
      baseSnap(["unlisted_other_table"], 0, [
        table("unlisted_other_table", { policies: 0 }),
      ]),
    );

    expect(unknownMarkerCodes).toContain(
      "NO_POLICY_UNLISTED contribution_refund_attempts",
    );
    expect(unknownMarkerCodes).toContain(
      "NO_POLICY_UNLISTED unlisted_other_table",
    );

    expect(
      evalCodes(baseSnap([], 1), listed("contribution_refund_attempts")),
    ).toContain("STALE_HAS_POLICY contribution_refund_attempts");
  });

  it("A1 lane (AL-2681 notification lane fix round, item 1): excuses the lane's five tables only before 20261218020150, by a guard function that file creates and no policy can stand in for, and fails closed once it has run", () => {
    const lane = [
      "eve_notification_attempts",
      "eve_notification_channel_configs",
      "eve_notification_records",
      "eve_retention_holds",
      "eve_retention_lifecycle_events",
    ];

    const entries = tenantRlsCatalog.RETIRED_RLS_EXCEPTIONS.filter((e) =>
      lane.includes(e.table),
    );

    expect(entries.map((e) => e.table).sort(compareNames)).toEqual(lane);

    for (const entry of entries) {
      expect(entry).toEqual({
        table: entry.table,
        closedByMigration: "20261218020150_notification_lane_guard.sql",
        closedMarkerSql:
          "to_regprocedure('tenant_guard.expire_eve_notification_record(uuid,uuid)') is not null",
      });
      expect(TENANT_RLS_CATALOG_SQL).toContain(`('${entry.table}', `);
    }

    const snap = (retiredOpen: string[], policies: number) => ({
      tables: lane.map((name) => table(name, { policies })),
      definers: [],
      commands: [],
      wrappers: [],
      grants: [],
      policies: [],
      published: [],
      retired_rls_exceptions_open: retiredOpen,
      posted_tables: [],
      posted_immutability_expected: [],
      posted_triggers: [],
      posted_mutation_grants: [],
    });

    const retirementCodes = (s: ReturnType<typeof snap>, exc = listed()) =>
      evaluateTenantRlsCatalog(
        s,
        exc,
        allow(),
        { entries: [] },
        [],
        { entries: [] },
        [],
        {
          entries: [],
          reviewed: {},
        },
      ).failures.map((f: { code: string; table?: string }) =>
        `${f.code} ${f.table ?? ""}`.trim(),
      );

    expect(retirementCodes(snap(lane, 0))).toEqual([]);
    expect(retirementCodes(snap([], 0)).sort(compareNames)).toEqual(
      lane.map((name) => `NO_POLICY_UNLISTED ${name}`),
    );
    expect(retirementCodes(snap([], 1))).toEqual([]);
    expect(retirementCodes(snap(lane.slice(1), 0))).toEqual([
      `NO_POLICY_UNLISTED ${lane[0]}`,
    ]);
  });

  it("A2 retention lane (AL-2681): excuses the four tables the retention lane gives the guard's policy only before the file that does it, by a guard function that file creates, and fails closed once it has run", () => {
    const groups = [
      {
        file: "20261223010000_eve_retention_lane_guard.sql",
        marker:
          "to_regprocedure('tenant_guard.expire_eve_audit_event(uuid,uuid)') is not null",
        tables: ["eve_audit_events", "eve_replay_artifacts"],
      },
      {
        file: "20261223020000_eve_notification_enqueue_guard.sql",
        marker:
          "to_regprocedure('tenant_guard.enqueue_eve_notification_record(uuid,uuid,text,text,uuid,jsonb,text,text,integer)') is not null",
        tables: [
          "eve_engineering_findings",
          "eve_notification_recipient_configs",
        ],
      },
    ];

    const retired = tenantRlsCatalog.RETIRED_RLS_EXCEPTIONS;

    for (const group of groups) {
      const entries = retired.filter((e) => group.tables.includes(e.table));
      expect(entries.map((e) => e.table).sort(compareNames)).toEqual(
        group.tables,
      );

      for (const entry of entries) {
        expect(entry).toEqual({
          table: entry.table,
          closedByMigration: group.file,
          closedMarkerSql: group.marker,
        });
        expect(TENANT_RLS_CATALOG_SQL).toContain(
          `('${entry.table}', ${group.marker})`,
        );
      }
    }

    const lane = groups.flatMap((group) => group.tables);

    const snap = (retiredOpen: string[], policies: number) => ({
      tables: lane.map((name) => table(name, { policies })),
      definers: [],
      commands: [],
      wrappers: [],
      grants: [],
      policies: [],
      published: [],
      retired_rls_exceptions_open: retiredOpen,
      posted_tables: [],
      posted_immutability_expected: [],
      posted_triggers: [],
      posted_mutation_grants: [],
    });

    const groupCodes = (s: ReturnType<typeof snap>) =>
      evaluateTenantRlsCatalog(
        s,
        listed(),
        allow(),
        { entries: [] },
        [],
        { entries: [] },
        [],
        {
          entries: [],
          reviewed: {},
        },
      ).failures.map((f: { code: string; table?: string }) =>
        `${f.code} ${f.table ?? ""}`.trim(),
      );

    expect(groupCodes(snap(lane, 0))).toEqual([]);
    expect(groupCodes(snap([], 0)).sort(compareNames)).toEqual(
      [...lane].sort(compareNames).map((name) => `NO_POLICY_UNLISTED ${name}`),
    );
    expect(groupCodes(snap([], 1))).toEqual([]);
  });

  it("T6: posted_triggers renders trigger function identity schema-qualified regardless of search_path", () => {
    expect(TENANT_RLS_CATALOG_SQL).not.toContain("tf.oid::regprocedure::text");
    expect(TENANT_RLS_CATALOG_SQL).toContain(
      "pg_get_function_identity_arguments(tf.oid)",
    );
    expect(TENANT_RLS_CATALOG_SQL).toMatch(/join pg_namespace\s+tfn\b/i);
  });
});

describe("AL-2910 under ADR-0241:23-24: an Eve human command opens with tenant_guard.begin_eve_operator_command(<tenant>), and only the reviewed opening admits it", () => {
  const OPENING = "tenant_guard.begin_eve_operator_command(p_tenant_id uuid)";

  const migration = readFileSync(
    new URL(
      "../../../supabase/migrations/20270147010000_al2910_eve_operator_assignment_lock.sql",
      import.meta.url,
    ),
    "utf-8",
  );

  const OPENING_BODY =
    /^CREATE OR REPLACE FUNCTION tenant_guard\.begin_eve_operator_command\(p_tenant_id uuid\)[\s\S]*?^AS \$function\$([\s\S]*?)\$function\$;/m.exec(
      migration,
    )?.[1] ?? "";

  const reviewed = entryBoundaries.reviewedEveOperatorOpening;

  const opening = (over: CommandOverrides = {}) =>
    command(OPENING, {
      owner: "postgres",
      definer: false,
      authenticated: false,
      service_role: false,
      body: OPENING_BODY,
      ...over,
    });

  const EVE_BODY = `
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);
  RETURN NULL;
END;
`;

  const name = "tenant_guard.read_eve_example(p_tenant_id uuid)";
  const run = (rows: object[]) => codes(evaluate([], listed(), [], rows));

  it("pins the opening to the text of 20270147010000, which replaces 20270145010000's check of the administrator flag held in the command context (AL-2910 lane A2b, item 12: the assignment re-read FOR SHARE; fix round, item 2: the caller's operator row read FOR KEY SHARE), with a reason that names the operator check, the administrator flag and both locks", () => {
    expect(OPENING_BODY).toContain(
      "PERFORM private.lock_platform_operator_row(tenant_guard.caller_id());",
    );
    expect(OPENING_BODY).not.toContain("private.is_platform_operator");
    expect(OPENING_BODY).toMatch(
      /FROM authz\.memberships AS member[\s\S]*FOR SHARE;/,
    );
    expect(OPENING_BODY).toContain("v_assignment.is_tenant_admin");
    const pin = reviewed[OPENING];
    expect(pin?.digest).toBe(
      createHash("sha256").update(OPENING_BODY.trim()).digest("hex"),
    );
    expect(pin?.reason).toMatch(/ADR-0241/);
    expect(pin?.reason).toMatch(/aal2/);
    expect(pin?.reason).toMatch(/administrator flag/);
    expect(pin?.reason).toMatch(/FOR SHARE/);
    expect(pin?.reason).toContain(
      "private.lock_platform_operator_row(tenant_guard.caller_id()), which reads the caller's row in authz.platform_operators FOR KEY SHARE",
    );
    expect(Object.keys(reviewed)).toEqual([OPENING]);
  });

  it("admits an Eve command whose first statement is the reviewed opening for its tenant argument", () => {
    expect(run([opening(), human(name, { body: EVE_BODY })])).toEqual([]);
  });

  it("fails an Eve command when no opening stands beside it", () => {
    expect(run([human(name, { body: EVE_BODY })])).toContain(
      `COMMAND_EXCEPTION_UNREVIEWED ${OPENING}`,
    );
  });

  it.each([
    ["its body changed", { body: OPENING_BODY.replace("'aal2'", "'aal1'") }],
    ["it is SECURITY DEFINER", { definer: true }],
    ["the guard owns it", { owner: "tenant_guard" }],
    ["authenticated may execute it", { authenticated: true }],
    ["service_role may execute it", { service_role: true }],
    ["anon may execute it", { anon: true }],
    ["PUBLIC may execute it", { public_execute: true }],
    ["it is SQL", { language: "sql" }],
  ])("fails the opening when %s", (_label, over) => {
    expect(run([opening(over), human(name, { body: EVE_BODY })])).toContain(
      `COMMAND_EXCEPTION_UNREVIEWED ${OPENING}`,
    );
  });

  it.each([
    [
      "a capability argument",
      EVE_BODY.replace(
        "begin_eve_operator_command(p_tenant_id)",
        "begin_eve_operator_command(p_tenant_id, 'eve.manage')",
      ),
      "COMMAND_CAPABILITY",
    ],
    [
      "a declaration initialiser first",
      EVE_BODY.replace(
        "v_ctx tenant_guard.command_context;",
        "v_ctx tenant_guard.command_context;\n  v_x int := 1;",
      ),
      "COMMAND_CAPABILITY",
    ],
    [
      "another statement first",
      EVE_BODY.replace(
        "  v_ctx := tenant_guard",
        "  PERFORM pg_catalog.pg_sleep(0);\n  v_ctx := tenant_guard",
      ),
      "COMMAND_HUMAN_NO_PREAMBLE",
    ],
    [
      "the call inside a larger expression",
      EVE_BODY.replace(
        "v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);",
        "v_ctx := COALESCE(tenant_guard.begin_eve_operator_command(p_tenant_id), NULL);",
      ),
      "COMMAND_HUMAN_NO_PREAMBLE",
    ],
    [
      "an EXCEPTION section around it",
      EVE_BODY.replace(
        "  RETURN NULL;\nEND;",
        "  RETURN NULL;\nEXCEPTION WHEN OTHERS THEN RETURN NULL;\nEND;",
      ),
      "COMMAND_HUMAN_NO_PREAMBLE",
    ],
  ])("fails an Eve command that opens with %s", (_label, body, code) => {
    expect(run([opening(), human(name, { body })])).toContain(
      `${code} ${name}`,
    );
  });

  it("keeps the gate's lane check for the opening: a body that names it but opens with begin_human_command and a capability is judged as before", () => {
    expect(run([opening(), human(name)])).toEqual([]);
  });
});

describe("AL-2671 FR-02 under plan 5.5: a donor's own stop, and the one read beside it, accept a suspended tenant through tenant_guard.begin_donor_stop_command(<tenant>), which only those two may call", () => {
  const reviewed = entryBoundaries.reviewedDonorStopOpening;

  const STOP =
    "tenant_guard.cancel_recurring(p_tenant uuid, p_group uuid, p_rev integer, p_key text)";

  const READ =
    "tenant_guard.donor_live_recurring_commitments(p_tenant uuid, p_limit integer)";

  const callers = () => [
    human(STOP, { body: latestBody("tenant_guard.cancel_recurring") }),
    human(READ, {
      body: latestBody("tenant_guard.donor_live_recurring_commitments"),
    }),
  ];

  const run = (rows: object[]) => codes(evaluate([], listed(), [], rows));

  it("pins the opening to the text of 20270255010000: begin_human_command's no-capability path for a donor row, admitting an active or suspended tenant read FOR SHARE, with a reason that names the plan and the closed tenant, and the two callers", () => {
    expect(DONOR_STOP_OPENING_BODY).toContain(
      "IF coalesce(private.share_lock_tenant(p_tenant_id), '') NOT IN ('active', 'suspended') THEN",
    );
    expect(DONOR_STOP_OPENING_BODY).toContain(
      "IF v_ctx.role IS DISTINCT FROM 'donor' THEN",
    );
    expect(DONOR_STOP_OPENING_BODY).not.toContain("caller_tenant_ids");
    expect(DONOR_STOP_OPENING_BODY).toContain(
      "PERFORM tenant_guard.enter(v_ctx.tenant_id);",
    );
    const pin = reviewed[DONOR_STOP_OPENING];
    expect(pin?.digest).toBe(
      createHash("sha256").update(DONOR_STOP_OPENING_BODY.trim()).digest("hex"),
    );
    expect(pin?.reason).toMatch(/plan 5\.5/);
    expect(pin?.reason).toMatch(/suspended/);
    expect(pin?.reason).toMatch(/closed tenant is still refused/);
    expect(pin?.callers).toEqual([STOP, READ]);
    expect(Object.keys(reviewed)).toEqual([DONOR_STOP_OPENING]);
  });

  it("admits the reviewed stop and read with the opening beside them", () => {
    expect(run([donorStopOpening(), ...callers()])).toEqual([]);
  });

  it("fails them when no opening stands beside them", () => {
    expect(run(callers())).toContain(
      `COMMAND_EXCEPTION_UNREVIEWED ${DONOR_STOP_OPENING}`,
    );
  });

  it.each([
    [
      "it admits a closed tenant",
      {
        body: DONOR_STOP_OPENING_BODY.replace(
          "('active', 'suspended')",
          "('active', 'suspended', 'closed')",
        ),
      },
    ],
    [
      "it admits any role",
      {
        body: DONOR_STOP_OPENING_BODY.replace(
          "v_ctx.role IS DISTINCT FROM 'donor'",
          "false",
        ),
      },
    ],
    ["it is SECURITY DEFINER", { definer: true }],
    ["the guard owns it", { owner: "tenant_guard" }],
    ["authenticated may execute it", { authenticated: true }],
    ["service_role may execute it", { service_role: true }],
    ["anon may execute it", { anon: true }],
    ["PUBLIC may execute it", { public_execute: true }],
    ["it is SQL", { language: "sql" }],
  ])("fails the opening when %s", (_label, over) => {
    expect(run([donorStopOpening(over), ...callers()])).toContain(
      `COMMAND_EXCEPTION_UNREVIEWED ${DONOR_STOP_OPENING}`,
    );
  });

  it("fails a second function of the opening's name", () => {
    expect(
      run([
        donorStopOpening(),
        {
          ...donorStopOpening(),
          function:
            "tenant_guard.begin_donor_stop_command(p_tenant_id uuid, p_extra text)",
        },
        ...callers(),
      ]),
    ).toContain(`COMMAND_EXCEPTION_UNREVIEWED ${DONOR_STOP_OPENING}`);
  });

  it.each([
    "tenant_guard.change_recurring_amount(p_tenant uuid, p_group uuid, p_line uuid, p_cents bigint, p_fee bigint, p_rev integer, p_key text)",
    "tenant_guard.read_suspended_example(p_tenant uuid, p_group uuid, p_rev integer, p_key text)",
  ])(
    "fails %s, which may not open with it, even with the stop's own body",
    (other) => {
      const failures = run([
        donorStopOpening(),
        ...callers(),
        human(other, { body: latestBody("tenant_guard.cancel_recurring") }),
      ]);

      expect(failures).toContain(`COMMAND_EXCEPTION_UNREVIEWED ${other}`);
      expect(failures).toContain(`COMMAND_CAPABILITY ${other}`);
    },
  );
});

describe("every-policy snapshot (AL-2671 lane A3, B1-S4)", () => {
  it("reads each policy's roles, so the gate knows a guard policy by its role", () => {
    const start = TENANT_RLS_CATALOG_SQL.indexOf("'every_policy', coalesce((");

    const end = TENANT_RLS_CATALOG_SQL.indexOf(
      "'policy_functions', coalesce((",
    );

    expect(start).toBeGreaterThan(-1);
    expect(TENANT_RLS_CATALOG_SQL.slice(start, end)).toMatch(
      /'roles', \(select jsonb_agg\(case r when 0 then 'public' else r::regrole::text end order by 1\)\s+from unnest\(p\.polroles\) r\)/,
    );
  });
});

describe("locked-column snapshot (AL-2671)", () => {
  it("are read by the column's effective privilege, which a table grant and a grant to PUBLIC also give", () => {
    const start = TENANT_RLS_CATALOG_SQL.indexOf("'locked_read_columns', ");

    const sql = TENANT_RLS_CATALOG_SQL.slice(
      start,
      TENANT_RLS_CATALOG_SQL.indexOf("'policies', coalesce((", start),
    );

    expect(start).toBeGreaterThan(-1);
    expect(sql).toContain(
      "has_column_privilege(g.r, a.attrelid, a.attnum, 'SELECT')",
    );
    expect(sql).toContain("array['authenticated', 'anon']");

    for (const column of tenantRlsCatalog.LOCKED_READ_COLUMNS) {
      expect(sql).toContain(`'${column}'`);
    }
  });
});

describe("same-tenant keys validation (AL-2671)", () => {
  const compositeRef = (convalidated: boolean) => ({
    table: "public.follower_requests",
    constraint: "follower_requests_donor_id_fkey",
    columns: ["tenant_id", "donor_id"],
    pairs: [
      ["tenant_id", "tenant_id"],
      ["donor_id", "id"],
    ],
    parent: "public.donors",
    convalidated,
  });

  const singleColumnRef = {
    table: "public.follower_requests",
    constraint: "follower_requests_legacy_donor_fkey",
    columns: ["donor_id"],
    pairs: [["donor_id", "id"]],
    parent: "public.donors",
    convalidated: true,
  };

  const baseSnapshot = (tenantReferences: unknown[]) => ({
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
    tenant_references: tenantReferences,
    set_null_keys: [],
  });

  it("reads c.convalidated for every tenant_references foreign key in TENANT_RLS_CATALOG_SQL", () => {
    const start = TENANT_RLS_CATALOG_SQL.indexOf(
      "'tenant_references', coalesce((",
    );

    const end = TENANT_RLS_CATALOG_SQL.indexOf("'set_null_keys', coalesce((");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const sql = TENANT_RLS_CATALOG_SQL.slice(start, end);
    expect(sql).toMatch(/\bc\.convalidated\b/);
    expect(sql).toMatch(/'convalidated',\s*r\.convalidated/);
  });

  it("enforces SAME_TENANT_KEYS starting at 20270152020000 after VALIDATE CONSTRAINT", () => {
    expect(tenantRlsCatalog.CATALOG_RULES_SINCE.SAME_TENANT_KEYS).toBe(
      "20270152020000",
    );
    expect(
      tenantRlsCatalog.catalogRuleHolds("SAME_TENANT_KEYS", "20270152010000"),
    ).toBe(false);
    expect(
      tenantRlsCatalog.catalogRuleHolds("SAME_TENANT_KEYS", "20270152020000"),
    ).toBe(true);
  });

  it("fails an unvalidated (convalidated: false) composite same-tenant FK and passes when convalidated: true", () => {
    const emptyExceptions = { description: "none", reasons: {}, entries: [] };

    const unvalidatedFailures = catalogFailures.parse(
      tenantRlsCatalog.evaluateSameTenantKeys(
        { tenant_references: [compositeRef(false)], set_null_keys: [] },
        emptyExceptions,
      ),
    );

    expect(unvalidatedFailures.map((f) => `${f.code} ${f.table}`)).toEqual([
      "SAME_TENANT_KEY_UNVALIDATED public.follower_requests",
    ]);
    const unvalidatedFailure = unvalidatedFailures[0];
    assert.isDefined(unvalidatedFailure);
    expect(unvalidatedFailure.detail).toContain(
      "follower_requests_donor_id_fkey",
    );
    const unvalidatedFailure1 = unvalidatedFailures[0];
    assert.isDefined(unvalidatedFailure1);
    expect(unvalidatedFailure1.detail).toContain("VALIDATE CONSTRAINT");

    const validatedFailures = tenantRlsCatalog.evaluateSameTenantKeys(
      { tenant_references: [compositeRef(true)], set_null_keys: [] },
      emptyExceptions,
    );

    expect(validatedFailures).toEqual([]);
  });

  it("refuses to let an unvalidated composite FK cover an unscoped FK on the same table and parent", () => {
    const emptyExceptions = { description: "none", reasons: {}, entries: [] };

    const unvalidatedCovering = catalogFailures.parse(
      tenantRlsCatalog.evaluateSameTenantKeys(
        {
          tenant_references: [singleColumnRef, compositeRef(false)],
          set_null_keys: [],
        },
        emptyExceptions,
      ),
    );

    expect(unvalidatedCovering.map((f) => f.code)).toEqual([
      "SAME_TENANT_KEY_UNSCOPED",
      "SAME_TENANT_KEY_UNVALIDATED",
    ]);

    const validatedCovering = tenantRlsCatalog.evaluateSameTenantKeys(
      {
        tenant_references: [singleColumnRef, compositeRef(true)],
        set_null_keys: [],
      },
      emptyExceptions,
    );

    expect(validatedCovering).toEqual([]);
  });

  it("gates unvalidated composite FKs through evaluateTenantRlsCatalog at 20270152020000 while skipping partial replay at 20270152010000", () => {
    const atSwap = evaluateTenantRlsCatalog(
      baseSnapshot([compositeRef(false)]),
      listed(),
      allow(),
      { entries: [] },
      undefined,
      undefined,
      [],
      undefined,
      undefined,
      undefined,
      "20270152010000",
    );

    expect(
      catalogFailures
        .parse(atSwap.failures)
        .filter((f) => f.code === "SAME_TENANT_KEY_UNVALIDATED"),
    ).toEqual([]);

    for (const appliedThrough of ["20270152020000", undefined]) {
      const result = evaluateTenantRlsCatalog(
        baseSnapshot([compositeRef(false)]),
        listed(),
        allow(),
        { entries: [] },
        undefined,
        undefined,
        [],
        undefined,
        undefined,
        undefined,
        appliedThrough,
      );

      expect(
        catalogFailures
          .parse(result.failures)
          .filter((f) => f.code === "SAME_TENANT_KEY_UNVALIDATED"),
        String(appliedThrough),
      ).toHaveLength(1);
    }
  });
});
