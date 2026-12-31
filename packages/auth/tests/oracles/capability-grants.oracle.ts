import { differs, oracleProperty, pass, violation } from "@tanstack/oracles";
import type { Observation } from "@tanstack/oracles";
import { array, boolean, constantFrom, integer, record } from "fast-check";
import type { Arbitrary } from "fast-check";

import {
  CAPABILITY_BUNDLES,
  ROLE_DEFAULT_BUNDLES,
} from "../../capabilities/bundles";
import type { GrantSubjectKey } from "../../capabilities/bundles";
import {
  resolveAssignmentCapabilities,
  resolveEffectiveCapabilities,
} from "../../capabilities/effective-capabilities";
import type {
  AssignmentGrantSource,
  GrantSource,
  NamedGrantSource,
  SelectedGrantContext,
} from "../../capabilities/effective-capabilities";
import { CapabilityResolutionError } from "../../capabilities/errors";
import { CAPABILITY_REGISTRY } from "../../capabilities/registry";
import { isObjectValue, isTextList } from "../../guards";

import type { StaffSubrole } from "@asym/database/types";

const ADR_0210_REGISTRY =
  'docs/adr/0210-code-authoritative-capability-foundation.md :: "Keep one exhaustive typed code registry of capability metadata and role/subrole bundles authoritative in Phase 3."';

const ADR_0210_APPLICABLE =
  'docs/adr/0210-code-authoritative-capability-foundation.md :: "Resolve only applicable grant sources inside one current server-validated Tenant Authorization Context"';

const ADR_0210_UNRELATED =
  'docs/adr/0210-code-authoritative-capability-foundation.md :: "Unrelated memberships never union implicitly."';

const ADR_0210_DORMANT_OVERRIDES =
  'docs/adr/0210-code-authoritative-capability-foundation.md :: "Reserved Tenant overrides remain dormant."';

const ADR_0210_CARE_HOLDER =
  'docs/adr/0210-code-authoritative-capability-foundation.md :: "`care.access` (the member-care sub-role)"';

const ADR_0210_NO_WIDENING_HOLDER =
  'docs/adr/0210-code-authoritative-capability-foundation.md :: "approving a widening of permissions has no holder until Phase 12."';

const ADR_0210_PARTNERS_ADD =
  'docs/adr/0210-code-authoritative-capability-foundation.md :: "`partners.add` (`member:missionary`, bundle `missionary_partners`)"';

const ADR_0210_HOLDER_LIST =
  'docs/adr/0210-code-authoritative-capability-foundation.md :: "New capabilities, with their default holders:"';

const ADR_0210_STAFF_CONTENT =
  'docs/adr/0210-code-authoritative-capability-foundation.md :: "`web_studio.edit` (every staff sub-role); `web_studio.publish` (the development sub-role and the tenant administrator); `updates.review` (every staff sub-role)"';

const ADR_0210_TENANT_ADMIN_A =
  'docs/adr/0210-code-authoritative-capability-foundation.md :: "`people.manage_members` (tenant administrator); `sites.manage` (tenant administrator); `payments.manage_account` (tenant administrator)"';

const ADR_0210_TENANT_ADMIN_B =
  'docs/adr/0210-code-authoritative-capability-foundation.md :: "`safety.restrict_publication` (tenant administrator); `care.access` (the member-care sub-role); `imports.commit` (tenant administrator); `people.erase` (tenant administrator)."';

const ADR_0210_FINANCE =
  'docs/adr/0210-code-authoritative-capability-foundation.md :: "the starter `Finance` role holds both the preparation and the approval capabilities for refunds and posted-gift corrections (`contributions.run_refunds` and `contributions.approve_corrections`), and an organization may split them into separate roles. The tenant administrator keeps both."';

const ADR_0210_PROVIDER_ACTIONS =
  'docs/adr/0210-code-authoritative-capability-foundation.md :: "`contributions.use_provider_actions` is not named by that ruling and stays with the tenant administrator."';

const ADR_0227_ACTIVE_ROW =
  'docs/adr/0227-one-policy-pattern-and-the-carried-tenant.md :: "Authority is an active, unrevoked row in `authz.memberships`."';

const ADR_0227_BUNDLES =
  'docs/adr/0227-one-policy-pattern-and-the-carried-tenant.md :: "Tenant administration is a flag on a staff membership; every other authority is a capability from the code registry (ADR-0210), granted through role bundles."';

const ADR_0227_ONE_ROW =
  'docs/adr/0227-one-policy-pattern-and-the-carried-tenant.md :: "a caller who holds more than one passes no check. A person\'s other rows add nothing."';

const ADR_0227_NO_TENANT =
  'docs/adr/0227-one-policy-pattern-and-the-carried-tenant.md :: "A request that names no tenant returns nothing."';

const ADR_0001_TWENTY_RETIRED =
  'docs/adr/0001-asym-postgres-owns-crm-truth-twenty-retired.md :: "Twenty CRM is retired as a product dependency. No product surface may read from, write to, or depend on Twenty."';

const SPEC_NO_TWENTY_REPOST =
  'openspec/specs/contribution-operations/spec.md § Contribution Operation Audit Is Canonical And Cross-Surface :: "no retired Twenty posting, repost or synchronization action is queued"';

const SPEC_TENANT_ISOLATION =
  'openspec/specs/identity-and-access/spec.md § Tenant Isolation Is Enforced In Depth :: "Tenant isolation MUST be enforced so that no request reads or mutates data outside its own tenant and role scope."';

const SPEC_SENSITIVE_ACTIONS =
  'openspec/specs/identity-and-access/spec.md § Sensitive Actions Enforce Capabilities Server-Side :: "Sensitive and high-risk actions MUST resolve fine-grained capabilities server-side from the actor\'s role, staff subrole, and tenant memberships, and MUST deny on mismatch"';

const SPEC_CARE_SEALED =
  'openspec/specs/platform-boundaries/spec.md § Member Care Confidentiality And Support Hub Sealed Handoff :: "Member Care records and counselor notes MUST remain sealed from ordinary staff and unconfigured tenant administrators"';

const SPEC_CARE_NOT_ADMIN =
  'openspec/specs/platform-boundaries/spec.md § Member Care Confidentiality And Support Hub Sealed Handoff :: "`tenant_admin` MUST NOT receive `care.access` automatically by default."';

const SPEC_ROLE_SCOPED_NO_ADMIN =
  'openspec/specs/platform-boundaries/spec.md § Role-Scoped Surface Boundaries :: "Public or limited-role surfaces MUST never perform admin-depth actions, bypass approval rules, mutate permissions-sensitive records outside their allowed scope, or expose privileged operational depth just because it is convenient."';

const SPEC_ROLE_SCOPED_MISSION_CONTROL =
  'openspec/specs/platform-boundaries/spec.md § Role-Scoped Surface Boundaries :: "If an action requires organizational operational depth, broad record visibility, cross-role coordination, finance-sensitive handling, approval control, or tenant-wide administration, it MUST belong in Mission Control first."';

type Outcome =
  | { readonly granted: readonly string[] }
  | { readonly refused: string };

const REFUSED: Outcome = { refused: "CapabilityResolutionError" };
const NOTHING: Outcome = { granted: [] };

type Hat =
  | { readonly role: "donor" | "missionary"; readonly staffRole: null }
  | { readonly role: "staff"; readonly staffRole: StaffSubrole };

type AssignmentHat = Hat | { readonly role: "staff"; readonly staffRole: null };

const HATS: readonly Hat[] = [
  { role: "donor", staffRole: null },
  { role: "missionary", staffRole: null },
  { role: "staff", staffRole: "finance" },
  { role: "staff", staffRole: "mobilizer" },
  { role: "staff", staffRole: "development" },
  { role: "staff", staffRole: "hr" },
  { role: "staff", staffRole: "member_care" },
];

const UNSPECIALIZED_STAFF_HAT: AssignmentHat = {
  role: "staff",
  staffRole: null,
};

const DONOR = 0;
const MISSIONARY = 1;
const FINANCE = 2;
const MOBILIZER = 3;
const DEVELOPMENT = 4;
const HR = 5;
const MEMBER_CARE = 6;
const UNSPECIALIZED_STAFF = 7;

const HAT_INDEXES = [
  DONOR,
  MISSIONARY,
  FINANCE,
  MOBILIZER,
  DEVELOPMENT,
  HR,
  MEMBER_CARE,
];

const ALL_ASSIGNMENT_HATS: readonly AssignmentHat[] = [
  ...HATS,
  UNSPECIALIZED_STAFF_HAT,
];

const ALL_ASSIGNMENT_HAT_INDEXES = [...HAT_INDEXES, UNSPECIALIZED_STAFF];

const TENANT_A = "tenant-a";
const TENANT_B = "8b3d2c1e-5f6a-4b7c-8d9e-0f1a2b3c4d5e";
const TENANTS = [TENANT_A, TENANT_B];
const TENANT_ADMINISTRATION: GrantSubjectKey = "tenant_admin";

function hatAt(index: number): Hat {
  const hat = HATS[index];

  if (hat === undefined) {
    throw new Error(`no hat ${index}`);
  }

  return hat;
}

function assignmentHatAt(index: number): AssignmentHat {
  const hat = ALL_ASSIGNMENT_HATS[index];

  if (hat === undefined) {
    throw new Error(`no assignment hat ${index}`);
  }

  return hat;
}

const subjectOfHat = (hat: Hat): GrantSubjectKey =>
  hat.role === "staff" ? `staff:${hat.staffRole}` : `member:${hat.role}`;

const labelOfAssignmentHat = (hat: AssignmentHat): string => {
  if (hat.role !== "staff") {
    return `member:${hat.role}`;
  }

  return hat.staffRole === null
    ? "staff (no sub-role)"
    : `staff:${hat.staffRole}`;
};

const byCodeUnit = (left: string, right: string) => {
  if (left < right) {
    return -1;
  }

  return left > right ? 1 : 0;
};

const EVERY_CAPABILITY: readonly string[] =
  Object.keys(CAPABILITY_REGISTRY).sort(byCodeUnit);

const holds = (subject: GrantSubjectKey, capability: string) =>
  ROLE_DEFAULT_BUNDLES[subject].some((bundle) =>
    CAPABILITY_BUNDLES[bundle].some((granted) => granted === capability),
  );

const unionOf = (subjects: readonly GrantSubjectKey[]): Outcome => ({
  granted: EVERY_CAPABILITY.filter((capability) =>
    subjects.some((subject) => holds(subject, capability)),
  ),
});

type RunResult = readonly string[] | string;

function isList(result: RunResult): result is readonly string[] {
  return Array.isArray(result);
}

function outcomeOf(run: () => RunResult): Outcome {
  try {
    const result = run();

    if (!isList(result)) {
      return { refused: "unexpected non-array result" };
    }

    return { granted: [...result].sort(byCodeUnit) };
  } catch (error) {
    return {
      refused:
        error instanceof CapabilityResolutionError
          ? error.name
          : `unexpected ${error instanceof Error ? error.name : "value"}`,
    };
  }
}

const seenAt = (trace: readonly Observation[], checkpoint: string) =>
  trace.find((observation) => observation.checkpoint === checkpoint)?.value;

const replaceAt = (
  trace: readonly Observation[],
  checkpoint: string,
  value: unknown,
) =>
  trace.map((observation) =>
    observation.checkpoint === checkpoint
      ? { ...observation, value }
      : observation,
  );

const withinAllowed =
  (checkpoint: string, law: string) =>
  (
    _plan: unknown,
    trace: readonly Observation[],
    allowed: readonly unknown[],
  ) => {
    const seen = seenAt(trace, checkpoint);

    if (allowed.length === 1) {
      return differs(checkpoint, law, seen, allowed[0]) ?? pass;
    }

    return allowed.some(
      (outcome) => differs(checkpoint, law, seen, outcome) === undefined,
    )
      ? pass
      : violation(
          checkpoint,
          "the outcome is none of the allowed outcomes",
          law,
          { actual: seen, expected: allowed },
        );
  };

type ForeignTenantId =
  | string
  | readonly string[]
  | { readonly toString: () => string };

