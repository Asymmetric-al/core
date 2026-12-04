import {
  differs,
  oracleProperty,
  pass,
  violation,
  type Observation,
} from "@tanstack/oracles";
import fc from "fast-check";

import {
  CAPABILITY_BUNDLES,
  ROLE_DEFAULT_BUNDLES,
  type GrantSubjectKey,
} from "../../capabilities/bundles";
import {
  resolveAssignmentCapabilities,
  resolveEffectiveCapabilities,
  type GrantSource,
  type SelectedGrantContext,
} from "../../capabilities/effective-capabilities";
import { CAPABILITY_REGISTRY } from "../../capabilities/registry";

import type { StaffSubrole } from "@asym/database/types";

const ADR_0210_REGISTRY =
  'docs/adr/0210-code-authoritative-capability-foundation.md :: "Keep one exhaustive typed code registry of capability metadata and role/subrole bundles authoritative in Phase 3."';
const ADR_0210_APPLICABLE =
  'docs/adr/0210-code-authoritative-capability-foundation.md :: "Resolve only applicable grant sources inside one current server-validated Tenant Authorization Context"';
const ADR_0210_UNRELATED =
  'docs/adr/0210-code-authoritative-capability-foundation.md :: "Unrelated memberships never union implicitly."';
const ADR_0210_CARE_HOLDER =
  'docs/adr/0210-code-authoritative-capability-foundation.md :: "`care.access` (the member-care sub-role)"';
const ADR_0227_ACTIVE_ROW =
  'docs/adr/0227-one-policy-pattern-and-the-carried-tenant.md :: "Authority is an active, unrevoked row in `authz.memberships`."';
const ADR_0227_BUNDLES =
  'docs/adr/0227-one-policy-pattern-and-the-carried-tenant.md :: "Tenant administration is a flag on a staff membership; every other authority is a capability from the code registry (ADR-0210), granted through role bundles."';
const ADR_0227_ONE_ROW =
  'docs/adr/0227-one-policy-pattern-and-the-carried-tenant.md :: "a caller who holds more than one passes no check. A person\'s other rows add nothing."';
const ADR_0227_NO_TENANT =
  'docs/adr/0227-one-policy-pattern-and-the-carried-tenant.md :: "A request that names no tenant returns nothing."';
const SPEC_TENANT_ISOLATION =
  'openspec/specs/identity-and-access/spec.md § Tenant Isolation Is Enforced In Depth :: "Tenant isolation MUST be enforced so that no request reads or mutates data outside its own tenant and role scope."';
const SPEC_SENSITIVE_ACTIONS =
  'openspec/specs/identity-and-access/spec.md § Sensitive Actions Enforce Capabilities Server-Side :: "Sensitive and high-risk actions MUST resolve fine-grained capabilities server-side from the actor\'s role, staff subrole, and tenant memberships, and MUST deny on mismatch"';
const SPEC_CARE_SEALED =
  'openspec/specs/platform-boundaries/spec.md § Member Care Confidentiality And Support Hub Sealed Handoff :: "Member Care records and counselor notes MUST remain sealed from ordinary staff and unconfigured tenant administrators"';
const SPEC_CARE_NOT_ADMIN =
  'openspec/specs/platform-boundaries/spec.md § Member Care Confidentiality And Support Hub Sealed Handoff :: "`tenant_admin` MUST NOT receive `care.access` automatically by default."';

type Outcome =
  { readonly granted: ReadonlyArray<string> } | { readonly refused: string };

const REFUSED: Outcome = { refused: "CapabilityResolutionError" };
const NOTHING: Outcome = { granted: [] };

type Hat =
  | { readonly role: "donor" | "missionary"; readonly staffRole: null }
  | { readonly role: "staff"; readonly staffRole: StaffSubrole };

const HATS: ReadonlyArray<Hat> = [
  { role: "donor", staffRole: null },
  { role: "missionary", staffRole: null },
  { role: "staff", staffRole: "finance" },
  { role: "staff", staffRole: "mobilizer" },
  { role: "staff", staffRole: "development" },
  { role: "staff", staffRole: "hr" },
  { role: "staff", staffRole: "member_care" },
];

