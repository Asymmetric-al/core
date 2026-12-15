import { CAPABILITY_BUNDLES, ROLE_DEFAULT_BUNDLES } from "./bundles";
import { CapabilityResolutionError } from "./errors";
import { deepFreeze } from "./freeze";

import type { BundleKey, GrantSubjectKey, NamedGrantSubject } from "./bundles";
import type { CapabilityResolutionErrorCode } from "./errors";
import type { Capability } from "./registry";
import type { MembershipRole, StaffSubrole } from "@asym/database/types";

export type AssignmentGrantSource = {
  readonly kind: "assignment";
  readonly assignmentId: string;
  readonly tenantId: string;
  readonly role: MembershipRole;
  readonly staffRole: StaffSubrole | null;
  /**
   * A suspended assignment or grant is issued with this set to `false`, never
   * omitted. Any inactive source fails the whole context with `inactive_source`.
   */
  readonly isActive: boolean;
};

export type NamedGrantSource = {
  readonly kind: "named";
  readonly grantId: string;
  readonly tenantId: string;
  readonly subject: NamedGrantSubject;
  /**
   * A suspended assignment or grant is issued with this set to `false`, never
   * omitted. Any inactive source fails the whole context with `inactive_source`.
   */
  readonly active: boolean;
};

export type GrantSource = AssignmentGrantSource | NamedGrantSource;

export type SelectedGrantContext = {
  readonly tenantId: string;
  readonly sources: readonly GrantSource[];
};

export type DormantTenantOverrides = undefined;

const UNSPECIALIZED_ASSIGNMENT_BUNDLES: Readonly<
  Record<MembershipRole, readonly BundleKey[]>
> = deepFreeze({
  donor: ROLE_DEFAULT_BUNDLES["member:donor"],
  missionary: ROLE_DEFAULT_BUNDLES["member:missionary"],
  staff: ["donor_care"],
});

const NAMED_SUBJECTS: Readonly<Record<NamedGrantSubject, GrantSubjectKey>> =
  deepFreeze({
    tenant_admin: "tenant_admin",
  });

type SourceSnapshot =
  | {
      readonly kind: "assignment";
      readonly tenantId: unknown;
      readonly active: unknown;
      readonly role: unknown;
      readonly staffRole: unknown;
    }
  | {
      readonly kind: "named";
      readonly tenantId: unknown;
      readonly active: unknown;
      readonly subject: unknown;
    };

type TableEntry = readonly BundleKey[] | GrantSubjectKey;

function fail(code: CapabilityResolutionErrorCode): never {
  throw new CapabilityResolutionError(code);
}

function isRecord<T>(value: T): value is T & object {
  return typeof value === "object" && value !== null;
}

function isString<T>(value: T): value is T & string {
  return typeof value === "string";
}

function isEntryKey<K extends string>(
  table: Readonly<Record<K, TableEntry>>,
  key: unknown,
): key is K {
  return typeof key === "string" && Object.hasOwn(table, key);
}

function isSubjectKey(subject: string): subject is GrantSubjectKey {
  return Object.hasOwn(ROLE_DEFAULT_BUNDLES, subject);
}

function roleBundles(subject: string) {
  return isSubjectKey(subject) ? ROLE_DEFAULT_BUNDLES[subject] : undefined;
}

function isSourceList(
  sources: Partial<SelectedGrantContext>["sources"],
): sources is readonly GrantSource[] {
  return Array.isArray(sources);
}

function snapshotSource(source: GrantSource | undefined): SourceSnapshot {
  if (!isRecord(source)) {
    fail("missing_context");
  }

  const { kind, tenantId } = source;

  if (kind === "assignment") {
    const { role, staffRole, isActive: active } = source;

    return { kind, tenantId, active, role, staffRole };
  }

  if (kind !== "named") {
    fail("missing_context");
  }

  const { subject, active } = source;

  return { kind, tenantId, active, subject };
}

function snapshotContext(context: Partial<SelectedGrantContext>) {
  if (!isRecord(context)) {
    fail("missing_context");
  }

  const { tenantId, sources } = context;

  if (!isString(tenantId) || tenantId === "") {
    fail("missing_context");
  }

  if (!isSourceList(sources)) {
    fail("missing_context");
  }

  const snapshots: SourceSnapshot[] = [];
  const { length } = sources;

  for (let index = 0; index < length; index += 1) {
    snapshots.push(snapshotSource(sources[index]));
  }

  return { tenantId, sources: snapshots };
}

type AssignmentSnapshot = Extract<SourceSnapshot, { kind: "assignment" }>;

type NamedSnapshot = Extract<SourceSnapshot, { kind: "named" }>;

function assignmentBundles({ role, staffRole }: AssignmentSnapshot) {
  if (staffRole === null) {
    return isEntryKey(UNSPECIALIZED_ASSIGNMENT_BUNDLES, role)
      ? UNSPECIALIZED_ASSIGNMENT_BUNDLES[role]
      : undefined;
  }

  return isString(staffRole) &&
    isEntryKey(UNSPECIALIZED_ASSIGNMENT_BUNDLES, role)
    ? roleBundles(`${role}:${staffRole}`)
    : undefined;
}

function namedBundles({ subject }: NamedSnapshot) {
  return isEntryKey(NAMED_SUBJECTS, subject)
    ? roleBundles(NAMED_SUBJECTS[subject])
    : undefined;
}

function bundlesFor(source: SourceSnapshot): readonly BundleKey[] {
  const bundles =
    source.kind === "named" ? namedBundles(source) : assignmentBundles(source);

  return bundles ?? fail("unknown_subject");
}

export function resolveEffectiveCapabilities(
  context: SelectedGrantContext,
  tenantOverrides?: DormantTenantOverrides,
): readonly Capability[] {
  if (tenantOverrides !== undefined) {
    fail("tenant_overrides_dormant");
  }

  const { tenantId, sources } = snapshotContext(context);

  if (sources.some((source) => source.tenantId !== tenantId)) {
    fail("foreign_tenant");
  }

  if (!sources.every((source) => source.active === true)) {
    fail("inactive_source");
  }

  if (sources.filter((source) => source.kind === "assignment").length > 1) {
    fail("multiple_assignments");
  }

  const capabilities = new Set<Capability>();

  for (const bundle of sources.flatMap(bundlesFor)) {
    for (const capability of CAPABILITY_BUNDLES[bundle]) {
      capabilities.add(capability);
    }
  }

  return Object.freeze([...capabilities].sort());
}

export type SelectedAssignment = {
  readonly assignmentId: string;
  readonly tenantId: string;
  readonly membershipRole: MembershipRole;
  readonly staffRole: StaffSubrole | null;
  readonly isTenantAdmin: boolean;
};

export function resolveAssignmentCapabilities(
  assignment: SelectedAssignment,
): readonly Capability[] {
  const sources: GrantSource[] = [
    {
      kind: "assignment",
      assignmentId: assignment.assignmentId,
      tenantId: assignment.tenantId,
      role: assignment.membershipRole,
      staffRole: assignment.staffRole,
      isActive: true,
    },
  ];

  if (assignment.isTenantAdmin && assignment.membershipRole === "staff") {
    sources.push({
      kind: "named",
      grantId: assignment.assignmentId,
      tenantId: assignment.tenantId,
      subject: "tenant_admin",
      active: true,
    });
  }

  return resolveEffectiveCapabilities({
    tenantId: assignment.tenantId,
    sources,
  });
}
