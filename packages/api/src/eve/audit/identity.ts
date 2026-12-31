import { verifiedAuditIdentityBrand } from "./brand";
import type { EveVerifiedAuditIdentity } from "./types";
import type { EveSessionIdentity } from "../session-ownership/types";
import type { AuthenticatedContext } from "@asym/auth/context";
import type { UserRole } from "@asym/database/types";

/**
 * The audit identity of a signed-in person acting in Eve's admin screens.
 * `platformOperator` is the result of the shared operator check
 * (`withOperation`'s `isPlatformOperator()`, AL-2675 WP2c): a confirmed
 * operator acts with the platform actor role, which Eve's SQL names
 * `super_admin` and judges by the operator list, and may name the tenant it
 * acts on, or none for a global action. Anyone else acts with their own role
 * in their own tenant. The membership role is never `super_admin`.
 */
export function createAdminEveAuditIdentity(
  auth: AuthenticatedContext,
  options?: { tenantId?: string; platformOperator?: boolean },
): EveVerifiedAuditIdentity {
  const operator = options?.platformOperator === true;

  return {
    [verifiedAuditIdentityBrand]: true,
    actorId: auth.userId,
    actorProfileId: auth.profileId,
    actorRole: operator ? "super_admin" : auth.role,
    identityMode: "admin",
    initiatorId: auth.userId,
    initiatorType: "authenticated_admin",
    tenantId: operator ? options?.tenantId : auth.tenantId,
  };
}

export function createServiceEveAuditIdentity(input: {
  serviceId: string;
  initiatorId: string;
  initiatorType: "admin" | "schedule" | "system";
  tenantId?: string;
}): EveVerifiedAuditIdentity {
  return {
    [verifiedAuditIdentityBrand]: true,
    actorId: input.serviceId,
    identityMode: "service",
    initiatorId: input.initiatorId,
    initiatorType: input.initiatorType,
    tenantId: input.tenantId,
  };
}

export function createGithubBotEveAuditIdentity(input: {
  botId: string;
  actorProfileId?: string;
  actorRole?: UserRole;
  initiatorId: string;
  initiatorType: "github_sender" | "schedule" | "system" | "webhook";
  tenantId?: string;
}): EveVerifiedAuditIdentity {
  return {
    [verifiedAuditIdentityBrand]: true,
    actorId: input.botId,
    actorProfileId: input.actorProfileId,
    actorRole: input.actorRole,
    identityMode: "github_bot",
    initiatorId: input.initiatorId,
    initiatorType: input.initiatorType,
    tenantId: input.tenantId,
  };
}

/**
 * Converts an already verified, branded Eve session identity into the audit
 * tracer's branded identity. No prompt or tool input participates in this
 * conversion; tenant and actor scope remain those established by #426.
 */
export function createSessionEveAuditIdentity(
  identity: EveSessionIdentity,
): EveVerifiedAuditIdentity {
  return {
    [verifiedAuditIdentityBrand]: true,
    actorId: identity.actorId,
    actorProfileId:
      identity.identityMode === "admin" ? identity.actorProfileId : undefined,
    actorRole:
      identity.identityMode === "admin" ? identity.actorRole : undefined,
    identityMode: identity.identityMode,
    initiatorId: identity.initiatorId,
    initiatorType: identity.initiatorType,
    tenantId: identity.tenantId,
  };
}
