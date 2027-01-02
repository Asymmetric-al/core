import { LOCKED_ROOM_FIELDS } from "@asym/lib/locked-room";

import { SECURITY_LEVELS, securityLevelRank } from "./security-level";
import { dataObject, fields, isBoolean, reference } from "./validation";

import type {
  FieldRestriction,
  IdentityAccess,
  ProjectionBinding,
  ProjectionValue,
  SecurityScope,
} from "./types";

const GRANT_STATES = [
  "requested",
  "granted",
  "denied",
  "expired",
  "revoked",
] as const;

const WORKER_ONLY_FIELDS = LOCKED_ROOM_FIELDS.filter(
  (field) => field !== "legal_name",
);

const NO_SCOPE: FieldRestriction = Object.freeze({
  removeFields: Object.freeze(WORKER_ONLY_FIELDS),
  refuse: false,
});

function isLevelFact(value: ProjectionValue): value is string | null {
  return value === null || typeof value === "string";
}

function parseAccess(value: ProjectionValue): IdentityAccess | null {
  if (!dataObject(value)) {
    return null;
  }

  if (value.kind === "none") {
    return Object.freeze({ kind: "none" });
  }

  const { principalId, tenantId } = value;

  if (!reference(principalId) || !reference(tenantId)) {
    return null;
  }

  if (value.kind === "clearance" && isBoolean(value.active)) {
    return Object.freeze({
      kind: "clearance",
      principalId,
      tenantId,
      active: value.active,
    });
  }

  const state = GRANT_STATES.find((known) => known === value.state);

  if (
    value.kind === "grant" &&
    state &&
    reference(value.recordId) &&
    isBoolean(value.membershipActive) &&
    (value.expiresAt === null || reference(value.expiresAt)) &&
    reference(value.evaluatedAt)
  ) {
    return Object.freeze({
      kind: "grant",
      principalId,
      tenantId,
      recordId: value.recordId,
      state,
      membershipActive: value.membershipActive,
      expiresAt: value.expiresAt,
      evaluatedAt: value.evaluatedAt,
    });
  }

  return null;
}

function parseTeam(
  value: ProjectionValue,
): Extract<SecurityScope, { kind: "applicable" }>["team"] | null {
  if (!dataObject(value)) {
    return null;
  }

  if (value.kind === "not_applicable") {
    return Object.freeze({ kind: "not_applicable" });
  }

  return value.kind === "applicable" && isBoolean(value.related)
    ? Object.freeze({ kind: "applicable", related: value.related })
    : null;
}

export function parseSecurityScope(
  value: ProjectionValue,
): SecurityScope | null {
  if (!dataObject(value)) {
    return null;
  }

  if (value.kind === "not_applicable") {
    return Object.freeze({ kind: "not_applicable" });
  }

  const { level } = value;
  const ceiling = SECURITY_LEVELS.find((known) => known === value.ceiling);
  const team = parseTeam(value.team);
  const access = parseAccess(value.access);

  if (
    value.kind !== "applicable" ||
    !isLevelFact(level) ||
    !ceiling ||
    !team ||
    !access ||
    !fields(value.removeFields) ||
    !isBoolean(value.refuse)
  ) {
    return null;
  }

  return Object.freeze({
    kind: "applicable",
    level,
    ceiling,
    team,
    access,
    removeFields: Object.freeze([...value.removeFields]),
    refuse: value.refuse,
  });
}

function hasLiveAccess(
  access: IdentityAccess,
  binding: ProjectionBinding,
): boolean {
  if (
    access.kind === "none" ||
    binding.surface !== "mission_control" ||
    access.principalId !== binding.principalId ||
    access.tenantId !== binding.tenantId
  ) {
    return false;
  }

  if (access.kind === "clearance") {
    return access.active;
  }

  const evaluatedAt = Date.parse(access.evaluatedAt);

  return (
    access.state === "granted" &&
    access.membershipActive &&
    access.recordId === binding.recordId &&
    Number.isFinite(evaluatedAt) &&
    (access.expiresAt === null || Date.parse(access.expiresAt) > evaluatedAt)
  );
}

export function securityRestriction(
  scope: SecurityScope | undefined,
  binding: ProjectionBinding,
): FieldRestriction {
  if (!scope || scope.kind === "not_applicable") {
    return NO_SCOPE;
  }

  if (hasLiveAccess(scope.access, binding)) {
    return { removeFields: [], refuse: false };
  }

  const inScope =
    securityLevelRank(scope.level) <= securityLevelRank(scope.ceiling) &&
    (scope.team.kind === "not_applicable" || scope.team.related);

  return {
    removeFields: inScope
      ? LOCKED_ROOM_FIELDS
      : [...LOCKED_ROOM_FIELDS, ...scope.removeFields],
    refuse: !inScope && scope.refuse,
  };
}