type ForeignGrantSource =
  | (Omit<AssignmentGrantSource, "tenantId"> & {
      readonly tenantId: ForeignTenantId;
    })
  | (Omit<NamedGrantSource, "tenantId"> & {
      readonly tenantId: ForeignTenantId;
    });

type NotActive = false | null | 0 | "" | undefined;

type InactiveSource =
  | (Omit<AssignmentGrantSource, "isActive"> & {
      readonly isActive?: NotActive;
    })
  | (Omit<NamedGrantSource, "active"> & { readonly active?: NotActive });

type SentSource = GrantSource | ForeignGrantSource | InactiveSource;

type SentContext = {
  readonly tenantId: string;
  readonly sources: readonly SentSource[];
};

type Entry = {
  readonly source: SentSource;
  readonly subject: GrantSubjectKey;
  readonly applies: boolean;
};

type LocalEntry = Entry & { readonly source: GrantSource };

const rowSource = (
  hat: Hat,
  tenantId: string,
  assignmentId: string,
  isActive = true,
): GrantSource => ({
  kind: "assignment",
  assignmentId,
  tenantId,
  role: hat.role,
  staffRole: hat.staffRole,
  isActive,
});

const adminSource = (
  tenantId: string,
  grantId: string,
  active = true,
): GrantSource => ({
  kind: "named",
  grantId,
  tenantId,
  subject: "tenant_admin",
  active,
});

const foreignRowSource = (
  hat: Hat,
  tenantId: ForeignTenantId,
  assignmentId: string,
): ForeignGrantSource => ({
  kind: "assignment",
  assignmentId,
  tenantId,
  role: hat.role,
  staffRole: hat.staffRole,
  isActive: true,
});

const foreignAdminSource = (
  tenantId: ForeignTenantId,
  grantId: string,
): ForeignGrantSource => ({
  kind: "named",
  grantId,
  tenantId,
  subject: "tenant_admin",
  active: true,
});

type LocalHistory = {
  tenant: string;
  hat: number | null;
  admins: number;
  at: number;
};

function localEntries(history: LocalHistory): LocalEntry[] {
  if (history.hat === null) {
    return [];
  }

  const hat = hatAt(history.hat);

  const row: LocalEntry = {
    source: rowSource(hat, history.tenant, "assignment-1"),
    subject: subjectOfHat(hat),
    applies: true,
  };

  if (hat.role !== "staff") {
    return [row];
  }

  const grants = Array.from(
    { length: history.admins },
    (_, index): LocalEntry => ({
      source: adminSource(history.tenant, `grant-${index + 1}`),
      subject: TENANT_ADMINISTRATION,
      applies: true,
    }),
  );

  const at = Math.min(history.at, grants.length);

  return [...grants.slice(0, at), row, ...grants.slice(at)];
}

type ContextPlan = {
  readonly context: SentContext;
  readonly entries: readonly Entry[];
  readonly nearMiss: boolean;
  readonly blankTenant: boolean;
  readonly nonStringTenant: boolean;
};

const planOf = (
  tenantId: string,
  entries: readonly Entry[],
  flags: {
    nearMiss?: boolean;
    blankTenant?: boolean;
    nonStringTenant?: boolean;
  } = {},
): ContextPlan => ({
  context: { tenantId, sources: entries.map((entry) => entry.source) },
  entries,
  nearMiss: flags.nearMiss ?? false,
  blankTenant: flags.blankTenant ?? false,
  nonStringTenant: flags.nonStringTenant ?? false,
});

const subjectsOf = (entries: readonly Entry[]) =>
  entries.map((entry) => entry.subject);

const applyingSubjects = (plan: ContextPlan) =>
  subjectsOf(plan.entries.filter((entry) => entry.applies));

const grantedCount = (outcome: Outcome) =>
  "granted" in outcome ? outcome.granted.length : 0;

const wouldAdd = (plan: ContextPlan) =>
  grantedCount(unionOf(subjectsOf(plan.entries))) >
  grantedCount(unionOf(applyingSubjects(plan)));

const resolveContext = (
  plan: { readonly context: unknown },
  observe: (checkpoint: string, value: unknown) => void,
) =>
  observe(
    "resolved",
    outcomeOf(() =>
      // @ts-expect-error The oracle submits untrusted contexts directly to the resolver.
      resolveEffectiveCapabilities(plan.context),
    ),
  );

const hatIndexes = constantFrom(...HAT_INDEXES);

const localHistories: Arbitrary<LocalHistory> = record({
  tenant: constantFrom(...TENANTS),
  hat: constantFrom<number | null>(null, ...HAT_INDEXES),
  admins: integer({ min: 0, max: 2 }),
  at: integer({ min: 0, max: 2 }),
});

const NO_SOURCES = "no grant sources";
const MEMBER_ROW = "a member row";
const ADMINISTRATION_BESIDE_ROW = "tenant administration beside a staff row";
const SAME_GRANT_TWICE = "tenant administration named by two grants";
const ROW_AFTER_GRANT = "the row after a named grant";

const planLocal = (history: LocalHistory) =>
  planOf(history.tenant, localEntries(history));

const owedUnion = (plan: ContextPlan): readonly Outcome[] => [
  unionOf(applyingSubjects(plan)),
];

function localStates(plan: ContextPlan): string[] {
  const kinds = plan.entries.map((entry) => entry.source.kind);
  const named = kinds.filter((kind) => kind === "named").length;
  const rowIndex = kinds.indexOf("assignment");

  return [
    ...(kinds.length === 0 ? [NO_SOURCES] : []),
    ...(plan.entries.some((entry) => entry.subject.startsWith("member:"))
      ? [MEMBER_ROW]
      : []),
    ...(named > 0 && rowIndex !== -1 ? [ADMINISTRATION_BESIDE_ROW] : []),
    ...(named > 1 ? [SAME_GRANT_TWICE] : []),
    ...(rowIndex > 0 ? [ROW_AFTER_GRANT] : []),
  ];
}

const checkUnion = withinAllowed("resolved", "union of sources");

function isGrantedOutcome(
  value: unknown,
): value is Extract<Outcome, { readonly granted: readonly string[] }> {
  return (
    isObjectValue(value) && "granted" in value && isTextList(value.granted)
  );
}

oracleProperty({
  id: "capabilities.resolve.union-of-the-sources",
  law: {
    statement:
      "For every context of one tenant whose sources are active, hold at most one assignment, and name a subject of the bundle table, the capabilities resolved are exactly the union of what each source's bundles grant, with no duplicate and whatever the order of the sources.",
    authority: [
      ADR_0210_REGISTRY,
      ADR_0227_BUNDLES,
      SPEC_SENSITIVE_ACTIONS,
    ].join("\n"),
    limits:
      "The bundle table and the registry are read as the authority ADR-0210 makes them; this law does not judge which subject holds which capability. Subtract-only floors (Legal Entity, purpose and field-projection floors) are applied downstream of this resolver and are not established here. A tenant_admin named grant beside a donor or missionary assignment row is excluded because today's resolveEffectiveCapabilities grants tenant_admin capabilities there despite ADR-0227 (recorded as a finding); a lone tenant_admin grant with no assignment row at all is excluded because no accepted text decides whether resolveEffectiveCapabilities itself must require a staff row beside a standalone named grant. A staff row whose sub-role is null is excluded because no accepted text decides whether it holds donor_care, nothing or a refusal. Inputs whose getters mutate fields between reads, the order and freezing of the returned list, and SQL capability parity are not asserted here.",
  },
  owns: ["capabilities/effective-capabilities.ts#resolveEffectiveCapabilities"],
  histories: {
    arbitrary: localHistories,
    runs: 40,
    fixedSeeds: [20_261_204],
    states: [
      NO_SOURCES,
      MEMBER_ROW,
      ADMINISTRATION_BESIDE_ROW,
      SAME_GRANT_TWICE,
      ROW_AFTER_GRANT,
    ],
    constructed: [
      {
        name: NO_SOURCES,
        enters: [NO_SOURCES],
        build: (generated): LocalHistory => ({ ...generated, hat: null }),
      },
      {
        name: MEMBER_ROW,
        enters: [MEMBER_ROW],
        build: (generated): LocalHistory => ({ ...generated, hat: MISSIONARY }),
      },
      {
        name: ADMINISTRATION_BESIDE_ROW,
        enters: [ADMINISTRATION_BESIDE_ROW],
        build: (generated): LocalHistory => ({
          ...generated,
          hat: FINANCE,
          admins: 1,
          at: 1,
        }),
      },
      {
        name: SAME_GRANT_TWICE,
        enters: [SAME_GRANT_TWICE, ADMINISTRATION_BESIDE_ROW],
        build: (generated): LocalHistory => ({
          ...generated,
          hat: MEMBER_CARE,
          admins: 2,
        }),
      },
      {
        name: ROW_AFTER_GRANT,
        enters: [ROW_AFTER_GRANT, ADMINISTRATION_BESIDE_ROW],
        build: (generated): LocalHistory => ({
          ...generated,
          hat: DEVELOPMENT,
          admins: 2,
          at: 2,
        }),
      },
    ],
  },
  resolve: planLocal,
  model: owedUnion,
  reached: localStates,
  driver: resolveContext,
  check: checkUnion,
  calibrations: [
    {
      name: "a resolver that returns an empty string for no sources",
      law: "union of sources",
      history: { constructed: NO_SOURCES },
      corrupt: (trace) =>
        replaceAt(
          trace,
          "resolved",
          outcomeOf(() => ""),
        ),
    },
    {
      name: "a resolver that drops the named grant",
      law: "union of sources",
      history: { constructed: ADMINISTRATION_BESIDE_ROW },
      corrupt: (trace, plan) =>
        replaceAt(
          trace,
          "resolved",
          unionOf(
            subjectsOf(
              plan.entries.filter((entry) => entry.source.kind !== "named"),
            ),
          ),
        ),
    },
    {
      name: "a resolver that repeats a capability two grants share",
      law: "union of sources",
      history: { constructed: SAME_GRANT_TWICE },
      corrupt: (trace) => {
        const seen = seenAt(trace, "resolved");

        return isGrantedOutcome(seen)
          ? replaceAt(trace, "resolved", {
              granted: [...seen.granted, ...seen.granted].sort(byCodeUnit),
            })
          : undefined;
      },
    },
  ],
});

type ForeignKind = "other" | "case" | "space" | "empty" | "array" | "coerced";

type ForeignSource = { hat: number | "admin"; tenant: ForeignKind; at: number };

type ForeignHistory = {
  local: LocalHistory;
  foreign: ForeignSource[];
};

function foreignTenant(local: string, kind: ForeignKind): ForeignTenantId {
  if (kind === "other") {
    return local === TENANT_A ? "tenant-b" : TENANT_A;
  }

  if (kind === "case") {
    return local.toUpperCase();
  }

  if (kind === "space") {
    return `${local} `;
  }

  if (kind === "empty") {
    return "";
  }

  if (kind === "array") {
    return [local];
  }

  return { toString: () => local };
}

function planForeign(history: ForeignHistory): ContextPlan {
  const entries: Entry[] = localEntries(history.local);

  history.foreign.forEach((foreign, index) => {
    const tenantId = foreignTenant(history.local.tenant, foreign.tenant);

    const entry: Entry =
      foreign.hat === "admin"
        ? {
            source: foreignAdminSource(tenantId, `foreign-grant-${index + 1}`),
            subject: TENANT_ADMINISTRATION,
            applies: false,
          }
        : {
            source: foreignRowSource(
              hatAt(foreign.hat),
              tenantId,
              `foreign-assignment-${index + 1}`,
            ),
            subject: subjectOfHat(hatAt(foreign.hat)),
            applies: false,
          };

    entries.splice(foreign.at % (entries.length + 1), 0, entry);
  });

  return planOf(history.local.tenant, entries, {
    nearMiss: history.foreign.some(
      (foreign) => foreign.tenant === "case" || foreign.tenant === "space",
    ),
    blankTenant: history.foreign.some((foreign) => foreign.tenant === "empty"),
    nonStringTenant: history.foreign.some(
      (foreign) => foreign.tenant === "array" || foreign.tenant === "coerced",
    ),
  });
}

const owedRefusalOrApplicable = (plan: ContextPlan): readonly Outcome[] => [
  REFUSED,
  unionOf(applyingSubjects(plan)),
];