const DONOR = 0;
const MISSIONARY = 1;
const FINANCE = 2;
const MOBILIZER = 3;
const DEVELOPMENT = 4;
const HR = 5;
const MEMBER_CARE = 6;
const HAT_INDEXES = [
  DONOR,
  MISSIONARY,
  FINANCE,
  MOBILIZER,
  DEVELOPMENT,
  HR,
  MEMBER_CARE,
];

const TENANT_A = "tenant-a";
const TENANTS = [TENANT_A, "8b3d2c1e-5f6a-4b7c-8d9e-0f1a2b3c4d5e"];
const TENANT_ADMINISTRATION: GrantSubjectKey = "tenant_admin";

function hatAt(index: number): Hat {
  const hat = HATS[index];
  if (hat === undefined) throw new Error(`no hat ${index}`);
  return hat;
}

const subjectOfHat = (hat: Hat): GrantSubjectKey =>
  hat.role === "staff" ? `staff:${hat.staffRole}` : `member:${hat.role}`;

const byCodeUnit = (left: string, right: string) =>
  left < right ? -1 : left > right ? 1 : 0;

const EVERY_CAPABILITY: ReadonlyArray<string> =
  Object.keys(CAPABILITY_REGISTRY).sort(byCodeUnit);

const holds = (subject: GrantSubjectKey, capability: string) =>
  ROLE_DEFAULT_BUNDLES[subject].some((bundle) =>
    CAPABILITY_BUNDLES[bundle].some((granted) => granted === capability),
  );

const unionOf = (subjects: ReadonlyArray<GrantSubjectKey>): Outcome => ({
  granted: EVERY_CAPABILITY.filter((capability) =>
    subjects.some((subject) => holds(subject, capability)),
  ),
});

function outcomeOf(run: () => ReadonlyArray<string>): Outcome {
  try {
    return { granted: [...run()].sort(byCodeUnit) };
  } catch (error) {
    return { refused: error instanceof Error ? error.name : "not an error" };
  }
}

const seenAt = (trace: ReadonlyArray<Observation>, checkpoint: string) =>
  trace.find((observation) => observation.checkpoint === checkpoint)?.value;

