import { parseSecurityScope, securityRestriction } from "./security-scope";
import {
  dataObject,
  fieldKey,
  fields,
  isBoolean,
  isCallable,
  isPredicateArray,
  parseBinding,
  reference,
  snapshotValue,
} from "./validation";

import type {
  HumanProjectionContext,
  ProjectionPredicate,
  ProjectionRecord,
  ProjectionValue,
  RowScope,
} from "./types";
import type { Surface } from "../field-policies/taxonomy";

export function subtract(
  input: {
    surface: Surface;
    row: ProjectionRecord;
    auth: HumanProjectionContext;
    scope?: RowScope;
  },
  removed: Set<string>,
): boolean {
  const { scope, auth, row } = input;

  if (!scope) {
    return false;
  }

  const anonymity = scope.anonymity;

  if (anonymity.kind === "applicable") {
    if (
      !["named", "anonymous", "unknown_offline"].includes(anonymity.intent) ||
      !["identity_restricted", "finance"].includes(anonymity.audience) ||
      !fields(anonymity.identityFields) ||
      !fieldKey(anonymity.identityField) ||
      !isBoolean(anonymity.identityRequired)
    ) {
      return false;
    }

    if (
      anonymity.identityRequired &&
      !reference(row[anonymity.identityField])
    ) {
      return false;
    }

    // A source cannot disguise a narrow purpose as finance handling.
    if (
      anonymity.audience === "finance" &&
      input.surface !== "mission_control"
    ) {
      return false;
    }

    if (
      anonymity.intent !== "named" &&
      anonymity.audience === "identity_restricted"
    ) {
      for (const key of anonymity.identityFields) {
        removed.add(key);
      }
    }
  }

  for (const restriction of [scope.flags, scope.state]) {
    if (restriction.kind === "not_applicable") {
      continue;
    }

    if (
      !isBoolean(restriction.refuse) ||
      !fields(restriction.removeFields) ||
      restriction.refuse
    ) {
      return false;
    }

    for (const key of restriction.removeFields) {
      removed.add(key);
    }
  }

  if (
    scope.state.kind === "applicable" &&
    !["open", "settled", "locked"].includes(scope.state.value)
  ) {
    return false;
  }

  const security = securityRestriction(scope.security, auth.binding);

  if (security.refuse) {
    return false;
  }

  for (const key of security.removeFields) {
    removed.add(key);
  }

  const facts = Object.freeze({ row, binding: auth.binding });

  for (const predicate of scope.predicates) {
    const result = snapshotValue(predicate(facts));

    if (!dataObject(result)) {
      return false;
    }

    const keys = Object.keys(result);

    if (result.kind === "refuse") {
      return false;
    }

    if (result.kind === "retain" && keys.length === 1) {
      continue;
    }

    if (
      result.kind !== "remove" ||
      keys.length !== 2 ||
      !fields(result.fields)
    ) {
      return false;
    }

    for (const key of result.fields) {
      removed.add(key);
    }
  }

  return true;
}

function ownScopeField<K extends keyof RowScope>(
  scope: RowScope,
  key: K,
): RowScope[K] {
  const descriptor = Object.getOwnPropertyDescriptor(scope, key);

  if (!descriptor || !("value" in descriptor)) {
    throw new Error("Missing scope fact");
  }

  return scope[key];
}

function isValidPredicateList(value: readonly ProjectionPredicate[]): boolean {
  return isPredicateArray(value) && value.every((entry) => isCallable(entry));
}

function parseLegalEntityScope(
  value: ProjectionValue,
): RowScope["legalEntity"] | null {
  if (!dataObject(value)) {
    return null;
  }

  if (value.kind === "not_applicable") {
    return Object.freeze({ kind: "not_applicable" });
  }

  if (
    value.kind === "applicable" &&
    reference(value.entityId) &&
    reference(value.scopeRevision)
  ) {
    return Object.freeze({
      kind: "applicable",
      entityId: value.entityId,
      scopeRevision: value.scopeRevision,
    });
  }

  return null;
}

function parseOwnershipScope(
  value: ProjectionValue,
): RowScope["ownership"] | null {
  if (!dataObject(value)) {
    return null;
  }

  if (value.kind === "not_applicable") {
    return Object.freeze({ kind: "not_applicable" });
  }

  if (value.kind === "applicable" && fieldKey(value.ownerField)) {
    return Object.freeze({
      kind: "applicable",
      ownerField: value.ownerField,
    });
  }

  return null;
}