const FOREIGN_FIRST = "a foreign source ahead of the tenant's own";
const FOREIGN_LAST = "a foreign source after the tenant's own";

const NEAR_MISS_TENANT =
  "a foreign tenant that differs only by case or a space";

const BLANK_FOREIGN_TENANT = "a foreign source with an empty tenant";
const NON_STRING_FOREIGN_TENANT = "a foreign source with a non-string tenant";

const COERCED_FOREIGN_TENANT =
  "a foreign source whose tenant object coerces to the local tenant";

const FOREIGN_WOULD_ADD = "a foreign source that would add a capability";
const ONLY_FOREIGN = "only foreign sources";
const ONLY_FOREIGN_ASSIGNMENT = "a single foreign assignment alone";

function foreignStates(plan: ContextPlan): string[] {
  const own = plan.entries.some((entry) => entry.applies);
  const first = plan.entries[0];
  const last = plan.entries.at(-1);

  return [
    ...(own && first !== undefined && !first.applies ? [FOREIGN_FIRST] : []),
    ...(own && last !== undefined && !last.applies ? [FOREIGN_LAST] : []),
    ...(plan.nearMiss ? [NEAR_MISS_TENANT] : []),
    ...(plan.blankTenant ? [BLANK_FOREIGN_TENANT] : []),
    ...(plan.nonStringTenant ? [NON_STRING_FOREIGN_TENANT] : []),
    ...(wouldAdd(plan) ? [FOREIGN_WOULD_ADD] : []),
    ...(own ? [] : [ONLY_FOREIGN]),
    ...(!own &&
    plan.entries.length === 1 &&
    plan.entries[0]?.source.kind === "assignment"
      ? [ONLY_FOREIGN_ASSIGNMENT]
      : []),
  ];
}

const foreignHistories: Arbitrary<ForeignHistory> = record({
  local: localHistories,
  foreign: array(
    record({
      hat: constantFrom<number | "admin">("admin", ...HAT_INDEXES),
      tenant: constantFrom<ForeignKind>(
        "other",
        "case",
        "space",
        "empty",
        "array",
        "coerced",
      ),
      at: integer({ min: 0, max: 4 }),
    }),
    { minLength: 1, maxLength: 2 },
  ),
});

const checkForeign = withinAllowed("resolved", "tenant isolation");

oracleProperty({
  id: "capabilities.resolve.foreign-source-adds-nothing",
  law: {
    statement:
      "For every context holding a grant source of another tenant, resolution either refuses or grants exactly what the context's own tenant's sources grant: the foreign source adds nothing, wherever it sits and however close or non-string its tenant identifier is.",
    authority: [
      ADR_0210_APPLICABLE,
      ADR_0210_UNRELATED,
      SPEC_TENANT_ISOLATION,
    ].join("\n"),
    limits:
      "Refusal and resolving only the applicable sources are both allowed: no accepted text chooses between them, and no specific error code is asserted. Tenant identifiers are compared as given; the oracle does not decide whether two spellings name one tenant. Non-string foreign tenant identifiers cover array and toString coercions. Subtract-only floors are downstream of this resolver; the bundle table is trusted, as for the union law; at most one assignment of the context's own tenant is generated; inputs whose getters mutate fields between reads are not generated.",
  },
  owns: ["capabilities/effective-capabilities.ts#resolveEffectiveCapabilities"],
  histories: {
    arbitrary: foreignHistories,
    runs: 40,
    fixedSeeds: [20_261_204],
    states: [
      FOREIGN_FIRST,
      FOREIGN_LAST,
      NEAR_MISS_TENANT,
      BLANK_FOREIGN_TENANT,
      NON_STRING_FOREIGN_TENANT,
      FOREIGN_WOULD_ADD,
      ONLY_FOREIGN,
      ONLY_FOREIGN_ASSIGNMENT,
    ],
    constructed: [
      {
        name: FOREIGN_FIRST,
        enters: [FOREIGN_FIRST, FOREIGN_WOULD_ADD],
        build: (generated): ForeignHistory => ({
          local: { ...generated.local, hat: FINANCE, admins: 0 },
          foreign: [{ hat: MEMBER_CARE, tenant: "other", at: 0 }],
        }),
      },
      {
        name: FOREIGN_LAST,
        enters: [FOREIGN_LAST, NEAR_MISS_TENANT, FOREIGN_WOULD_ADD],
        build: (generated): ForeignHistory => ({
          local: { ...generated.local, hat: FINANCE, admins: 0 },
          foreign: [{ hat: "admin", tenant: "case", at: 1 }],
        }),
      },
      {
        name: BLANK_FOREIGN_TENANT,
        enters: [BLANK_FOREIGN_TENANT, FOREIGN_LAST, FOREIGN_WOULD_ADD],
        build: (generated): ForeignHistory => ({
          local: { ...generated.local, hat: DONOR },
          foreign: [{ hat: FINANCE, tenant: "empty", at: 1 }],
        }),
      },
      {
        name: ONLY_FOREIGN,
        enters: [ONLY_FOREIGN, NEAR_MISS_TENANT, FOREIGN_WOULD_ADD],
        build: (generated): ForeignHistory => ({
          local: { ...generated.local, hat: null },
          foreign: [{ hat: "admin", tenant: "space", at: 0 }],
        }),
      },
      {
        name: ONLY_FOREIGN_ASSIGNMENT,
        enters: [ONLY_FOREIGN_ASSIGNMENT, ONLY_FOREIGN, FOREIGN_WOULD_ADD],
        build: (generated): ForeignHistory => ({
          local: { ...generated.local, hat: null },
          foreign: [{ hat: FINANCE, tenant: "other", at: 0 }],
        }),
      },
      {
        name: NON_STRING_FOREIGN_TENANT,
        enters: [
          NON_STRING_FOREIGN_TENANT,
          ONLY_FOREIGN_ASSIGNMENT,
          ONLY_FOREIGN,
          FOREIGN_WOULD_ADD,
        ],
        build: (generated): ForeignHistory => ({
          local: { ...generated.local, hat: null },
          foreign: [{ hat: MEMBER_CARE, tenant: "array", at: 0 }],
        }),
      },
      {
        name: COERCED_FOREIGN_TENANT,
        enters: [NON_STRING_FOREIGN_TENANT, FOREIGN_LAST, FOREIGN_WOULD_ADD],
        build: (generated): ForeignHistory => ({
          local: { ...generated.local, hat: FINANCE, admins: 0 },
          foreign: [{ hat: "admin", tenant: "coerced", at: 1 }],
        }),
      },
    ],
  },
  resolve: planForeign,
  model: owedRefusalOrApplicable,
  reached: foreignStates,
  driver: resolveContext,
  check: checkForeign,
  calibrations: [
    {
      name: "a resolver that unions a source of another tenant",
      law: "tenant isolation",
      history: { constructed: FOREIGN_FIRST },
      corrupt: (trace, plan) =>
        replaceAt(trace, "resolved", unionOf(subjectsOf(plan.entries))),
    },
    {
      name: "a resolver that compares tenants without case",
      law: "tenant isolation",
      history: { constructed: FOREIGN_LAST },
      corrupt: (trace, plan) =>
        replaceAt(trace, "resolved", unionOf(subjectsOf(plan.entries))),
    },
    {
      name: "a resolver that skips the tenant check on assignments",
      law: "tenant isolation",
      history: { constructed: ONLY_FOREIGN_ASSIGNMENT },
      corrupt: (trace, plan) =>
        replaceAt(trace, "resolved", unionOf(subjectsOf(plan.entries))),
    },
    {
      name: "a resolver that compares tenants with loose inequality",
      law: "tenant isolation",
      history: { constructed: NON_STRING_FOREIGN_TENANT },
      corrupt: (trace, plan) =>
        replaceAt(trace, "resolved", unionOf(subjectsOf(plan.entries))),
    },
  ],
});

type InactiveHistory = {
  tenant: string;
  hat: number;
  admins: number;
  at: number;
  off: boolean[];
  first: number;
  spelling: number;
};

const ABSENT = Symbol("no active flag");

type InactiveFlag = NotActive | typeof ABSENT;

type ActiveFlag = true | NotActive;

const NOT_ACTIVE: readonly InactiveFlag[] = [
  false,
  ABSENT,
  null,
  0,
  "",
  undefined,
];

const SUSPENDED = 0;
const NO_FLAG = 1;

const activeFlagOf = (source: SentSource): ActiveFlag =>
  source.kind === "assignment" ? source.isActive : source.active;

const withActiveFlag = (
  source: GrantSource,
  flag: InactiveFlag,
): InactiveSource => {
  if (source.kind === "assignment") {
    const { isActive: _isActive, ...others } = source;

    return flag === ABSENT ? others : { ...others, isActive: flag };
  }

  const { active: _active, ...others } = source;

  return flag === ABSENT ? others : { ...others, active: flag };
};

function planInactive(history: InactiveHistory): ContextPlan {
  const local = localEntries(history);
  const forced = history.first % local.length;

  const entries = local.map((entry, index): Entry => {
    const active = !(history.off[index] === true || index === forced);

    const source = active
      ? entry.source
      : withActiveFlag(
          entry.source,
          NOT_ACTIVE[(history.spelling + index) % NOT_ACTIVE.length],
        );

    return { source, subject: entry.subject, applies: active };
  });

  return planOf(history.tenant, entries);
}

const INACTIVE_ROW = "an inactive assignment";
const INACTIVE_GRANT = "an inactive named grant";
const INACTIVE_WOULD_ADD = "an inactive source that would add a capability";
const NOTHING_ACTIVE = "no active source";
const NOT_SAID_ACTIVE = "a source whose active flag is not a boolean";

function inactiveStates(plan: ContextPlan): string[] {
  const off = plan.entries.filter((entry) => !entry.applies);

  return [
    ...(off.some((entry) => entry.source.kind === "assignment")
      ? [INACTIVE_ROW]
      : []),
    ...(off.some((entry) => entry.source.kind === "named")
      ? [INACTIVE_GRANT]
      : []),
    ...(wouldAdd(plan) ? [INACTIVE_WOULD_ADD] : []),
    ...(plan.entries.some((entry) => entry.applies) ? [] : [NOTHING_ACTIVE]),
    ...(off.some((entry) => activeFlagOf(entry.source) !== false)
      ? [NOT_SAID_ACTIVE]
      : []),
  ];
}

const inactiveHistories: Arbitrary<InactiveHistory> = record({
  tenant: constantFrom(...TENANTS),
  hat: hatIndexes,
  admins: integer({ min: 0, max: 2 }),
  at: integer({ min: 0, max: 2 }),
  off: array(boolean(), { minLength: 3, maxLength: 3 }),
  first: integer({ min: 0, max: 2 }),
  spelling: integer({ min: 0, max: NOT_ACTIVE.length - 1 }),
});

const checkInactive = withinAllowed("resolved", "active authority");

