import type { RequestSessionClient } from "../../shared/request-session-client";
import type { MembershipRole, UserRole } from "@asym/database/types";

export const verifiedEveSessionIdentityBrand = Symbol(
  "eve.verifiedSessionIdentity",
);

interface EveSessionIdentityBase {
  readonly [verifiedEveSessionIdentityBrand]: true;
  actorId: string;
  identityMode: "admin" | "service";
  initiatorId: string;
  initiatorType: "admin" | "authenticated_admin" | "schedule" | "system";
  tenantId: string;
}

export interface EveAdminSessionIdentity extends EveSessionIdentityBase {
  /** The staff row the session acts under carries the tenant-administrator flag (AL-2675). */
  activeAssignmentId?: string;
  actorIsTenantAdmin: boolean;
  actorMembershipRoles: MembershipRole[];
  actorProfileId: string;
  actorRole: UserRole;
  identityMode: "admin";
  initiatorType: "authenticated_admin";
}

export interface EveServiceSessionIdentity extends EveSessionIdentityBase {
  actorProfileId?: never;
  actorRole?: never;
  identityMode: "service";
  initiatorType: "admin" | "schedule" | "system";
}

export type EveSessionIdentity =
  | EveAdminSessionIdentity
  | EveServiceSessionIdentity;

export type EveAdminIdentityResolution =
  | { ok: false; reason: "forbidden" | "unauthenticated" }
  | {
      ok: true;
      identity: EveAdminSessionIdentity;
      sessionClient?: RequestSessionClient;
      sessionRequest?: Request;
    };

export interface EveSessionAuthSnapshot {
  attributes: Readonly<Record<string, string | readonly string[]>>;
  authenticator: string;
  principalId: string;
  principalType: string;
}

export interface EveSessionOwnershipRecord {
  actorId: string;
  actorProfileId?: string;
  actorRole?: string;
  identityMode: "admin" | "service";
  initiatorId: string;
  initiatorType: string;
  sessionId: string;
  tenantId: string;
}