const replaceAt = (
  trace: ReadonlyArray<Observation>,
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
    trace: ReadonlyArray<Observation>,
    allowed: ReadonlyArray<unknown>,
  ) => {
    const seen = seenAt(trace, checkpoint);
    if (allowed.length === 1)
      return differs(checkpoint, law, seen, allowed[0]) ?? pass;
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

type Entry = {
  readonly source: GrantSource;
  readonly subject: GrantSubjectKey;
  readonly applies: boolean;
};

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

type LocalHistory = {
  tenant: string;
  hat: number | null;
  admins: number;
  at: number;
};

function localEntries(history: LocalHistory): Array<Entry> {
  if (history.hat === null) return [];
  const hat = hatAt(history.hat);
  const row: Entry = {
    source: rowSource(hat, history.tenant, "assignment-1"),
    subject: subjectOfHat(hat),
    applies: true,
  };
  if (hat.role !== "staff") return [row];
  const grants = Array.from({ length: history.admins }, (_, index): Entry => ({
    source: adminSource(history.tenant, `grant-${index + 1}`),
    subject: TENANT_ADMINISTRATION,
    applies: true,
  }));
  const at = Math.min(history.at, grants.length);
  return [...grants.slice(0, at), row, ...grants.slice(at)];
}

type ContextPlan = {
  readonly context: SelectedGrantContext;
  readonly entries: ReadonlyArray<Entry>;
  readonly nearMiss: boolean;
  readonly blankTenant: boolean;
};

const planOf = (
  tenantId: string,
  entries: ReadonlyArray<Entry>,
  flags: { nearMiss?: boolean; blankTenant?: boolean } = {},
): ContextPlan => ({
  context: { tenantId, sources: entries.map((entry) => entry.source) },
  entries,
  nearMiss: flags.nearMiss ?? false,
  blankTenant: flags.blankTenant ?? false,
});

const subjectsOf = (entries: ReadonlyArray<Entry>) =>
  entries.map((entry) => entry.subject);

const applyingSubjects = (plan: ContextPlan) =>
  subjectsOf(plan.entries.filter((entry) => entry.applies));

const grantedCount = (outcome: Outcome) =>
  "granted" in outcome ? outcome.granted.length : 0;

const wouldAdd = (plan: ContextPlan) =>
  grantedCount(unionOf(subjectsOf(plan.entries))) >
  grantedCount(unionOf(applyingSubjects(plan)));

const resolveContext = (
  plan: ContextPlan,
  observe: (checkpoint: string, value: unknown) => void,
) =>
  observe(
    "resolved",
    outcomeOf(() => resolveEffectiveCapabilities(plan.context)),
  );

const hatIndexes = fc.constantFrom(...HAT_INDEXES);

const localHistories: fc.Arbitrary<LocalHistory> = fc.record({
  tenant: fc.constantFrom(...TENANTS),
  hat: fc.constantFrom<number | null>(null, ...HAT_INDEXES),
  admins: fc.integer({ min: 0, max: 2 }),
  at: fc.integer({ min: 0, max: 2 }),
});

const NO_SOURCES = "no grant sources";
const MEMBER_ROW = "a member row";
const ADMINISTRATION_BESIDE_ROW = "tenant administration beside a staff row";
const SAME_GRANT_TWICE = "the same named grant twice";
const ROW_AFTER_GRANT = "the row after a named grant";

const planLocal = (history: LocalHistory) =>
  planOf(history.tenant, localEntries(history));

const owedUnion = (plan: ContextPlan): ReadonlyArray<Outcome> => [
  unionOf(applyingSubjects(plan)),
];

function localStates(plan: ContextPlan): Array<string> {
  const kinds = plan.entries.map((entry) => entry.source.kind);
  const named = kinds.filter((kind) => kind === "named").length;
  const rowIndex = kinds.indexOf("assignment");
  return [
    ...(kinds.length === 0 ? [NO_SOURCES] : []),
    ...(plan.entries.some((entry) => entry.subject.startsWith("member:"))
      ? [MEMBER_ROW]
      : []),
    ...(named > 0 && rowIndex >= 0 ? [ADMINISTRATION_BESIDE_ROW] : []),
    ...(named > 1 ? [SAME_GRANT_TWICE] : []),
    ...(rowIndex > 0 ? [ROW_AFTER_GRANT] : []),
  ];
}

const checkUnion = withinAllowed("resolved", "union of sources");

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
      "The bundle table and the registry are read as the authority ADR-0210 makes them; this law does not judge which subject holds which capability. A staff row without a sub-role and a named grant with no staff row beside it are not generated: no accepted text decides them. The order of the returned list is not asserted.",
  },
  owns: ["capabilities/effective-capabilities.ts#resolveEffectiveCapabilities"],
  histories: {
    arbitrary: localHistories,
    runs: 100,
    fixedSeeds: [20261204],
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
        return seen !== null &&
          typeof seen === "object" &&
          "granted" in seen &&
          Array.isArray(seen.granted)
          ? replaceAt(trace, "resolved", {
              granted: [...seen.granted, ...seen.granted].sort(byCodeUnit),
            })
          : undefined;
      },
    },
  ],
});

type ForeignKind = "other" | "case" | "space" | "empty";
type ForeignSource = { hat: number | "admin"; tenant: ForeignKind; at: number };
type ForeignHistory = {
  local: LocalHistory;
  foreign: Array<ForeignSource>;
};

function foreignTenant(local: string, kind: ForeignKind): string {
  if (kind === "other") return local === TENANT_A ? "tenant-b" : TENANT_A;
  if (kind === "case") return local.toUpperCase();
  if (kind === "space") return `${local} `;
  return "";
}