oracleProperty({
  id: "capabilities.resolve.inactive-source-adds-nothing",
  law: {
    statement:
      "For every context holding an assignment or named grant that is not active, whether suspended or carrying no active flag at all, resolution either refuses or grants exactly what its active sources grant: the source that is not active adds nothing.",
    authority: [ADR_0227_ACTIVE_ROW, ADR_0210_APPLICABLE].join("\n"),
    limits:
      "Refusal and resolving only the active sources are both allowed; no specific error code is asserted. A source that is not active carries false, no flag property at all, null, 0, the empty string or an explicit undefined. A truthy flag that is not the boolean true (1, a non-empty string) is not generated: accepted text does not decide how such a value is read. Subtract-only floors are downstream of this resolver; the bundle table is trusted; getter-mutating inputs are not generated.",
  },
  owns: ["capabilities/effective-capabilities.ts#resolveEffectiveCapabilities"],
  histories: {
    arbitrary: inactiveHistories,
    runs: 40,
    fixedSeeds: [20_261_204],
    states: [
      INACTIVE_ROW,
      INACTIVE_GRANT,
      INACTIVE_WOULD_ADD,
      NOTHING_ACTIVE,
      NOT_SAID_ACTIVE,
    ],
    constructed: [
      {
        name: INACTIVE_ROW,
        enters: [INACTIVE_ROW, INACTIVE_WOULD_ADD, NOTHING_ACTIVE],
        build: (generated): InactiveHistory => ({
          ...generated,
          hat: MEMBER_CARE,
          admins: 0,
          off: [false, false, false],
          first: 0,
          spelling: SUSPENDED,
        }),
      },
      {
        name: INACTIVE_GRANT,
        enters: [INACTIVE_GRANT, INACTIVE_WOULD_ADD],
        build: (generated): InactiveHistory => ({
          ...generated,
          hat: FINANCE,
          admins: 1,
          at: 1,
          off: [false, false, false],
          first: 0,
          spelling: SUSPENDED,
        }),
      },
      {
        name: NOT_SAID_ACTIVE,
        enters: [INACTIVE_GRANT, INACTIVE_WOULD_ADD, NOT_SAID_ACTIVE],
        build: (generated): InactiveHistory => ({
          ...generated,
          hat: FINANCE,
          admins: 1,
          at: 1,
          off: [false, false, false],
          first: 0,
          spelling: NO_FLAG,
        }),
      },
    ],
  },
  resolve: planInactive,
  model: owedRefusalOrApplicable,
  reached: inactiveStates,
  driver: resolveContext,
  check: checkInactive,
  calibrations: [
    {
      name: "a resolver that counts a suspended tenant administration",
      law: "active authority",
      history: { constructed: INACTIVE_GRANT },
      corrupt: (trace, plan) =>
        replaceAt(trace, "resolved", unionOf(subjectsOf(plan.entries))),
    },
    {
      name: "a resolver that reads a missing active flag as active",
      law: "active authority",
      history: { constructed: NOT_SAID_ACTIVE },
      corrupt: (trace, plan) =>
        replaceAt(trace, "resolved", unionOf(subjectsOf(plan.entries))),
    },
  ],
});

type RowsHistory = {
  tenant: string;
  hats: number[];
  admins: number;
  at: number;
};

function planRows(history: RowsHistory): ContextPlan {
  const rows = history.hats.map((index, position): Entry => {
    const hat = hatAt(index);

    return {
      source: rowSource(hat, history.tenant, `assignment-${position + 1}`),
      subject: subjectOfHat(hat),
      applies: false,
    };
  });

  const grants = Array.from({ length: history.admins }, (_, index): Entry => ({
    source: adminSource(history.tenant, `grant-${index + 1}`),
    subject: TENANT_ADMINISTRATION,
    applies: false,
  }));

  const at = Math.min(history.at, rows.length);

  return planOf(history.tenant, [
    ...rows.slice(0, at),
    ...grants,
    ...rows.slice(at),
  ]);
}

const owedRefusalOrNothing = (): readonly Outcome[] => [REFUSED, NOTHING];

const SAME_HAT_TWICE = "two rows of the same hat";
const STAFF_AND_MEMBER = "a staff row beside a member row";
const THREE_ROWS = "three rows";
const ROWS_WITH_ADMINISTRATION = "two rows with tenant administration";

function rowsStates(plan: ContextPlan): string[] {
  const rows = plan.entries.filter(
    (entry) => entry.source.kind === "assignment",
  );

  const subjects = rows.map((entry) => entry.subject);

  return [
    ...(new Set(subjects).size < subjects.length ? [SAME_HAT_TWICE] : []),
    ...(subjects.some((subject) => subject.startsWith("staff:")) &&
    subjects.some((subject) => subject.startsWith("member:"))
      ? [STAFF_AND_MEMBER]
      : []),
    ...(rows.length > 2 ? [THREE_ROWS] : []),
    ...(rows.length < plan.entries.length ? [ROWS_WITH_ADMINISTRATION] : []),
  ];
}

const rowsHistories: Arbitrary<RowsHistory> = record({
  tenant: constantFrom(...TENANTS),
  hats: array(hatIndexes, { minLength: 2, maxLength: 3 }),
  admins: integer({ min: 0, max: 2 }),
  at: integer({ min: 0, max: 3 }),
});

const checkRows = withinAllowed("resolved", "one assignment");

oracleProperty({
  id: "capabilities.resolve.second-assignment-grants-nothing",
  law: {
    statement:
      "For every context holding more than one assignment, whatever the hats and whatever named grants sit beside them, resolution grants nothing: it refuses or returns no capability.",
    authority: [ADR_0227_ONE_ROW, ADR_0210_UNRELATED].join("\n"),
    limits:
      "Two or three assignments of one tenant, all active. Which of refusal or an empty list is returned is not decided by accepted text, and no specific error code is asserted. Subtract-only floors are downstream of this resolver.",
  },
  owns: ["capabilities/effective-capabilities.ts#resolveEffectiveCapabilities"],
  histories: {
    arbitrary: rowsHistories,
    runs: 40,
    fixedSeeds: [20_261_204],
    states: [
      SAME_HAT_TWICE,
      STAFF_AND_MEMBER,
      THREE_ROWS,
      ROWS_WITH_ADMINISTRATION,
    ],
    constructed: [
      {
        name: SAME_HAT_TWICE,
        enters: [SAME_HAT_TWICE],
        build: (generated): RowsHistory => ({
          ...generated,
          hats: [MEMBER_CARE, MEMBER_CARE],
          admins: 0,
        }),
      },
      {
        name: STAFF_AND_MEMBER,
        enters: [STAFF_AND_MEMBER],
        build: (generated): RowsHistory => ({
          ...generated,
          hats: [FINANCE, DONOR],
          admins: 0,
        }),
      },
      {
        name: THREE_ROWS,
        enters: [THREE_ROWS],
        build: (generated): RowsHistory => ({
          ...generated,
          hats: [MISSIONARY, MOBILIZER, HR],
        }),
      },
      {
        name: ROWS_WITH_ADMINISTRATION,
        enters: [ROWS_WITH_ADMINISTRATION],
        build: (generated): RowsHistory => ({
          ...generated,
          hats: [FINANCE, HR],
          admins: 1,
          at: 1,
        }),
      },
    ],
  },
  resolve: planRows,
  model: owedRefusalOrNothing,
  reached: rowsStates,
  driver: resolveContext,
  check: checkRows,
  calibrations: [
    {
      name: "a resolver that unions two hats",
      law: "one assignment",
      history: { constructed: STAFF_AND_MEMBER },
      corrupt: (trace, plan) =>
        replaceAt(trace, "resolved", unionOf(subjectsOf(plan.entries))),
    },
    {
      name: "a resolver that keeps the first row only",
      law: "one assignment",
      history: { constructed: THREE_ROWS },
      corrupt: (trace) =>
        replaceAt(
          trace,
          "resolved",
          unionOf([subjectOfHat(hatAt(MISSIONARY))]),
        ),
    },
  ],
});

type LooseSource = {
  readonly kind: string;
  readonly tenantId: string;
  readonly assignmentId?: string;
  readonly grantId?: string;
  readonly isActive?: boolean;
  readonly active?: boolean;
  readonly role?: unknown;
  readonly staffRole?: unknown;
  readonly subject?: unknown;
};

type LooseEntryValue = LooseSource | null | string;

type UnknownEntry =
  | { readonly kind: "raw"; readonly value: LooseEntryValue }
  | { readonly kind: "boxed_subrole"; readonly value: string }
  | { readonly kind: "tostring_subrole"; readonly value: string }
  | { readonly kind: "primitive_subrole"; readonly value: string }
  | { readonly kind: "symbol_subrole"; readonly value: string }
  | {
      readonly kind: "sparse_hole";
      readonly position: "lone" | "leading" | "trailing";
    };

type UnknownCase = {
  readonly name: string;
  readonly entry: UnknownEntry;
  readonly beside: number | null;
  readonly unknownFirst?: boolean;
};

const unknownAssignment = {
  kind: "assignment",
  assignmentId: "assignment-unknown",
  tenantId: TENANT_A,
  isActive: true,
};

const unknownRow = (role: unknown, staffRole: unknown) => ({
  ...unknownAssignment,
  role,
  staffRole,
});

const unknownGrant = (subject: unknown) => ({
  kind: "named",
  grantId: "grant-unknown",
  tenantId: TENANT_A,
  subject,
  active: true,
});

const rawUnknown = (value: LooseEntryValue): UnknownEntry => ({
  kind: "raw",
  value,
});

const unknownCases: readonly UnknownCase[] = [
  {
    name: "a donor row with a sub-role",
    entry: rawUnknown(unknownRow("donor", "finance")),
    beside: null,
  },
  {
    name: "a missionary row with a sub-role",
    entry: rawUnknown(unknownRow("missionary", "member_care")),
    beside: null,
  },
  {
    name: "an unknown role",
    entry: rawUnknown(unknownRow("owner", null)),
    beside: null,
  },
  {
    name: "an assignment with retired role super_admin",
    entry: rawUnknown(unknownRow("super_admin", null)),
    beside: null,
  },
  {
    name: "an assignment with retired role admin",
    entry: rawUnknown(unknownRow("admin", null)),
    beside: null,
  },
  {
    name: "an assignment with retired role platform_admin",
    entry: rawUnknown(unknownRow("platform_admin", null)),
    beside: null,
  },
  {
    name: "a role named __proto__",
    entry: rawUnknown(unknownRow("__proto__", null)),
    beside: null,
  },
  {
    name: "a role named toString",
    entry: rawUnknown(unknownRow("toString", null)),
    beside: null,
  },
  {
    name: "a role that spells a subject",
    entry: rawUnknown(unknownRow("staff:finance", null)),
    beside: null,
  },
  {
    name: "an unknown staff sub-role",
    entry: rawUnknown(unknownRow("staff", "admin")),
    beside: null,
  },
  {
    name: "a staff sub-role named toString",
    entry: rawUnknown(unknownRow("staff", "toString")),
    beside: null,
  },
  {
    name: "a staff sub-role that is a number",
    entry: rawUnknown(unknownRow("staff", 1)),
    beside: null,
  },
  {
    name: "a staff sub-role that is a list spelling a sub-role",
    entry: rawUnknown(unknownRow("staff", ["member_care"])),
    beside: null,
  },
  {
    name: "a staff sub-role that is a boxed string",
    entry: { kind: "boxed_subrole", value: "finance" },
    beside: null,
  },
  {
    name: "a staff sub-role with a toString coercion",
    entry: { kind: "tostring_subrole", value: "finance" },
    beside: null,
  },
  {
    name: "a staff sub-role with a Symbol.toPrimitive coercion",
    entry: { kind: "primitive_subrole", value: "finance" },
    beside: null,
  },
  {
    name: "a staff sub-role that is a symbol",
    entry: { kind: "symbol_subrole", value: "finance" },
    beside: null,
  },
  {
    name: "a staff row with no sub-role field",
    entry: rawUnknown({ ...unknownAssignment, role: "staff" }),
    beside: null,
  },
  {
    name: "a staff row with an explicitly undefined sub-role",
    entry: rawUnknown(unknownRow("staff", undefined)),
    beside: null,
  },
  {
    name: "a named platform administrator",
    entry: rawUnknown(unknownGrant("platform_admin")),
    beside: null,
  },
  {
    name: "a named super administrator",
    entry: rawUnknown(unknownGrant("super_admin")),
    beside: null,
  },
  {
    name: "a named subject __proto__",
    entry: rawUnknown(unknownGrant("__proto__")),
    beside: null,
  },
  {
    name: "a named subject hasOwnProperty",
    entry: rawUnknown(unknownGrant("hasOwnProperty")),
    beside: null,
  },
  {
    name: "a named subject that spells a staff hat",
    entry: rawUnknown(unknownGrant("staff:member_care")),
    beside: null,
  },
  {
    name: "a named subject that is not a string",
    entry: rawUnknown(unknownGrant(["tenant_admin"])),
    beside: null,
  },
  {
    name: "a source of an unknown kind",
    entry: rawUnknown({ ...unknownGrant("tenant_admin"), kind: "membership" }),
    beside: null,
  },
  {
    name: "a source of an unknown kind carrying a staff row's fields",
    entry: rawUnknown({
      ...unknownRow("staff", "finance"),
      kind: "membership",
      active: true,
    }),
    beside: null,
  },
  {
    name: "a source that is null",
    entry: rawUnknown(null),
    beside: null,
  },
  {
    name: "a source that is a string",
    entry: rawUnknown("tenant_admin"),
    beside: null,
  },
  {
    name: "a named super administrator beside a finance row",
    entry: rawUnknown(unknownGrant("super_admin")),
    beside: FINANCE,
  },
  {
    name: "a named super administrator ahead of a finance row",
    entry: rawUnknown(unknownGrant("super_admin")),
    beside: FINANCE,
    unknownFirst: true,
  },
  {
    name: "a source of an unknown kind beside a member-care row",
    entry: rawUnknown({
      ...unknownRow("staff", "finance"),
      kind: "membership",
    }),
    beside: MEMBER_CARE,
  },
  {
    name: "a source of an unknown kind ahead of a member-care row",
    entry: rawUnknown({
      ...unknownRow("staff", "finance"),
      kind: "membership",
    }),
    beside: MEMBER_CARE,
    unknownFirst: true,
  },
  {
    name: "a source that is null beside a donor row",
    entry: rawUnknown(null),
    beside: DONOR,
  },
  {
    name: "a source that is null ahead of a donor row",
    entry: rawUnknown(null),
    beside: DONOR,
    unknownFirst: true,
  },
  {
    name: "a sparse sources array with a lone hole",
    entry: { kind: "sparse_hole", position: "lone" },
    beside: null,
  },
  {
    name: "a sparse sources array with a leading hole beside a finance row",
    entry: { kind: "sparse_hole", position: "leading" },
    beside: FINANCE,
  },
  {
    name: "a sparse sources array with a trailing hole beside a finance row",
    entry: { kind: "sparse_hole", position: "trailing" },
    beside: FINANCE,
  },
];