function parseRelationshipScope(
  value: ProjectionValue,
): RowScope["relationship"] | null {
  if (!dataObject(value)) {
    return null;
  }

  if (value.kind === "not_applicable") {
    return Object.freeze({ kind: "not_applicable" });
  }

  if (
    value.kind === "applicable" &&
    reference(value.viewerId) &&
    reference(value.recordId) &&
    isBoolean(value.related)
  ) {
    return Object.freeze({
      kind: "applicable",
      viewerId: value.viewerId,
      recordId: value.recordId,
      related: value.related,
    });
  }

  return null;
}

function parseAnonymityScope(
  value: ProjectionValue,
): RowScope["anonymity"] | null {
  if (!dataObject(value)) {
    return null;
  }

  if (value.kind === "not_applicable") {
    return Object.freeze({ kind: "not_applicable" });
  }

  if (
    value.kind === "applicable" &&
    (value.intent === "named" ||
      value.intent === "anonymous" ||
      value.intent === "unknown_offline") &&
    (value.audience === "identity_restricted" ||
      value.audience === "finance") &&
    fields(value.identityFields) &&
    isBoolean(value.identityRequired) &&
    fieldKey(value.identityField)
  ) {
    return Object.freeze({
      kind: "applicable",
      intent: value.intent,
      audience: value.audience,
      identityFields: Object.freeze([...value.identityFields]),
      identityRequired: value.identityRequired,
      identityField: value.identityField,
    });
  }

  return null;
}

function parseFlagsScope(value: ProjectionValue): RowScope["flags"] | null {
  if (!dataObject(value)) {
    return null;
  }

  if (value.kind === "not_applicable") {
    return Object.freeze({ kind: "not_applicable" });
  }

  if (
    value.kind === "applicable" &&
    fields(value.removeFields) &&
    isBoolean(value.refuse)
  ) {
    return Object.freeze({
      kind: "applicable",
      removeFields: Object.freeze([...value.removeFields]),
      refuse: value.refuse,
    });
  }

  return null;
}

function parseStateScope(value: ProjectionValue): RowScope["state"] | null {
  if (!dataObject(value)) {
    return null;
  }

  if (value.kind === "not_applicable") {
    return Object.freeze({ kind: "not_applicable" });
  }

  if (
    value.kind === "applicable" &&
    (value.value === "open" ||
      value.value === "settled" ||
      value.value === "locked") &&
    fields(value.removeFields) &&
    isBoolean(value.refuse)
  ) {
    return Object.freeze({
      kind: "applicable",
      value: value.value,
      removeFields: Object.freeze([...value.removeFields]),
      refuse: value.refuse,
    });
  }

  return null;
}

/** All callback-visible data is copied/frozen. Functions remain subtractive trusted code. */
export function scopeSnapshot(
  scope: RowScope | undefined,
): RowScope | undefined {
  if (!scope) {
    return undefined;
  }

  const binding = parseBinding(snapshotValue(ownScopeField(scope, "binding")));

  const legalEntity = parseLegalEntityScope(
    snapshotValue(ownScopeField(scope, "legalEntity")),
  );

  const ownership = parseOwnershipScope(
    snapshotValue(ownScopeField(scope, "ownership")),
  );

  const relationship = parseRelationshipScope(
    snapshotValue(ownScopeField(scope, "relationship")),
  );

  const anonymity = parseAnonymityScope(
    snapshotValue(ownScopeField(scope, "anonymity")),
  );

  const flags = parseFlagsScope(snapshotValue(ownScopeField(scope, "flags")));

  const state = parseStateScope(snapshotValue(ownScopeField(scope, "state")));

  const security = Object.hasOwn(scope, "security")
    ? parseSecurityScope(snapshotValue(ownScopeField(scope, "security")))
    : undefined;

  const rawPredicates = ownScopeField(scope, "predicates");

  if (
    !binding ||
    !legalEntity ||
    !ownership ||
    !relationship ||
    !anonymity ||
    !flags ||
    !state ||
    security === null ||
    !isValidPredicateList(rawPredicates)
  ) {
    return undefined;
  }

  const snapshot = {
    binding,
    legalEntity,
    ownership,
    relationship,
    anonymity,
    flags,
    state,
    predicates: Object.freeze([...rawPredicates]),
  };

  return Object.freeze(security ? { ...snapshot, security } : snapshot);
}
