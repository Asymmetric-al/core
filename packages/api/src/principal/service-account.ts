import { isCapability } from "@asym/auth/context";
import type { Capability } from "@asym/auth/context";
import { z } from "zod";

import type { ServiceAccountPrincipal } from "./types";

const canonicalUuid = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

const instant = z.iso.datetime({ offset: true });

const accountRow = z.object({
  id: canonicalUuid,
  tenant_id: canonicalUuid,
  tenant_status: z.string(),
  owner_membership_id: canonicalUuid,
  is_active: z.boolean(),
  credential_epoch: z.int().nonnegative(),
});

const ownerAssignmentRow = z.object({
  id: canonicalUuid,
  user_id: canonicalUuid,
  tenant_id: canonicalUuid,
  is_active: z.boolean(),
  revoked_at: instant.nullable(),
});

const ownGrantRow = z.object({
  service_account_id: canonicalUuid,
  tenant_id: canonicalUuid,
  capability: z.string().refine((name): boolean => isCapability(name)),
  expires_at: instant.nullable(),
});

const ownerCapabilities = z.array(z.string().refine(isCapability));

export type ServiceAccountRow = Readonly<z.infer<typeof accountRow>>;

export type OwnerAssignmentRow = Readonly<z.infer<typeof ownerAssignmentRow>>;

export type ServiceAccountGrantRow = Readonly<z.infer<typeof ownGrantRow>>;

export interface ServiceAccountReader {
  readonly readServiceAccount: (
    id: string,
  ) => Promise<ServiceAccountRow | null>;
  readonly readOwnGrants: (
    id: string,
    tenantId: string,
  ) => Promise<readonly ServiceAccountGrantRow[]>;
  readonly readAssignment: (
    assignmentId: string,
  ) => Promise<OwnerAssignmentRow | null>;
}

export interface OwnerCapabilityReader {
  readonly readAssignmentCapabilities: (
    assignmentId: string,
  ) => Promise<readonly Capability[]>;
}

export interface ServiceAccountDeps {
  readonly reader: ServiceAccountReader;
  readonly ownerCapabilities: OwnerCapabilityReader;
  readonly clock: { readonly now: () => Date };
}

export interface ServiceAccountContextRef {
  readonly kind: "service";
  readonly serviceAccountId: string;
  readonly tenantId: string;
  readonly ownerAssignmentId: string;
  readonly credentialEpoch: number;
}

export type ExpectedServiceAccount = Pick<
  ServiceAccountContextRef,
  "tenantId" | "credentialEpoch"
>;

export type ServiceAccountDenyReason =
  | "not_found"
  | "tenant_inactive"
  | "inactive"
  | "owner_inactive"
  | "owner_revoked"
  | "tenant_mismatch"
  | "epoch_mismatch"
  | "reader_error";

export type ServiceAccountContextResult =
  | {
      readonly ok: true;
      readonly principal: ServiceAccountPrincipal;
      readonly contextRef: ServiceAccountContextRef;
    }
  | { readonly ok: false; readonly reason: ServiceAccountDenyReason };

function deny(reason: ServiceAccountDenyReason): ServiceAccountContextResult {
  return { ok: false, reason };
}

export async function resolveServiceAccountContext(
  nhiId: string,
  expected: ExpectedServiceAccount,
  { reader }: Pick<ServiceAccountDeps, "reader">,
): Promise<ServiceAccountContextResult> {
  if (!canonicalUuid.safeParse(nhiId).success) {
    return deny("not_found");
  }

  try {
    const account = accountRow
      .nullable()
      .parse(await reader.readServiceAccount(nhiId));

    if (account === null) {
      return deny("not_found");
    }

    if (account.id !== nhiId) {
      return deny("reader_error");
    }

    if (account.tenant_id !== expected.tenantId) {
      return deny("tenant_mismatch");
    }

    if (account.tenant_status !== "active") {
      return deny("tenant_inactive");
    }

    if (!account.is_active) {
      return deny("inactive");
    }

    if (account.credential_epoch !== expected.credentialEpoch) {
      return deny("epoch_mismatch");
    }

    const owner = ownerAssignmentRow
      .nullable()
      .parse(await reader.readAssignment(account.owner_membership_id));

    if (owner === null) {
      return deny("owner_inactive");
    }

    if (owner.id !== account.owner_membership_id) {
      return deny("reader_error");
    }

    if (owner.tenant_id !== account.tenant_id) {
      return deny("tenant_mismatch");
    }

    if (owner.revoked_at !== null) {
      return deny("owner_revoked");
    }

    if (!owner.is_active) {
      return deny("owner_inactive");
    }

    return {
      ok: true,
      principal: Object.freeze({
        kind: "service_account",
        nhiId: account.id,
        tenantId: account.tenant_id,
        ownerAssignmentId: owner.id,
        ownerUserId: owner.user_id,
      }),
      contextRef: Object.freeze({
        kind: "service",
        serviceAccountId: account.id,
        tenantId: account.tenant_id,
        ownerAssignmentId: owner.id,
        credentialEpoch: account.credential_epoch,
      }),
    };
  } catch {
    return deny("reader_error");
  }
}

export async function resolveServiceAccountCeiling(
  nhi: ServiceAccountContextRef,
  deps: ServiceAccountDeps,
): Promise<ReadonlySet<Capability>> {
  const nothing = new Set<Capability>();

  try {
    const context = await resolveServiceAccountContext(
      nhi.serviceAccountId,
      nhi,
      deps,
    );

    if (
      !context.ok ||
      context.contextRef.ownerAssignmentId !== nhi.ownerAssignmentId
    ) {
      return nothing;
    }

    const { serviceAccountId, tenantId, ownerAssignmentId } =
      context.contextRef;

    const grants = ownGrantRow
      .array()
      .parse(await deps.reader.readOwnGrants(serviceAccountId, tenantId));

    if (
      grants.some(
        (grant) =>
          grant.service_account_id !== serviceAccountId ||
          grant.tenant_id !== tenantId,
      )
    ) {
      return nothing;
    }

    const owned = ownerCapabilities.parse(
      await deps.ownerCapabilities.readAssignmentCapabilities(
        ownerAssignmentId,
      ),
    );

    const now = deps.clock.now().getTime();

    if (Number.isNaN(now)) {
      return nothing;
    }

    const granted = new Set(
      grants
        .filter(({ expires_at: end }) => end === null || Date.parse(end) > now)
        .map(({ capability }) => capability),
    );

    return new Set(owned.filter((capability) => granted.has(capability)));
  } catch {
    return nothing;
  }
}