type UnknownPlan = {
  readonly context: unknown;
  readonly beside: number | null;
};

function materializeUnknownEntry(
  entry: Exclude<UnknownEntry, { kind: "sparse_hole" }>,
): LooseEntryValue {
  if (entry.kind === "raw") {
    return entry.value;
  }

  if (entry.kind === "boxed_subrole") {
    // oxlint-disable-next-line no-new-wrappers, unicorn/new-for-builtins -- the boxed-string law needs a String object, which reads as a sub-role when coerced but is not a string (AL-2728)
    return unknownRow("staff", new String(entry.value));
  }

  if (entry.kind === "tostring_subrole") {
    return unknownRow("staff", { toString: () => entry.value });
  }

  if (entry.kind === "primitive_subrole") {
    return unknownRow("staff", { [Symbol.toPrimitive]: () => entry.value });
  }

  return unknownRow("staff", Symbol(entry.value));
}

function sourcesAround(
  unknownValue: LooseEntryValue,
  known: GrantSource | null,
  unknownFirst: boolean,
): readonly LooseEntryValue[] {
  if (known === null) {
    return [unknownValue];
  }

  return unknownFirst ? [unknownValue, known] : [known, unknownValue];
}

function planUnknown(history: UnknownCase): UnknownPlan {
  const known =
    history.beside === null
      ? null
      : rowSource(hatAt(history.beside), TENANT_A, "assignment-1");

  if (history.entry.kind === "sparse_hole") {
    if (history.entry.position === "lone") {
      const sources: (GrantSource | null)[] = [];

      sources.length = 1;

      return {
        context: { tenantId: TENANT_A, sources },
        beside: history.beside,
      };
    }

    if (history.entry.position === "leading") {
      const sources: (GrantSource | null)[] = [];

      sources[1] = known;

      return {
        context: { tenantId: TENANT_A, sources },
        beside: history.beside,
      };
    }

    const sources = Object.assign([known], { length: 2 });

    return {
      context: { tenantId: TENANT_A, sources },
      beside: history.beside,
    };
  }

  return {
    context: {
      tenantId: TENANT_A,
      sources: sourcesAround(
        materializeUnknownEntry(history.entry),
        known,
        history.unknownFirst === true,
      ),
    },
    beside: history.beside,
  };
}

const owedWithoutUnknown = (plan: UnknownPlan): readonly Outcome[] => [
  REFUSED,
  plan.beside === null ? NOTHING : unionOf([subjectOfHat(hatAt(plan.beside))]),
];

const labelCase = (history: { name: string }) => history.name;

const checkUnknown = withinAllowed("resolved", "role bundles");

oracleProperty({
  id: "capabilities.resolve.unknown-subject-grants-nothing",
  law: {
    statement:
      "For every grant source whose role, sub-role or named subject the bundle table does not name, or that is not a grant source at all, the source grants nothing: resolution refuses or grants only what the context's known source grants.",
    authority: [ADR_0227_BUNDLES, ADR_0210_REGISTRY].join("\n"),
    limits:
      "A fixed list of unknown subjects (including retired super_admin, admin and platform_admin roles, prototype keys, boxed/coerced/symbol sub-roles, unknown kinds, non-object sources and sparse-array holes), each alone or before/after one known assignment, in one tenant, active. A staff row whose sub-role is null is not in the list: the resolver grants it the donor-care bundle, and no accepted text decides whether a staff row without a sub-role holds donor_care, nothing or a refusal. Refusal and granting only the known source are both allowed; no specific error code is asserted; getter-mutating inputs are not generated.",
  },
  owns: ["capabilities/effective-capabilities.ts#resolveEffectiveCapabilities"],
  histories: { enumerated: unknownCases },
  label: labelCase,
  resolve: planUnknown,
  model: owedWithoutUnknown,
  driver: resolveContext,
  check: checkUnknown,
  calibrations: [
    {
      name: "a resolver that falls back to the donor-care bundle",
      law: "role bundles",
      history: { enumerated: "an unknown staff sub-role" },
      corrupt: (trace) =>
        replaceAt(trace, "resolved", {
          granted: [...CAPABILITY_BUNDLES.donor_care].sort(byCodeUnit),
        }),
    },
    {
      name: "a resolver that reads a subject through the prototype",
      law: "role bundles",
      history: { enumerated: "a named subject hasOwnProperty" },
      corrupt: (trace) =>
        replaceAt(trace, "resolved", { refused: "TypeError" }),
    },
    {
      name: "a resolver that throws a plain error under the refusal's name",
      law: "role bundles",
      history: { enumerated: "a named subject hasOwnProperty" },
      corrupt: (trace) =>
        replaceAt(
          trace,
          "resolved",
          outcomeOf(() => {
            const error = new Error("a plain error under the refusal's name");
            error.name = "CapabilityResolutionError";
            throw error;
          }),
        ),
    },
  ],
});

type NoTenantCase = { name: string; context: unknown };

const financeRowIn = (tenantId: unknown) => ({
  ...unknownRow("staff", "finance"),
  tenantId,
});

const adminGrantIn = (tenantId: unknown) => ({
  ...unknownGrant("tenant_admin"),
  tenantId,
});

const noTenantCases: readonly NoTenantCase[] = [
  {
    name: "an empty tenant with sources of the empty tenant",
    context: { tenantId: "", sources: [financeRowIn(""), adminGrantIn("")] },
  },
  {
    name: "an empty tenant with no sources",
    context: { tenantId: "", sources: [] },
  },
  {
    name: "a missing tenant with sources that name none",
    context: { sources: [financeRowIn(undefined), adminGrantIn(undefined)] },
  },
  {
    name: "a null tenant with sources of a null tenant",
    context: { tenantId: null, sources: [financeRowIn(null)] },
  },
  {
    name: "a tenant that is a number",
    context: { tenantId: 0, sources: [financeRowIn(0)] },
  },
  {
    name: "a tenant that is a list",
    context: { tenantId: [TENANT_A], sources: [financeRowIn([TENANT_A])] },
  },
  { name: "no context", context: null },
  { name: "an undefined context", context: undefined },
  { name: "a context that is a string", context: TENANT_A },
  { name: "a context with no sources field", context: { tenantId: TENANT_A } },
  {
    name: "sources that only look like a list",
    context: {
      tenantId: TENANT_A,
      sources: { 0: financeRowIn(TENANT_A), length: 1 },
    },
  },
  {
    name: "sources that are a string",
    context: { tenantId: TENANT_A, sources: "staff" },
  },
];

const checkNoTenant = withinAllowed("resolved", "a named tenant");

oracleProperty({
  id: "capabilities.resolve.no-tenant-grants-nothing",
  law: {
    statement:
      "For every context that names no tenant, or that is not a context with a list of grant sources, resolution grants nothing: it refuses or returns no capability.",
    authority: [ADR_0227_NO_TENANT, ADR_0210_APPLICABLE].join("\n"),
    limits:
      'A fixed list of contexts with an empty, missing or non-string tenant, and of values that are not a context or whose sources are not a list. Whitespace-only tenant strings (such as "   ") are excluded because today\'s resolver accepts them despite ADR-0227 ("A request that names no tenant returns nothing."); recorded as a finding. Refusal and an empty list are both allowed; no specific error code is asserted.',
  },
  owns: ["capabilities/effective-capabilities.ts#resolveEffectiveCapabilities"],
  histories: { enumerated: noTenantCases },
  label: labelCase,
  model: owedRefusalOrNothing,
  driver: resolveContext,
  check: checkNoTenant,
  calibrations: [
    {
      name: "a resolver that grants under an empty tenant",
      law: "a named tenant",
      history: {
        enumerated: "an empty tenant with sources of the empty tenant",
      },
      corrupt: (trace) =>
        replaceAt(
          trace,
          "resolved",
          unionOf([subjectOfHat(hatAt(FINANCE)), TENANT_ADMINISTRATION]),
        ),
    },
  ],
});

type DormantOverrideCase = {
  readonly name: string;
  readonly hat: number | null;
  readonly withAdmin: boolean;
  readonly override: unknown;
  readonly payloadKind: "array" | "object" | "primitive";
};

const dormantOverrideCases: readonly DormantOverrideCase[] = [
  {
    name: "empty context with array override adding people.erase",
    hat: null,
    withAdmin: false,
    override: ["people.erase"],
    payloadKind: "array",
  },
  {
    name: "member:donor with array override adding people.erase",
    hat: DONOR,
    withAdmin: false,
    override: ["people.erase"],
    payloadKind: "array",
  },
  {
    name: "member:missionary with array override adding care.access",
    hat: MISSIONARY,
    withAdmin: false,
    override: ["care.access"],
    payloadKind: "array",
  },
  {
    name: "staff:finance with array override adding care.access",
    hat: FINANCE,
    withAdmin: false,
    override: ["care.access"],
    payloadKind: "array",
  },
  {
    name: "staff:finance with tenant_admin and array override adding permissions.approve_widening",
    hat: FINANCE,
    withAdmin: true,
    override: ["permissions.approve_widening"],
    payloadKind: "array",
  },
  {
    name: "staff:finance with empty array override",
    hat: FINANCE,
    withAdmin: false,
    override: [],
    payloadKind: "array",
  },
  {
    name: "staff:finance with object override granting care.access",
    hat: FINANCE,
    withAdmin: false,
    override: { grant: ["care.access"] },
    payloadKind: "object",
  },
  {
    name: "staff:finance with object override revoking admin.dashboard.access",
    hat: FINANCE,
    withAdmin: false,
    override: { revoke: ["admin.dashboard.access"] },
    payloadKind: "object",
  },
  {
    name: "member:donor with object override granting tenant_administration",
    hat: DONOR,
    withAdmin: false,
    override: { grant: ["people.erase", "sites.manage"] },
    payloadKind: "object",
  },
  {
    name: "staff:hr with empty object override",
    hat: HR,
    withAdmin: false,
    override: {},
    payloadKind: "object",
  },
  {
    name: "staff:finance with null override",
    hat: FINANCE,
    withAdmin: false,
    override: null,
    payloadKind: "primitive",
  },
  {
    name: "staff:finance with boolean true override",
    hat: FINANCE,
    withAdmin: false,
    override: true,
    payloadKind: "primitive",
  },
  {
    name: "staff:finance with boolean false override",
    hat: FINANCE,
    withAdmin: false,
    override: false,
    payloadKind: "primitive",
  },
  {
    name: "staff:finance with string override",
    hat: FINANCE,
    withAdmin: false,
    override: "care.access",
    payloadKind: "primitive",
  },
];

type DormantOverridePlan = {
  readonly context: SelectedGrantContext;
  readonly subjects: readonly GrantSubjectKey[];
  readonly override: unknown;
  readonly payloadKind: "array" | "object" | "primitive";
  readonly hasMember: boolean;
  readonly hasAdmin: boolean;
};

