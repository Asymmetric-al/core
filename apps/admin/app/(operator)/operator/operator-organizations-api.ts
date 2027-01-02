"use client";

import {
  operatorOrganizationsAnswerSchema,
  organizationStatusAnswerSchema,
  organizationStatusRefusalSchema,
} from "@asym/api/operator/tenant-answers";
import type { OrganizationStatus } from "@asym/api/operator/tenant-answers";
import { ownApiFetch } from "@asym/database/own-api";

import {
  readRoute,
  RefusedWrite,
  writeRouteWithRefusal,
} from "@/features/mission-control/route-answer";

export const ORGANIZATIONS_UNREAD = "The organizations couldn’t be read.";

const STATUS_UNCONFIRMED =
  "Its answer didn’t arrive, so the change isn’t confirmed. The stored status is being read again. Check it before you try again.";

export const operatorOrganizationsKey = ["operator", "organizations"] as const;

export function readOperatorOrganizations(search: string) {
  return readRoute(
    () =>
      ownApiFetch(
        `/api/operator/tenants?search=${encodeURIComponent(search)}`,
        {
          method: "GET",
          credentials: "same-origin",
          headers: { Accept: "application/json" },
        },
      ),
    operatorOrganizationsAnswerSchema,
    { refused: ORGANIZATIONS_UNREAD, unread: ORGANIZATIONS_UNREAD },
  );
}

export function changeOrganizationStatus({
  tenantId,
  status,
  reason,
}: {
  tenantId: string;
  status: OrganizationStatus;
  reason: string;
}) {
  return writeRouteWithRefusal(
    () =>
      ownApiFetch(
        `/api/operator/tenants/${encodeURIComponent(tenantId)}/status`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ status, reason }),
        },
      ),
    organizationStatusAnswerSchema,
    organizationStatusRefusalSchema,
    {
      refused: "The status couldn’t be changed.",
      unknown: STATUS_UNCONFIRMED,
    },
  );
}

export function isSessionRefusedRead(error: Error) {
  return (
    "status" in error &&
    (error.status === 401 || error.status === 403 || error.status === 404)
  );
}

export function isSessionRefusedWrite(error: Error) {
  return (
    error instanceof RefusedWrite &&
    (error.status === 401 || error.status === 403)
  );
}