function planForeign(history: ForeignHistory): ContextPlan {
  const entries = localEntries(history.local);
  history.foreign.forEach((foreign, index) => {
    const tenantId = foreignTenant(history.local.tenant, foreign.tenant);
    const entry: Entry =
      foreign.hat === "admin"
        ? {
            source: adminSource(tenantId, `foreign-grant-${index + 1}`),
            subject: TENANT_ADMINISTRATION,
            applies: false,
          }
        : {
            source: rowSource(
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
  });
}

const owedRefusalOrApplicable = (plan: ContextPlan): ReadonlyArray<Outcome> => [
  REFUSED,
  unionOf(applyingSubjects(plan)),
];

const FOREIGN_FIRST = "a foreign source ahead of the tenant's own";
const FOREIGN_LAST = "a foreign source after the tenant's own";
const NEAR_MISS_TENANT =
  "a foreign tenant that differs only by case or a space";
const BLANK_FOREIGN_TENANT = "a foreign source with an empty tenant";
const FOREIGN_WOULD_ADD = "a foreign source that would add a capability";
const ONLY_FOREIGN = "only foreign sources";

function foreignStates(plan: ContextPlan): Array<string> {
  const own = plan.entries.some((entry) => entry.applies);
  const first = plan.entries[0];
  const last = plan.entries.at(-1);
  return [
    ...(own && first !== undefined && !first.applies ? [FOREIGN_FIRST] : []),
    ...(own && last !== undefined && !last.applies ? [FOREIGN_LAST] : []),
    ...(plan.nearMiss ? [NEAR_MISS_TENANT] : []),
    ...(plan.blankTenant ? [BLANK_FOREIGN_TENANT] : []),
    ...(wouldAdd(plan) ? [FOREIGN_WOULD_ADD] : []),
    ...(own ? [] : [ONLY_FOREIGN]),
  ];
}

const foreignHistories: fc.Arbitrary<ForeignHistory> = fc.record({
  local: localHistories,
  foreign: fc.array(
    fc.record({
      hat: fc.constantFrom<number | "admin">("admin", ...HAT_INDEXES),
      tenant: fc.constantFrom<ForeignKind>("other", "case", "space", "empty"),
      at: fc.integer({ min: 0, max: 4 }),
    }),
    { minLength: 1, maxLength: 2 },
  ),
});

const checkForeign = withinAllowed("resolved", "tenant isolation");

oracleProperty({
  id: "capabilities.resolve.foreign-source-adds-nothing",
  law: {
    statement:
      "For every context holding a grant source of another tenant, resolution either refuses or grants exactly what the context's own tenant's sources grant: the foreign source adds nothing, wherever it sits and however close its tenant's name is.",
    authority: [
      ADR_0210_APPLICABLE,
      ADR_0210_UNRELATED,
      SPEC_TENANT_ISOLATION,
    ].join("\n"),
    limits:
      "Refusal and resolving only the applicable sources are both allowed: no accepted text chooses between them. Tenant identifiers are compared as given; the oracle does not decide whether two spellings name one tenant. The bundle table is trusted, as for the union law. At most one assignment of the context's own tenant is generated.",
  },
  owns: ["capabilities/effective-capabilities.ts#resolveEffectiveCapabilities"],
  histories: {
    arbitrary: foreignHistories,
    runs: 100,
    fixedSeeds: [20261204],
    states: [
      FOREIGN_FIRST,
      FOREIGN_LAST,
      NEAR_MISS_TENANT,
      BLANK_FOREIGN_TENANT,
      FOREIGN_WOULD_ADD,
      ONLY_FOREIGN,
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
  ],
});

type InactiveHistory = {
  tenant: string;
  hat: number;
  admins: number;
  at: number;
  off: Array<boolean>;
  first: number;
};

function planInactive(history: InactiveHistory): ContextPlan {
  const local = localEntries(history);
  const forced = history.first % local.length;
  const entries = local.map((entry, index): Entry => {
    const active = !(history.off[index] === true || index === forced);
    const source: GrantSource =
      entry.source.kind === "assignment"
        ? { ...entry.source, isActive: active }
        : { ...entry.source, active };
    return { source, subject: entry.subject, applies: active };
  });
  return planOf(history.tenant, entries);
}

const INACTIVE_ROW = "an inactive assignment";
const INACTIVE_GRANT = "an inactive named grant";
const INACTIVE_WOULD_ADD = "an inactive source that would add a capability";
const NOTHING_ACTIVE = "no active source";

function inactiveStates(plan: ContextPlan): Array<string> {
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
  ];
}

const inactiveHistories: fc.Arbitrary<InactiveHistory> = fc.record({
  tenant: fc.constantFrom(...TENANTS),
  hat: hatIndexes,
  admins: fc.integer({ min: 0, max: 2 }),
  at: fc.integer({ min: 0, max: 2 }),
  off: fc.array(fc.boolean(), { minLength: 3, maxLength: 3 }),
  first: fc.integer({ min: 0, max: 2 }),
});

const checkInactive = withinAllowed("resolved", "active authority");

oracleProperty({
  id: "capabilities.resolve.inactive-source-adds-nothing",
  law: {
    statement:
      "For every context holding an inactive assignment or named grant, resolution either refuses or grants exactly what its active sources grant: the inactive source adds nothing.",
    authority: [ADR_0227_ACTIVE_ROW, ADR_0210_APPLICABLE].join("\n"),
    limits:
      "Refusal and resolving only the active sources are both allowed. The active flag is generated as true or false only, as its type says; a non-boolean flag is not generated. The bundle table is trusted.",
  },
  owns: ["capabilities/effective-capabilities.ts#resolveEffectiveCapabilities"],
  histories: {
    arbitrary: inactiveHistories,
    runs: 100,
    fixedSeeds: [20261204],
    states: [INACTIVE_ROW, INACTIVE_GRANT, INACTIVE_WOULD_ADD, NOTHING_ACTIVE],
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
  ],
});

type RowsHistory = {
  tenant: string;
  hats: Array<number>;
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

const owedRefusalOrNothing = (): ReadonlyArray<Outcome> => [REFUSED, NOTHING];

const SAME_HAT_TWICE = "two rows of the same hat";
const STAFF_AND_MEMBER = "a staff row beside a member row";
const THREE_ROWS = "three rows";
const ROWS_WITH_ADMINISTRATION = "two rows with tenant administration";

function rowsStates(plan: ContextPlan): Array<string> {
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

const rowsHistories: fc.Arbitrary<RowsHistory> = fc.record({
  tenant: fc.constantFrom(...TENANTS),
  hats: fc.array(hatIndexes, { minLength: 2, maxLength: 3 }),
  admins: fc.integer({ min: 0, max: 2 }),
  at: fc.integer({ min: 0, max: 3 }),
});

const checkRows = withinAllowed("resolved", "one assignment");

oracleProperty({
  id: "capabilities.resolve.second-assignment-grants-nothing",
  law: {
    statement:
      "For every context holding more than one assignment, whatever the hats and whatever named grants sit beside them, resolution grants nothing: it refuses or returns no capability.",
    authority: [ADR_0227_ONE_ROW, ADR_0210_UNRELATED].join("\n"),
    limits:
      "Two or three assignments of one tenant, all active. Which of the two empty outcomes is returned is not decided by accepted text.",
  },
  owns: ["capabilities/effective-capabilities.ts#resolveEffectiveCapabilities"],
  histories: {
    arbitrary: rowsHistories,
    runs: 100,
    fixedSeeds: [20261204],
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

type UnknownCase = {
  name: string;
  unknown: unknown;
  beside: number | null;
};

const unknownRow = (role: unknown, staffRole: unknown) => ({
  kind: "assignment",
  assignmentId: "assignment-unknown",
  tenantId: TENANT_A,
  role,
  staffRole,
  isActive: true,
});

const unknownGrant = (subject: unknown) => ({
  kind: "named",
  grantId: "grant-unknown",
  tenantId: TENANT_A,
  subject,
  active: true,
});

const unknownCases: ReadonlyArray<UnknownCase> = [
  {
    name: "a donor row with a sub-role",
    unknown: unknownRow("donor", "finance"),
    beside: null,
  },
  {
    name: "a missionary row with a sub-role",
    unknown: unknownRow("missionary", "member_care"),
    beside: null,
  },
  { name: "an unknown role", unknown: unknownRow("owner", null), beside: null },
  {
    name: "a role named __proto__",
    unknown: unknownRow("__proto__", null),
    beside: null,
  },
  {
    name: "a role named toString",
    unknown: unknownRow("toString", null),
    beside: null,
  },
  {
    name: "a role that spells a subject",
    unknown: unknownRow("staff:finance", null),
    beside: null,
  },
  {
    name: "an unknown staff sub-role",
    unknown: unknownRow("staff", "admin"),
    beside: null,
  },
  {
    name: "a staff sub-role named toString",
    unknown: unknownRow("staff", "toString"),
    beside: null,
  },
  {
    name: "a staff sub-role that is a number",
    unknown: unknownRow("staff", 1),
    beside: null,
  },
  {
    name: "a staff sub-role that is a list spelling a sub-role",
    unknown: unknownRow("staff", ["member_care"]),
    beside: null,
  },
  {
    name: "a staff row with no sub-role field",
    unknown: unknownRow("staff", undefined),
    beside: null,
  },
  {
    name: "a named platform administrator",
    unknown: unknownGrant("platform_admin"),
    beside: null,
  },
  {
    name: "a named super administrator",
    unknown: unknownGrant("super_admin"),
    beside: null,
  },
  {
    name: "a named subject __proto__",
    unknown: unknownGrant("__proto__"),
    beside: null,
  },
  {
    name: "a named subject hasOwnProperty",
    unknown: unknownGrant("hasOwnProperty"),
    beside: null,
  },
  {
    name: "a named subject that spells a staff hat",
    unknown: unknownGrant("staff:member_care"),
    beside: null,
  },
  {
    name: "a named subject that is not a string",
    unknown: unknownGrant(["tenant_admin"]),
    beside: null,
  },
  {
    name: "a source of an unknown kind",
    unknown: { ...unknownGrant("tenant_admin"), kind: "membership" },
    beside: null,
  },
  {
    name: "a source of an unknown kind carrying a staff row's fields",
    unknown: {
      ...unknownRow("staff", "finance"),
      kind: "membership",
      active: true,
    },
    beside: null,
  },
  { name: "a source that is null", unknown: null, beside: null },
  { name: "a source that is a string", unknown: "tenant_admin", beside: null },
  {
    name: "a named super administrator beside a finance row",
    unknown: unknownGrant("super_admin"),
    beside: FINANCE,
  },
  {
    name: "a source of an unknown kind beside a member-care row",
    unknown: { ...unknownRow("staff", "finance"), kind: "membership" },
    beside: MEMBER_CARE,
  },
  {
    name: "a source that is null beside a donor row",
    unknown: null,
    beside: DONOR,
  },
];

type UnknownPlan = {
  readonly context: unknown;
  readonly beside: number | null;
};

const planUnknown = (history: UnknownCase): UnknownPlan => ({
  context: {
    tenantId: TENANT_A,
    sources:
      history.beside === null
        ? [history.unknown]
        : [
            rowSource(hatAt(history.beside), TENANT_A, "assignment-1"),
            history.unknown,
          ],
  },
  beside: history.beside,
});

const owedWithoutUnknown = (plan: UnknownPlan): ReadonlyArray<Outcome> => [
  REFUSED,
  plan.beside === null ? NOTHING : unionOf([subjectOfHat(hatAt(plan.beside))]),
];

const labelCase = (history: { name: string }) => history.name;

const resolveUntypedContext = (
  plan: { readonly context: unknown },
  observe: (checkpoint: string, value: unknown) => void,
) =>
  observe(
    "resolved",
    outcomeOf(() =>
      resolveEffectiveCapabilities(plan.context as SelectedGrantContext),
    ),
  );

const checkUnknown = withinAllowed("resolved", "role bundles");

oracleProperty({
  id: "capabilities.resolve.unknown-subject-grants-nothing",
  law: {
    statement:
      "For every grant source whose role, sub-role or named subject the bundle table does not name, or that is not a grant source at all, the source grants nothing: resolution refuses or grants only what the context's known source grants.",
    authority: [ADR_0227_BUNDLES, ADR_0210_REGISTRY].join("\n"),
    limits:
      "A fixed list of unknown subjects, each alone or beside one known assignment, in one tenant, active. A staff row whose sub-role is null is not in the list: the resolver grants it the donor-care bundle, and no accepted text decides whether a staff row without a sub-role holds anything.",
  },
  owns: ["capabilities/effective-capabilities.ts#resolveEffectiveCapabilities"],
  histories: { enumerated: unknownCases },
  label: labelCase,
  resolve: planUnknown,
  model: owedWithoutUnknown,
  driver: resolveUntypedContext,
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

const noTenantCases: ReadonlyArray<NoTenantCase> = [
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
      "A fixed list of contexts with an empty, missing or non-string tenant, and of values that are not a context or whose sources are not a list.",
  },
  owns: ["capabilities/effective-capabilities.ts#resolveEffectiveCapabilities"],
  histories: { enumerated: noTenantCases },
  label: labelCase,
  model: owedRefusalOrNothing,
  driver: resolveUntypedContext,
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

type AssignmentCase = { name: string; hat: number; flagged: boolean };

const assignmentCases: ReadonlyArray<AssignmentCase> = HAT_INDEXES.flatMap(
  (index) => {
    const subject = subjectOfHat(hatAt(index));
    return [
      { name: subject, hat: index, flagged: false },
      {
        name: `${subject} with the tenant administrator flag`,
        hat: index,
        flagged: true,
      },
    ];
  },
);

const FLAG_ON_STAFF = "tenant administration on a staff row";
const FLAG_ON_MEMBER = "the tenant administrator flag on a member row";
const FLAG_ON_CARE = "tenant administration on the member-care row";

function assignmentStates(history: AssignmentCase): Array<string> {
  const hat = hatAt(history.hat);
  if (!history.flagged) return [];
  return [
    ...(hat.role === "staff" ? [FLAG_ON_STAFF] : [FLAG_ON_MEMBER]),
    ...(hat.staffRole === "member_care" ? [FLAG_ON_CARE] : []),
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
        tenantId: TENANT_A,
        membershipRole: hat.role,
        staffRole: hat.staffRole,
        isTenantAdmin: history.flagged,
      }),
    ),
  );
};

const owedForAssignment = (history: AssignmentCase): ReadonlyArray<Outcome> => {
  const hat = hatAt(history.hat);
  return [
    unionOf([
      subjectOfHat(hat),
      ...(history.flagged && hat.role === "staff"
        ? [TENANT_ADMINISTRATION]
        : []),
    ]),
  ];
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
      "Every legal hat (donor, missionary and the five staff sub-roles) in one tenant, flag on and off. The bundle table is trusted and not judged; in particular this law does not say who should hold the refund, provider or correction-approval capabilities.",
  },
  owns: [
    "capabilities/effective-capabilities.ts#resolveAssignmentCapabilities",
  ],
  histories: {
    enumerated: assignmentCases,
    states: [FLAG_ON_STAFF, FLAG_ON_MEMBER, FLAG_ON_CARE],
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

type CareOutcome =
  { readonly careAccess: boolean } | { readonly refused: string };

function careOf(outcome: Outcome): CareOutcome {
  return "granted" in outcome
    ? { careAccess: outcome.granted.includes("care.access") }
    : outcome;
}

const resolveCare = (
  history: AssignmentCase,
  observe: (checkpoint: string, value: unknown) => void,
) => {
  const hat = hatAt(history.hat);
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

const owedCare = (history: AssignmentCase): ReadonlyArray<CareOutcome> => [
  { careAccess: hatAt(history.hat).staffRole === "member_care" },
];

const checkCare = withinAllowed("care", "sealed care");

oracleProperty({
  id: "capabilities.care.only-the-member-care-sub-role",
  law: {
    statement:
      "For every assignment of a legal hat, with or without the tenant administrator flag, care.access is granted when the row is a member-care staff row and never otherwise: not to other staff, not to members, and not through tenant administration.",
    authority: [
      SPEC_CARE_NOT_ADMIN,
      SPEC_CARE_SEALED,
      ADR_0210_CARE_HOLDER,
    ].join("\n"),
    limits:
      "Every legal hat in one tenant, flag on and off. The expected answer is stated directly from the cited text and does not read the bundle table. An explicit, audited self-assignment of the member-care sub-role is outside this resolver.",
  },
  owns: [
    "capabilities/effective-capabilities.ts#resolveAssignmentCapabilities",
  ],
  histories: {
    enumerated: assignmentCases,
    states: [FLAG_ON_STAFF, FLAG_ON_MEMBER, FLAG_ON_CARE],
  },
  label: labelCase,
  model: owedCare,
  reached: assignmentStates,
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
  ],
});