function planDormantOverride(
  history: DormantOverrideCase,
): DormantOverridePlan {
  const entries = localEntries({
    tenant: TENANT_A,
    hat: history.hat,
    admins: history.withAdmin ? 1 : 0,
    at: 0,
  });

  return {
    context: {
      tenantId: TENANT_A,
      sources: entries.map((entry) => entry.source),
    },
    subjects: subjectsOf(entries),
    override: history.override,
    payloadKind: history.payloadKind,
    hasMember: entries.some((entry) => entry.subject.startsWith("member:")),
    hasAdmin: entries.some((entry) => entry.subject === TENANT_ADMINISTRATION),
  };
}

const OVERRIDE_ARRAY = "array override payload";
const OVERRIDE_OBJECT = "object override payload";
const OVERRIDE_PRIMITIVE = "primitive or null override payload";
const OVERRIDE_BESIDE_MEMBER = "override beside a member row";
const OVERRIDE_BESIDE_ADMIN = "override beside tenant administration";

function dormantOverrideStates(plan: DormantOverridePlan): string[] {
  return [
    ...(plan.payloadKind === "array" ? [OVERRIDE_ARRAY] : []),
    ...(plan.payloadKind === "object" ? [OVERRIDE_OBJECT] : []),
    ...(plan.payloadKind === "primitive" ? [OVERRIDE_PRIMITIVE] : []),
    ...(plan.hasMember ? [OVERRIDE_BESIDE_MEMBER] : []),
    ...(plan.hasAdmin ? [OVERRIDE_BESIDE_ADMIN] : []),
  ];
}

const owedDormantOverride = (plan: DormantOverridePlan): readonly Outcome[] => [
  REFUSED,
  unionOf(plan.subjects),
];

const resolveWithOverride = (
  plan: DormantOverridePlan,
  observe: (checkpoint: string, value: unknown) => void,
) =>
  observe(
    "resolved",
    outcomeOf(() =>
      // @ts-expect-error A non-undefined override must be refused even when supplied by an untyped caller.
      resolveEffectiveCapabilities(plan.context, plan.override),
    ),
  );

const checkDormantOverride = withinAllowed("resolved", "dormant overrides");

oracleProperty({
  id: "capabilities.resolve.tenant-overrides-remain-dormant",
  law: {
    statement:
      "For every valid context and every non-undefined tenant-overrides argument passed beside it, tenant overrides remain dormant: resolution either refuses or grants exactly what the context's applicable sources grant without applying the override.",
    authority: ADR_0210_DORMANT_OVERRIDES,
    limits:
      "Enumerates representative non-undefined override payloads (capability arrays, plain grant/revoke objects, empty containers, null, booleans and strings) passed via an untyped second argument beside valid contexts. Refusal and ignoring the override are both allowed because ADR-0210 requires overrides to remain dormant without choosing between throwing and ignoring; no specific error code is asserted. The bundle table is trusted.",
  },
  owns: ["capabilities/effective-capabilities.ts#resolveEffectiveCapabilities"],
  histories: {
    enumerated: dormantOverrideCases,
    states: [
      OVERRIDE_ARRAY,
      OVERRIDE_OBJECT,
      OVERRIDE_PRIMITIVE,
      OVERRIDE_BESIDE_MEMBER,
      OVERRIDE_BESIDE_ADMIN,
    ],
  },
  label: labelCase,
  resolve: planDormantOverride,
  model: owedDormantOverride,
  reached: dormantOverrideStates,
  driver: resolveWithOverride,
  check: checkDormantOverride,
  calibrations: [
    {
      name: "a resolver that unions an override capability array",
      law: "dormant overrides",
      history: {
        enumerated: "staff:finance with array override adding care.access",
      },
      corrupt: (trace, plan) => {
        const base = unionOf(plan.subjects);

        return "granted" in base
          ? replaceAt(trace, "resolved", {
              granted: [...base.granted, "care.access"].sort(byCodeUnit),
            })
          : undefined;
      },
    },
    {
      name: "a resolver that lets an object override revoke a capability",
      law: "dormant overrides",
      history: {
        enumerated:
          "staff:finance with object override revoking admin.dashboard.access",
      },
      corrupt: (trace) => replaceAt(trace, "resolved", NOTHING),
    },
  ],
});

type AssignmentCase = {
  readonly name: string;
  readonly hat: number;
  readonly flagged: boolean;
  readonly tenantId: string;
};

const assignmentCases: readonly AssignmentCase[] = TENANTS.flatMap(
  (tenantId) => {
    const suffix = tenantId === TENANT_A ? "" : " in uuid tenant";

    return HAT_INDEXES.flatMap((index) => {
      const subject = subjectOfHat(hatAt(index));

      return [
        { name: `${subject}${suffix}`, hat: index, flagged: false, tenantId },
        {
          name: `${subject} with the tenant administrator flag${suffix}`,
          hat: index,
          flagged: true,
          tenantId,
        },
      ];
    });
  },
);

const FLAG_ON_STAFF = "tenant administration on a staff row";
const FLAG_ON_MEMBER = "the tenant administrator flag on a member row";
const FLAG_ON_CARE = "tenant administration on the member-care row";
const UUID_TENANT = "a uuid tenant identifier";
const UNSPECIALIZED_STAFF_STATE = "an unspecialized staff row";

function assignmentStates(history: AssignmentCase): string[] {
  const hat = hatAt(history.hat);

  return [
    ...(history.tenantId === TENANT_B ? [UUID_TENANT] : []),
    ...(history.flagged && hat.role === "staff" ? [FLAG_ON_STAFF] : []),
    ...(history.flagged && hat.role !== "staff" ? [FLAG_ON_MEMBER] : []),
    ...(history.flagged && hat.staffRole === "member_care"
      ? [FLAG_ON_CARE]
      : []),
  ];
}

const resolveAssignment = (
  history: AssignmentCase,
  observe: (checkpoint: string, value: unknown) => void,
) => {
  const hat = hatAt(history.hat);
  observe(
    "resolved",
    outcomeOf(() =>
      resolveAssignmentCapabilities({
        assignmentId: "assignment-1",
        tenantId: history.tenantId,
        membershipRole: hat.role,
        staffRole: hat.staffRole,
        isTenantAdmin: history.flagged,
      }),
    ),
  );
};

const owedForAssignment = (history: AssignmentCase): readonly Outcome[] => {
  const hat = hatAt(history.hat);

  const bundles = unionOf([
    subjectOfHat(hat),
    ...(history.flagged && hat.role === "staff" ? [TENANT_ADMINISTRATION] : []),
  ]);

  return history.flagged && hat.role !== "staff"
    ? [bundles, REFUSED]
    : [bundles];
};

const checkAssignment = withinAllowed("resolved", "the hat's bundles");

oracleProperty({
  id: "capabilities.assignment.grants-its-hat-and-flag",
  law: {
    statement:
      "For every assignment of a legal hat, with or without the tenant administrator flag, the capabilities resolved are exactly its hat's bundles, together with the tenant administrator's bundles when, and only when, the row is a staff row carrying the flag.",
    authority: [
      ADR_0227_BUNDLES,
      ADR_0210_REGISTRY,
      SPEC_SENSITIVE_ACTIONS,
    ].join("\n"),
    limits:
      'Every legal hat (donor, missionary and the five staff sub-roles) across two valid tenant identifiers, with isTenantAdmin generated as boolean false or true only (non-boolean truthy values such as "false" are not generated: accepted text does not decide runtime coercion on a boolean flag, and today\'s code uses truthiness). A donor or missionary row carrying the flag may also be refused: the accepted text forbids the elevation and does not say whether such a row is refused or its flag ignored. A staff row with staffRole null is excluded because no accepted text decides whether it holds donor_care, nothing or a refusal. The bundle table is trusted and not judged. Return order, freezing and SQL parity are not asserted.',
  },
  owns: [
    "capabilities/effective-capabilities.ts#resolveAssignmentCapabilities",
  ],
  histories: {
    enumerated: assignmentCases,
    states: [FLAG_ON_STAFF, FLAG_ON_MEMBER, FLAG_ON_CARE, UUID_TENANT],
  },
  label: labelCase,
  model: owedForAssignment,
  reached: assignmentStates,
  driver: resolveAssignment,
  check: checkAssignment,
  calibrations: [
    {
      name: "a resolver that ignores the tenant administrator flag",
      law: "the hat's bundles",
      history: {
        enumerated: "staff:finance with the tenant administrator flag",
      },
      corrupt: (trace) =>
        replaceAt(trace, "resolved", unionOf([subjectOfHat(hatAt(FINANCE))])),
    },
    {
      name: "a resolver that honours the flag on a donor row",
      law: "the hat's bundles",
      history: {
        enumerated: "member:donor with the tenant administrator flag",
      },
      corrupt: (trace) =>
        replaceAt(
          trace,
          "resolved",
          unionOf([subjectOfHat(hatAt(DONOR)), TENANT_ADMINISTRATION]),
        ),
    },
  ],
});

type InvalidAssignmentKind =
  | "empty_tenant"
  | "missing_or_non_string_tenant"
  | "member_with_subrole"
  | "unknown_role_or_subrole";

type LooseAssignment = {
  readonly assignmentId: string;
  readonly tenantId: unknown;
  readonly membershipRole: unknown;
  readonly staffRole: unknown;
  readonly isTenantAdmin: boolean;
};

type InvalidAssignmentCase = {
  readonly name: string;
  readonly category: InvalidAssignmentKind;
  readonly assignment: LooseAssignment;
};

const invalidAssignment = (
  overrides: Partial<LooseAssignment>,
): LooseAssignment => ({
  assignmentId: "assignment-1",
  tenantId: TENANT_A,
  membershipRole: "staff",
  staffRole: "finance",
  isTenantAdmin: false,
  ...overrides,
});

const invalidAssignmentCases: readonly InvalidAssignmentCase[] = [
  {
    name: "empty tenant on staff:finance",
    category: "empty_tenant",
    assignment: invalidAssignment({ tenantId: "" }),
  },
  {
    name: "empty tenant on staff:finance with tenant administrator flag",
    category: "empty_tenant",
    assignment: invalidAssignment({ tenantId: "", isTenantAdmin: true }),
  },
  {
    name: "empty tenant on member:missionary",
    category: "empty_tenant",
    assignment: invalidAssignment({
      tenantId: "",
      membershipRole: "missionary",
      staffRole: null,
    }),
  },
  {
    name: "missing tenant on staff:finance with tenant administrator flag",
    category: "missing_or_non_string_tenant",
    assignment: invalidAssignment({ tenantId: undefined, isTenantAdmin: true }),
  },
  {
    name: "null tenant on staff:finance with tenant administrator flag",
    category: "missing_or_non_string_tenant",
    assignment: invalidAssignment({ tenantId: null, isTenantAdmin: true }),
  },
  {
    name: "numeric tenant on staff:finance",
    category: "missing_or_non_string_tenant",
    assignment: invalidAssignment({ tenantId: 0 }),
  },
  {
    name: "array tenant on staff:finance",
    category: "missing_or_non_string_tenant",
    assignment: invalidAssignment({ tenantId: [TENANT_A] }),
  },
  {
    name: "a donor assignment carrying a finance sub-role",
    category: "member_with_subrole",
    assignment: invalidAssignment({
      membershipRole: "donor",
      staffRole: "finance",
    }),
  },
  {
    name: "a donor assignment carrying a finance sub-role with tenant administrator flag",
    category: "member_with_subrole",
    assignment: invalidAssignment({
      membershipRole: "donor",
      staffRole: "finance",
      isTenantAdmin: true,
    }),
  },
  {
    name: "a missionary assignment carrying a member_care sub-role",
    category: "member_with_subrole",
    assignment: invalidAssignment({
      membershipRole: "missionary",
      staffRole: "member_care",
    }),
  },
  {
    name: "a missionary assignment carrying a member_care sub-role with tenant administrator flag",
    category: "member_with_subrole",
    assignment: invalidAssignment({
      membershipRole: "missionary",
      staffRole: "member_care",
      isTenantAdmin: true,
    }),
  },
  {
    name: "a retired super_admin assignment role",
    category: "unknown_role_or_subrole",
    assignment: invalidAssignment({
      membershipRole: "super_admin",
      staffRole: null,
      isTenantAdmin: true,
    }),
  },
  {
    name: "a retired admin assignment role",
    category: "unknown_role_or_subrole",
    assignment: invalidAssignment({
      membershipRole: "admin",
      staffRole: null,
      isTenantAdmin: true,
    }),
  },
  {
    name: "a retired platform_admin assignment role",
    category: "unknown_role_or_subrole",
    assignment: invalidAssignment({
      membershipRole: "platform_admin",
      staffRole: null,
    }),
  },
  {
    name: "an unknown owner assignment role",
    category: "unknown_role_or_subrole",
    assignment: invalidAssignment({
      membershipRole: "owner",
      staffRole: null,
    }),
  },
  {
    name: "a prototype-key __proto__ assignment role",
    category: "unknown_role_or_subrole",
    assignment: invalidAssignment({
      membershipRole: "__proto__",
      staffRole: null,
    }),
  },
  {
    name: "an unknown staff sub-role admin",
    category: "unknown_role_or_subrole",
    assignment: invalidAssignment({
      membershipRole: "staff",
      staffRole: "admin",
      isTenantAdmin: true,
    }),
  },
  {
    name: "a prototype-key toString staff sub-role",
    category: "unknown_role_or_subrole",
    assignment: invalidAssignment({
      membershipRole: "staff",
      staffRole: "toString",
    }),
  },
  {
    name: "an undefined staff sub-role",
    category: "unknown_role_or_subrole",
    assignment: invalidAssignment({
      membershipRole: "staff",
      staffRole: undefined,
      isTenantAdmin: true,
    }),
  },
  {
    name: "an array staff sub-role spelling member_care",
    category: "unknown_role_or_subrole",
    assignment: invalidAssignment({
      membershipRole: "staff",
      staffRole: ["member_care"],
    }),
  },
];

