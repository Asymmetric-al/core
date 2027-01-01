import { membershipHasCapability } from "@asym/auth/context";

import { isPlainObject, isString } from "../../../lib/value-guards";

import type { StaffSubrole } from "@asym/database/types";
import type { PayloadRequest } from "payload";

export const PRINCIPAL_LINKS_SLUG = "principal-links";

export type CmsActor = {
  siteId?: string | null;
  userId: string;
  tenantId: string;
  assignmentId: string;
  staffRole: StaffSubrole | null;
  isTenantAdmin: boolean;
};

type TenantContext = {
  isAuthenticated: boolean;
  userId: string | null;
  tenantId: string | null;
  assignmentId: string | null;
  staffRole: StaffSubrole | null;
  isTenantAdmin: boolean;
};

function isNonEmptyString(value: unknown): value is string {
  return isString(value) && value.length > 0;
}

function isStaffSubrole(value: unknown): value is StaffSubrole {
  return (
    value === "finance" ||
    value === "mobilizer" ||
    value === "development" ||
    value === "hr" ||
    value === "member_care"
  );
}

export function getTenantContext(req: PayloadRequest): TenantContext {
  const user: unknown = req.user ?? null;

  if (!isPlainObject(user)) {
    return {
      isAuthenticated: false,
      userId: null,
      tenantId: null,
      assignmentId: null,
      staffRole: null,
      isTenantAdmin: false,
    };
  }

  const userId = "id" in user && isNonEmptyString(user.id) ? user.id : null;

  const tenantId =
    "tenantId" in user && isNonEmptyString(user.tenantId)
      ? user.tenantId
      : null;

  const assignmentId =
    "assignmentId" in user && isNonEmptyString(user.assignmentId)
      ? user.assignmentId
      : null;

  const staffRole =
    "staffRole" in user && isStaffSubrole(user.staffRole)
      ? user.staffRole
      : null;

  const isTenantAdmin = "isTenantAdmin" in user && user.isTenantAdmin === true;

  return {
    isAuthenticated: userId !== null,
    userId,
    tenantId,
    assignmentId,
    staffRole,
    isTenantAdmin,
  };
}

export function outsideWebsite(actor: CmsActor, siteId: string) {
  return actor.siteId !== undefined && actor.siteId !== siteId;
}

export function readCmsActor(req: PayloadRequest): CmsActor | null {
  const user: unknown = req.user ?? null;

  if (
    !isPlainObject(user) ||
    !("collection" in user) ||
    user.collection !== PRINCIPAL_LINKS_SLUG
  ) {
    return null;
  }

  const context = getTenantContext(req);

  if (!context.userId || !context.tenantId || !context.assignmentId) {
    return null;
  }

  return {
    userId: context.userId,
    ...("siteId" in user
      ? { siteId: isNonEmptyString(user.siteId) ? user.siteId : null }
      : undefined),
    tenantId: context.tenantId,
    assignmentId: context.assignmentId,
    staffRole: context.staffRole,
    isTenantAdmin: context.isTenantAdmin,
  };
}

export function canEditWebStudio(actor: CmsActor | null): actor is CmsActor {
  return (
    actor !== null &&
    membershipHasCapability(
      {
        tenantId: actor.tenantId,
        role: "staff",
        staffRole: actor.staffRole,
        isActive: true,
        isTenantAdmin: actor.isTenantAdmin,
      },
      "web_studio.edit",
    )
  );
}

export function readEditingActor(req: PayloadRequest): CmsActor | null {
  const actor = readCmsActor(req);

  return canEditWebStudio(actor) ? actor : null;
}

export function canPublishWebStudio(actor: CmsActor | null): actor is CmsActor {
  return (
    actor !== null &&
    membershipHasCapability(
      {
        tenantId: actor.tenantId,
        role: "staff",
        staffRole: actor.staffRole,
        isActive: true,
        isTenantAdmin: actor.isTenantAdmin,
      },
      "web_studio.publish",
    )
  );
}

export function readPublishingActor(req: PayloadRequest): CmsActor | null {
  const actor = readCmsActor(req);

  return canPublishWebStudio(actor) ? actor : null;
}