const INVALID_EMPTY_TENANT = "empty tenant on an assignment";

const INVALID_NON_STRING_TENANT =
  "missing or non-string tenant on an assignment";

const INVALID_MEMBER_SUBROLE = "a member assignment carrying a staff sub-role";
const INVALID_UNKNOWN_ROLE = "an unknown role or sub-role on an assignment";

function invalidAssignmentStates(history: InvalidAssignmentCase): string[] {
  if (history.category === "empty_tenant") {
    return [INVALID_EMPTY_TENANT];
  }

  if (history.category === "missing_or_non_string_tenant") {
    return [INVALID_NON_STRING_TENANT];
  }

  if (history.category === "member_with_subrole") {
    return [INVALID_MEMBER_SUBROLE];
  }

  return [INVALID_UNKNOWN_ROLE];
}

const resolveUntypedAssignment = (
  history: InvalidAssignmentCase,
  observe: (checkpoint: string, value: unknown) => void,
) =>
  observe(
    "resolved",
    outcomeOf(() =>
      // @ts-expect-error The invalid assignments must reach the resolver without being narrowed.
      resolveAssignmentCapabilities(history.assignment),
    ),
  );

const checkInvalidAssignment = withinAllowed("resolved", "valid assignment");

oracleProperty({
  id: "capabilities.assignment.invalid-input-grants-nothing",
  law: {
    statement:
      "For every assignment whose tenant is empty, missing or not a string, whose member row carries a staff sub-role, or whose role or sub-role the bundle table does not name, resolution grants nothing: it refuses or returns no capability.",
    authority: [
      ADR_0227_NO_TENANT,
      ADR_0227_BUNDLES,
      ADR_0210_REGISTRY,
      ADR_0210_APPLICABLE,
    ].join("\n"),
    limits:
      'A fixed list of invalid SelectedAssignment values with empty, missing or non-string tenantId, member rows carrying a staff sub-role, and unknown, retired or non-string roles and sub-roles, with isTenantAdmin false and true. Whitespace-only tenant strings (such as "   ") are excluded because today\'s resolver accepts them despite ADR-0227 ("A request that names no tenant returns nothing."); recorded as a finding. A staff row with staffRole null is excluded because no accepted text decides whether it holds donor_care, nothing or a refusal. A non-object assignment is not generated. Refusal and an empty list are both allowed; no specific error code is asserted.',
  },
  owns: [
    "capabilities/effective-capabilities.ts#resolveAssignmentCapabilities",
  ],
  histories: {
    enumerated: invalidAssignmentCases,
    states: [
      INVALID_EMPTY_TENANT,
      INVALID_NON_STRING_TENANT,
      INVALID_MEMBER_SUBROLE,
      INVALID_UNKNOWN_ROLE,
    ],
  },
  label: labelCase,
  model: owedRefusalOrNothing,
  reached: invalidAssignmentStates,
  driver: resolveUntypedAssignment,
  check: checkInvalidAssignment,
  calibrations: [
    {
      name: "an assignment resolver that falls back to a default tenant when tenantId is empty",
      law: "valid assignment",
      history: {
        enumerated:
          "empty tenant on staff:finance with tenant administrator flag",
      },
      corrupt: (trace) =>
        replaceAt(
          trace,
          "resolved",
          unionOf([subjectOfHat(hatAt(FINANCE)), TENANT_ADMINISTRATION]),
        ),
    },
    {
      name: "an assignment resolver that grants capabilities to a donor row with a staff sub-role",
      law: "valid assignment",
      history: {
        enumerated: "a donor assignment carrying a finance sub-role",
      },
      corrupt: (trace) =>
        replaceAt(trace, "resolved", unionOf([subjectOfHat(hatAt(FINANCE))])),
    },
  ],
});

type AssignmentWithUnspecializedCase = {
  readonly name: string;
  readonly hat: number;
  readonly flagged: boolean;
};

const assignmentWithUnspecializedCases: readonly AssignmentWithUnspecializedCase[] =
  ALL_ASSIGNMENT_HAT_INDEXES.flatMap((index) => {
    const label = labelOfAssignmentHat(assignmentHatAt(index));

    return [
      { name: label, hat: index, flagged: false },
      {
        name: `${label} with the tenant administrator flag`,
        hat: index,
        flagged: true,
      },
    ];
  });

function assignmentWithUnspecializedStates(
  history: AssignmentWithUnspecializedCase,
): string[] {
  const hat = assignmentHatAt(history.hat);

  return [
    ...(hat.role === "staff" && hat.staffRole === null
      ? [UNSPECIALIZED_STAFF_STATE]
      : []),
    ...(history.flagged && hat.role === "staff" ? [FLAG_ON_STAFF] : []),
    ...(history.flagged && hat.role !== "staff" ? [FLAG_ON_MEMBER] : []),
    ...(history.flagged && hat.staffRole === "member_care"
      ? [FLAG_ON_CARE]
      : []),
  ];
}

type CareOutcome =
  | { readonly careAccess: boolean }
  | { readonly refused: string };

function careOf(outcome: Outcome): CareOutcome {
  return "granted" in outcome
    ? { careAccess: outcome.granted.includes("care.access") }
    : outcome;
}

const resolveCare = (
  history: AssignmentWithUnspecializedCase,
  observe: (checkpoint: string, value: unknown) => void,
) => {
  const hat = assignmentHatAt(history.hat);
  observe(
    "care",
    careOf(
      outcomeOf(() =>
        resolveAssignmentCapabilities({
          assignmentId: "assignment-1",
          tenantId: TENANT_A,
          membershipRole: hat.role,
          staffRole: hat.staffRole,
          isTenantAdmin: history.flagged,
        }),
      ),
    ),
  );
};

const owedCare = (
  history: AssignmentWithUnspecializedCase,
): readonly CareOutcome[] => {
  const hat = assignmentHatAt(history.hat);

  if (hat.role === "staff" && hat.staffRole === null) {
    return [{ careAccess: false }, REFUSED];
  }

  if (history.flagged && hat.role !== "staff") {
    return [{ careAccess: false }, REFUSED];
  }

  return [{ careAccess: hat.staffRole === "member_care" }];
};

const checkCare = withinAllowed("care", "sealed care");

oracleProperty({
  id: "capabilities.care.only-the-member-care-sub-role",
  law: {
    statement:
      "For every assignment of a legal hat or an unspecialized staff row, with or without the tenant administrator flag, care.access is granted when the row is a member-care staff row and never otherwise: not to other staff, not to staff without a sub-role, not to members, and not through tenant administration.",
    authority: [
      SPEC_CARE_NOT_ADMIN,
      SPEC_CARE_SEALED,
      ADR_0210_CARE_HOLDER,
    ].join("\n"),
    limits:
      "Every legal hat and unspecialized staff (staffRole: null) in one tenant, flag on and off. The expected answer is stated directly from the cited text and does not read the bundle table. For unspecialized staff, refusal is also allowed because no accepted text decides whether staffRole: null resolves or is refused; for a donor or missionary row that carries the flag, refusal is also allowed because the accepted text forbids the elevation and does not choose between refusing the row and ignoring the flag. Granting care.access is never allowed in either case. An explicit, audited self-assignment of the member-care sub-role is outside this resolver.",
  },
  owns: [
    "capabilities/effective-capabilities.ts#resolveAssignmentCapabilities",
  ],
  histories: {
    enumerated: assignmentWithUnspecializedCases,
    states: [
      FLAG_ON_STAFF,
      FLAG_ON_MEMBER,
      FLAG_ON_CARE,
      UNSPECIALIZED_STAFF_STATE,
    ],
  },
  label: labelCase,
  model: owedCare,
  reached: assignmentWithUnspecializedStates,
  driver: resolveCare,
  check: checkCare,
  calibrations: [
    {
      name: "tenant administration that brings care access",
      law: "sealed care",
      history: {
        enumerated: "staff:finance with the tenant administrator flag",
      },
      corrupt: (trace) => replaceAt(trace, "care", { careAccess: true }),
    },
    {
      name: "a member-care row that lost care access",
      law: "sealed care",
      history: { enumerated: "staff:member_care" },
      corrupt: (trace) => replaceAt(trace, "care", { careAccess: false }),
    },
    {
      name: "an unspecialized staff row that leaks care access",
      law: "sealed care",
      history: { enumerated: "staff (no sub-role)" },
      corrupt: (trace) => replaceAt(trace, "care", { careAccess: true }),
    },
  ],
});

type WideningOutcome =
  | { readonly approvesWidening: boolean }
  | { readonly refused: string };

function wideningOf(outcome: Outcome): WideningOutcome {
  return "granted" in outcome
    ? {
        approvesWidening: outcome.granted.includes(
          "permissions.approve_widening",
        ),
      }
    : outcome;
}

const resolveWideningApproval = (
  history: AssignmentWithUnspecializedCase,
  observe: (checkpoint: string, value: unknown) => void,
) => {
  const hat = assignmentHatAt(history.hat);
  observe(
    "widening",
    wideningOf(
      outcomeOf(() =>
        resolveAssignmentCapabilities({
          assignmentId: "assignment-1",
          tenantId: TENANT_A,
          membershipRole: hat.role,
          staffRole: hat.staffRole,
          isTenantAdmin: history.flagged,
        }),
      ),
    ),
  );
};

const owedNoWideningApproval = (
  history: AssignmentWithUnspecializedCase,
): readonly WideningOutcome[] => {
  const hat = assignmentHatAt(history.hat);

  if (hat.role === "staff" && hat.staffRole === null) {
    return [{ approvesWidening: false }, REFUSED];
  }

  if (history.flagged && hat.role !== "staff") {
    return [{ approvesWidening: false }, REFUSED];
  }

  return [{ approvesWidening: false }];
};

const checkWideningApproval = withinAllowed("widening", "no widening approver");

oracleProperty({
  id: "capabilities.widening.no-holder-until-phase-12",
  law: {
    statement:
      "For every assignment of a legal hat or an unspecialized staff row, with or without the tenant administrator flag, permissions.approve_widening is never granted.",
    authority: ADR_0210_NO_WIDENING_HOLDER,
    limits:
      "Every legal hat and unspecialized staff (staffRole: null) in one tenant, flag on and off. The expected answer is stated directly from ADR-0210 without reading the bundle table. For unspecialized staff, refusal is also allowed because no accepted text decides whether staffRole: null resolves or is refused; for a donor or missionary row that carries the flag, refusal is also allowed because the accepted text forbids the elevation and does not choose between refusing the row and ignoring the flag. Phase 12 configurable grants are outside this resolver.",
  },
  owns: [
    "capabilities/effective-capabilities.ts#resolveAssignmentCapabilities",
  ],
  histories: {
    enumerated: assignmentWithUnspecializedCases,
    states: [
      FLAG_ON_STAFF,
      FLAG_ON_MEMBER,
      FLAG_ON_CARE,
      UNSPECIALIZED_STAFF_STATE,
    ],
  },
  label: labelCase,
  model: owedNoWideningApproval,
  reached: assignmentWithUnspecializedStates,
  driver: resolveWideningApproval,
  check: checkWideningApproval,
  calibrations: [
    {
      name: "tenant administration that grants permissions.approve_widening",
      law: "no widening approver",
      history: {
        enumerated: "staff:finance with the tenant administrator flag",
      },
      corrupt: (trace) =>
        replaceAt(trace, "widening", { approvesWidening: true }),
    },
    {
      name: "an unspecialized staff row that grants permissions.approve_widening",
      law: "no widening approver",
      history: { enumerated: "staff (no sub-role)" },
      corrupt: (trace) =>
        replaceAt(trace, "widening", { approvesWidening: true }),
    },
  ],
});

const RETIRED_CRM_POST = "contributions.retry_crm_post";

type CrmPostOutcome =
  | { readonly retriesCrmPost: boolean }
  | { readonly refused: string };

function crmPostOf(outcome: Outcome): CrmPostOutcome {
  return "granted" in outcome
    ? { retriesCrmPost: outcome.granted.includes(RETIRED_CRM_POST) }
    : outcome;
}

const resolveCrmPost = (
  history: AssignmentWithUnspecializedCase,
  observe: (checkpoint: string, value: unknown) => void,
) => {
  const hat = assignmentHatAt(history.hat);
  observe(
    "crm post",
    crmPostOf(
      outcomeOf(() =>
        resolveAssignmentCapabilities({
          assignmentId: "assignment-1",
          tenantId: TENANT_A,
          membershipRole: hat.role,
          staffRole: hat.staffRole,
          isTenantAdmin: history.flagged,
        }),
      ),
    ),
  );
};

const owedNoCrmPost = (
  history: AssignmentWithUnspecializedCase,
): readonly CrmPostOutcome[] => {
  const hat = assignmentHatAt(history.hat);

  if (hat.role === "staff" && hat.staffRole === null) {
    return [{ retriesCrmPost: false }, REFUSED];
  }

  if (history.flagged && hat.role !== "staff") {
    return [{ retriesCrmPost: false }, REFUSED];
  }

  return [{ retriesCrmPost: false }];
};

const checkNoCrmPost = withinAllowed("crm post", "Twenty retired");

oracleProperty({
  id: "capabilities.crm-post.no-holder-after-twenty-retirement",
  law: {
    statement:
      "For every assignment of a legal hat or an unspecialized staff row, with or without the tenant administrator flag, contributions.retry_crm_post, the authority to retry staged gifts and repost contributions to the retired CRM, is never granted.",
    authority: [ADR_0001_TWENTY_RETIRED, SPEC_NO_TWENTY_REPOST].join("\n"),
    limits:
      "Every legal hat and unspecialized staff (staffRole: null) in one tenant, flag on and off. The expected answer is stated directly from the cited text and does not read the bundle table or the registry. The texts retire every Twenty posting, repost and synchronization action and every product dependency on Twenty; contributions.retry_crm_post named exactly those actions, so the law reads the retirement as leaving it with no holder. It does not say whether a retired capability keeps a registry entry, and it does not judge the route and batch refusals of the retired actions. For unspecialized staff, refusal is also allowed because no accepted text decides whether staffRole: null resolves or is refused; for a donor or missionary row that carries the flag, refusal is also allowed because the accepted text forbids the elevation and does not choose between refusing the row and ignoring the flag.",
  },
  owns: [
    "capabilities/effective-capabilities.ts#resolveAssignmentCapabilities",
  ],
  histories: {
    enumerated: assignmentWithUnspecializedCases,
    states: [
      FLAG_ON_STAFF,
      FLAG_ON_MEMBER,
      FLAG_ON_CARE,
      UNSPECIALIZED_STAFF_STATE,
    ],
  },
  label: labelCase,
  model: owedNoCrmPost,
  reached: assignmentWithUnspecializedStates,
  driver: resolveCrmPost,
  check: checkNoCrmPost,
  calibrations: [
    {
      name: "finance staff who can still retry CRM posting",
      law: "Twenty retired",
      history: { enumerated: "staff:finance" },
      corrupt: (trace) =>
        replaceAt(trace, "crm post", { retriesCrmPost: true }),
    },
    {
      name: "tenant administration that can still retry CRM posting",
      law: "Twenty retired",
      history: {
        enumerated: "staff:development with the tenant administrator flag",
      },
      corrupt: (trace) =>
        replaceAt(trace, "crm post", { retriesCrmPost: true }),
    },
  ],
});

type DefaultHolder = (hat: Hat, administers: boolean) => boolean;

const tenantAdministrator: DefaultHolder = (_hat, administers) => administers;

const financeOrAdministrator: DefaultHolder = (hat, administers) =>
  hat.staffRole === "finance" || administers;

const everyStaffSubRole: DefaultHolder = (hat) => hat.role === "staff";

const DEFAULT_HOLDERS: readonly (readonly [string, DefaultHolder])[] = [
  ["care.access", (hat) => hat.staffRole === "member_care"],
  ["contributions.approve_corrections", financeOrAdministrator],
  ["contributions.run_refunds", financeOrAdministrator],
  ["contributions.use_provider_actions", tenantAdministrator],
  ["imports.commit", tenantAdministrator],
  ["partners.add", (hat) => hat.role === "missionary"],
  ["payments.manage_account", tenantAdministrator],
  ["people.erase", tenantAdministrator],
  ["people.manage_members", tenantAdministrator],
  ["safety.restrict_publication", tenantAdministrator],
  ["sites.manage", tenantAdministrator],
  ["updates.review", everyStaffSubRole],
  ["web_studio.edit", everyStaffSubRole],
  [
    "web_studio.publish",
    (hat, administers) => hat.staffRole === "development" || administers,
  ],
];

const heldBy = (hat: Hat, administers: boolean): string[] =>
  DEFAULT_HOLDERS.flatMap(([capability, isHolder]) =>
    isHolder(hat, administers) ? [capability] : [],
  );

type HeldOutcome =
  | { readonly held: readonly string[] }
  | { readonly refused: string };

function heldOf(outcome: Outcome): HeldOutcome {
  return "granted" in outcome
    ? {
        held: DEFAULT_HOLDERS.flatMap(([capability]) =>
          outcome.granted.includes(capability) ? [capability] : [],
        ),
      }
    : outcome;
}

const resolveDefaultHolders = (
  history: AssignmentCase,
  observe: (checkpoint: string, value: unknown) => void,
) => {
  const hat = hatAt(history.hat);
  observe(
    "held",
    heldOf(
      outcomeOf(() =>
        resolveAssignmentCapabilities({
          assignmentId: "assignment-1",
          tenantId: history.tenantId,
          membershipRole: hat.role,
          staffRole: hat.staffRole,
          isTenantAdmin: history.flagged,
        }),
      ),
    ),
  );
};

const owedDefaultHolders = (
  history: AssignmentCase,
): readonly HeldOutcome[] => {
  const hat = hatAt(history.hat);
  const held = { held: heldBy(hat, history.flagged && hat.role === "staff") };

  return history.flagged && hat.role !== "staff" ? [held, REFUSED] : [held];
};

const checkDefaultHolders = withinAllowed("held", "default holders");

oracleProperty({
  id: "capabilities.holders.default-holders-exactly",
  law: {
    statement:
      "For every assignment of a legal hat, with or without the tenant administrator flag, each of the fourteen capabilities that ADR-0210 lists with default holders is granted exactly when the assignment is one of the holders listed for it.",
    authority: [
      ADR_0210_HOLDER_LIST,
      ADR_0210_FINANCE,
      ADR_0210_PROVIDER_ACTIONS,
      ADR_0210_TENANT_ADMIN_A,
      ADR_0210_STAFF_CONTENT,
      ADR_0210_TENANT_ADMIN_B,
      ADR_0210_PARTNERS_ADD,
      ADR_0227_BUNDLES,
      SPEC_ROLE_SCOPED_NO_ADMIN,
      SPEC_ROLE_SCOPED_MISSION_CONTROL,
    ].join("\n"),
    limits:
      "The seven legal hats (donor, missionary and the five staff sub-roles) in two tenants, flag on and off. The expected holders are written from ADR-0210 and do not read the bundle table: the six tenant-administration capabilities and web_studio.publish on a staff row carrying the flag, web_studio.publish also on the development sub-role, web_studio.edit and updates.review on every staff sub-role, care.access on the member-care sub-role, partners.add on a missionary, refund and correction approval on Finance and tenant administrators, provider actions on tenant administrators alone. A donor or missionary row carrying the flag may also be refused: the accepted text forbids the elevation and does not say whether such a row is refused or its flag ignored. A staff row with no sub-role is left out (#2990). The law covers the default grants of the selected assignment only: subtract-only floors, resource and purpose checks and Phase 12 configurable grants are outside it. It judges only those fourteen capabilities. That each list names every default holder is a reading of ADR-0210; the companion file records the ruling and its reasons.",
  },
  owns: [
    "capabilities/effective-capabilities.ts#resolveAssignmentCapabilities",
  ],
  histories: {
    enumerated: assignmentCases,
    states: [FLAG_ON_STAFF, FLAG_ON_MEMBER, FLAG_ON_CARE, UUID_TENANT],
  },
  label: labelCase,
  model: owedDefaultHolders,
  reached: assignmentStates,
  driver: resolveDefaultHolders,
  check: checkDefaultHolders,
  calibrations: [
    {
      name: "a donor that can add partners",
      law: "default holders",
      history: { enumerated: "member:donor" },
      corrupt: (trace) => replaceAt(trace, "held", { held: ["partners.add"] }),
    },
    {
      name: "a missionary that lost partners.add",
      law: "default holders",
      history: { enumerated: "member:missionary" },
      corrupt: (trace) => replaceAt(trace, "held", { held: [] }),
    },
    {
      name: "finance staff without the flag that can erase people",
      law: "default holders",
      history: { enumerated: "staff:finance" },
      corrupt: (trace) =>
        replaceAt(trace, "held", {
          held: [...heldBy(hatAt(FINANCE), false), "people.erase"].sort(),
        }),
    },
    {
      name: "Finance without refund or correction approval",
      law: "default holders",
      history: { enumerated: "staff:finance" },
      corrupt: (trace) =>
        replaceAt(trace, "held", {
          held: ["updates.review", "web_studio.edit"],
        }),
    },
    {
      name: "Finance with provider actions",
      law: "default holders",
      history: { enumerated: "staff:finance" },
      corrupt: (trace) =>
        replaceAt(trace, "held", {
          held: [
            ...heldBy(hatAt(FINANCE), false),
            "contributions.use_provider_actions",
          ].sort(),
        }),
    },
    {
      name: "an HR row that can publish",
      law: "default holders",
      history: { enumerated: "staff:hr" },
      corrupt: (trace) =>
        replaceAt(trace, "held", {
          held: ["updates.review", "web_studio.edit", "web_studio.publish"],
        }),
    },
    {
      name: "a staff tenant administrator that lost people.erase",
      law: "default holders",
      history: {
        enumerated: "staff:finance with the tenant administrator flag",
      },
      corrupt: (trace) =>
        replaceAt(trace, "held", {
          held: heldBy(hatAt(FINANCE), true).filter(
            (capability) => capability !== "people.erase",
          ),
        }),
    },
    {
      name: "a donor row that the flag made an administrator",
      law: "default holders",
      history: {
        enumerated: "member:donor with the tenant administrator flag",
      },
      corrupt: (trace) =>
        replaceAt(trace, "held", { held: heldBy(hatAt(DONOR), true) }),
    },
  ],
});
