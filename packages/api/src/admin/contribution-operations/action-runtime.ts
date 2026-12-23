/**
 * Shared runtime for the Contribution command executor.
 *
 * HTTP and stored correction requests still carry `actionType` plus a JSON
 * payload bag. Adapters parse that bag into `ContributionCommand` at the Core
 * seam; these helpers keep permission, normalize, approval, and audit
 * locality in one module so action handlers do not re-learn it.
 */

import { createHash } from "node:crypto";

import {
  correctionRequiresApproval,
  resolveCorrectionApprovalPolicy,
} from "./approval-policy";
import { serializeContributionCommand, withCommandPayload } from "./command";
import type { ContributionCommandExtras } from "./command";
import {
  REQUEST_CORRECTION_CAPABILITY,
  directContributionCapabilityForAction,
  isProviderGranularContributionAction,
} from "./permissions";
import { ApiHttpError } from "../../shared/http-errors";
import {
  asString,
  isObjectValue,
  isRecord,
  isText,
} from "../../shared/json-coerce";

import type { Json } from "@asym/database/types";
import type {
  ContributionActionDependencies,
  ContributionActionPolicy,
  ContributionActionType,
  ContributionCorrectionRecordInput,
  ContributionOperationAuditEventInput,
  ExecuteContributionActionInput,
} from "./types";

export function commandActionType(
  input: Pick<ExecuteContributionActionInput, "command">,
): ContributionActionType {
  return input.command.type;
}

export function commandPayload(
  input: Pick<ExecuteContributionActionInput, "command">,
) {
  return serializeContributionCommand(input.command);
}

export function requireDependency<
  TKey extends keyof ContributionActionDependencies,
  TContribution = unknown,
>(
  dependencies: ContributionActionDependencies<TContribution> | undefined,
  key: TKey,
): NonNullable<ContributionActionDependencies<TContribution>[TKey]> {
  const dependency = dependencies?.[key];

  if (!dependency) {
    throw new ApiHttpError(
      501,
      `Contribution operation dependency missing: ${key}`,
    );
  }

  return dependency;
}

export function requireNonEmptyString(
  value: string | null | undefined,
  key: string,
): string {
  const trimmedValue = isText(value) ? value.trim() : "";

  if (trimmedValue.length === 0) {
    throw new ApiHttpError(400, `${key} is required.`);
  }

  return trimmedValue;
}

export function requireStringPayload(
  payload: ContributionCommandExtras | undefined,
  key: string,
): string {
  const value = payload?.[key];

  return requireNonEmptyString(isText(value) ? value : null, key);
}

function normalizeOptionalStringValue(
  value: string | null | undefined,
  key: string,
): string | null | undefined {
  if (value === null || value === undefined) {
    return value;
  }

  const trimmedValue = value.trim();

  if (trimmedValue.length === 0) {
    throw new ApiHttpError(400, `${key} is required.`);
  }

  return trimmedValue;
}

function normalizeStringPayloadField(
  payload: ReturnType<typeof commandPayload>,
  key: string,
) {
  if (!(key in payload)) {
    return payload;
  }

  const normalizedValue = requireStringPayload(payload, key);

  if (payload[key] === normalizedValue) {
    return payload;
  }

  return {
    ...payload,
    [key]: normalizedValue,
  };
}

function normalizeActionPayload(input: ExecuteContributionActionInput) {
  let normalizedPayload = commandPayload(input);

  if (
    commandActionType(input) === "resend_receipt" ||
    commandActionType(input) === "approve_staged_gift"
  ) {
    normalizedPayload = normalizeStringPayloadField(
      normalizedPayload,
      "stagedGiftId",
    );
  }

  if (commandActionType(input) === "donor_relink") {
    normalizedPayload = normalizeStringPayloadField(
      normalizedPayload,
      "donorId",
    );
  }

  return normalizedPayload;
}

export function normalizeActionInput<TContribution>(
  input: ExecuteContributionActionInput<TContribution>,
): ExecuteContributionActionInput<TContribution> {
  const payload = normalizeActionPayload(input);

  return {
    ...input,
    stagedGiftId: normalizeOptionalStringValue(
      input.stagedGiftId,
      "stagedGiftId",
    ),
    command: withCommandPayload(input.command, payload),
  };
}

export function assertReasonAndConfirmation(
  input: Pick<
    ExecuteContributionActionInput,
    "reason" | "confirmationToken" | "command"
  >,
  policy: ContributionActionPolicy,
) {
  if (policy.requiresReason && !input.reason?.trim()) {
    throw new ApiHttpError(
      400,
      `A reason is required for ${commandActionType(input)}.`,
    );
  }

  if (policy.requiresConfirmation && !input.confirmationToken?.trim()) {
    throw new ApiHttpError(
      400,
      `A confirmation token is required for ${commandActionType(input)}.`,
    );
  }
}

const LEGACY_MANAGE_PERMISSION = "finance:manage_contributions" as const;

function hasLegacyManagePermission(
  input: Pick<ExecuteContributionActionInput, "actorPermissions">,
): boolean {
  return input.actorPermissions.includes(LEGACY_MANAGE_PERMISSION);
}

function hasActorCapability(
  input: Pick<ExecuteContributionActionInput, "actorCapabilities">,
  capability: string,
): boolean {
  return (input.actorCapabilities ?? []).includes(capability);
}

function legacyManageCoversDirectAction(
  actionType: ContributionActionType,
): boolean {
  return !isProviderGranularContributionAction(actionType);
}

function hasLegacyDirectActionPermission(
  input: Pick<ExecuteContributionActionInput, "actorPermissions" | "command">,
): boolean {
  return (
    legacyManageCoversDirectAction(commandActionType(input)) &&
    hasLegacyManagePermission(input)
  );
}

export function isCorrectionAction(
  actionType: ContributionActionType,
): boolean {
  return (
    actionType === "amount_correction" ||
    actionType === "designation_correction" ||
    actionType === "fund_correction" ||
    actionType === "allocation_correction" ||
    actionType === "receipt_correction" ||
    actionType === "statement_correction" ||
    actionType === "payment_state_correction"
  );
}

export function isApprovalRequestAction(
  actionType: ContributionActionType,
): boolean {
  return isCorrectionAction(actionType);
}

export function assertActorPermissions(
  input: Pick<
    ExecuteContributionActionInput,
    "actorPermissions" | "actorCapabilities" | "command"
  >,
  options: { requiresApproval: boolean },
) {
  if (hasLegacyDirectActionPermission(input)) {
    return;
  }

  const directCapability = directContributionCapabilityForAction(
    commandActionType(input),
  );

  if (hasActorCapability(input, directCapability)) {
    const granularProviderAction = isProviderGranularContributionAction(
      commandActionType(input),
    );

    if (
      granularProviderAction &&
      options.requiresApproval &&
      !hasActorCapability(input, REQUEST_CORRECTION_CAPABILITY)
    ) {
      throw new ApiHttpError(
        403,
        `Forbidden: requires ${REQUEST_CORRECTION_CAPABILITY}`,
      );
    }

    return;
  }

  if (isProviderGranularContributionAction(commandActionType(input))) {
    throw new ApiHttpError(403, `Forbidden: requires ${directCapability}`);
  }

  if (isApprovalRequestAction(commandActionType(input))) {
    if (
      options.requiresApproval &&
      hasActorCapability(input, REQUEST_CORRECTION_CAPABILITY)
    ) {
      return;
    }

    throw new ApiHttpError(
      403,
      `Forbidden: requires ${
        options.requiresApproval
          ? REQUEST_CORRECTION_CAPABILITY
          : directCapability
      }`,
    );
  }

  throw new ApiHttpError(403, `Forbidden: requires ${directCapability}`);
}

export function assertCanExecuteDirectly(
  input: ExecuteContributionActionInput,
  capability: string,
) {
  if (hasLegacyDirectActionPermission(input)) {
    return;
  }

  if (hasActorCapability(input, capability)) {
    return;
  }

  throw new ApiHttpError(403, `Forbidden: requires ${capability}`);
}

export async function loadCanonicalContribution<TContribution>(
  input: ExecuteContributionActionInput<TContribution>,
): Promise<TContribution> {
  const loadContributionDetail = requireDependency(
    input.dependencies,
    "loadContributionDetail",
  );

  return await loadContributionDetail({
    tenantId: input.tenantId,
    contributionId: input.contributionId,
  });
}

interface ContributionWithStagedGift {
  revision?: unknown;
  stagedGift: { id: string };
}

function hasCanonicalStagedGift(
  contribution: unknown,
): contribution is ContributionWithStagedGift {
  if (!isObjectValue(contribution) || !("stagedGift" in contribution)) {
    return false;
  }

  const { stagedGift } = contribution;

  return (
    isObjectValue(stagedGift) && "id" in stagedGift && isText(stagedGift.id)
  );
}

export async function assertStagedGiftBelongsToContribution<TContribution>(
  input: ExecuteContributionActionInput<TContribution>,
  stagedGiftId: string,
): Promise<TContribution & ContributionWithStagedGift> {
  const canonicalContribution = await loadCanonicalContribution(input);

  if (
    !hasCanonicalStagedGift(canonicalContribution) ||
    (asString(canonicalContribution.stagedGift.id)?.trim() ?? null) !==
      stagedGiftId
  ) {
    throw new ApiHttpError(404, "Staged gift not found for contribution.");
  }

  return canonicalContribution;
}

const STALE_REVISION_MESSAGE =
  "This gift changed since you loaded it. Reload the latest detail, review the changes, and submit the action again.";

/**
 * Stale-save protection (ADR-CD-022) for actions without their own revision
 * gate. Correction, refund, and provider paths compare revisions in their
 * dedicated flows; the staged-gift actions (resend receipt, approve, retry)
 * enforce the same contract here so a client that pinned a revision gets the
 * 409 recovery instead of acting on detail it never reviewed. The check is
 * skipped when the canonical loader does not expose a revision — the
 * production Supabase read model always does.
 */
export function assertExpectedRevisionMatches(
  input: Pick<ExecuteContributionActionInput, "expectedRevision">,
  contribution: { revision?: unknown } | null | undefined,
) {
  if (
    !input.expectedRevision ||
    !isObjectValue(contribution) ||
    !("revision" in contribution)
  ) {
    return;
  }

  const revision = contribution.revision;
  const currentRevision = isText(revision) ? asString(revision) : null;

  if (currentRevision !== null && input.expectedRevision !== currentRevision) {
    throw new ApiHttpError(409, STALE_REVISION_MESSAGE);
  }
}

export function auditInput(
  input: ExecuteContributionActionInput,
  extra: Partial<ContributionOperationAuditEventInput> = {},
): ContributionOperationAuditEventInput {
  return {
    tenantId: input.tenantId,
    actorProfileId: input.actorProfileId,
    contributionId: input.contributionId,
    stagedGiftId: input.stagedGiftId ?? null,
    actionType: commandActionType(input),
    sourceSurface: input.sourceSurface,
    reason: input.reason ?? null,
    downstreamEffects: {},
    ...extra,
  };
}

export async function appendAuditEvent(
  input: ExecuteContributionActionInput,
  event: ContributionOperationAuditEventInput,
): Promise<string> {
  const append = requireDependency(input.dependencies, "appendAuditEvent");

  return await append(event);
}

export async function createCorrectionRecord(
  input: ExecuteContributionActionInput,
  correction: ContributionCorrectionRecordInput,
): Promise<string> {
  const create = requireDependency(
    input.dependencies,
    "createCorrectionRecord",
  );

  return await create(correction);
}

export function correctionInput(
  input: ExecuteContributionActionInput,
  extra: Partial<ContributionCorrectionRecordInput> = {},
): ContributionCorrectionRecordInput {
  if (!input.reason?.trim()) {
    throw new ApiHttpError(
      400,
      `A reason is required for ${commandActionType(input)}.`,
    );
  }

  return {
    tenantId: input.tenantId,
    contributionId: input.contributionId,
    stagedGiftId: input.stagedGiftId ?? null,
    actorProfileId: input.actorProfileId,
    sourceSurface: input.sourceSurface,
    correctionType: commandActionType(input),
    status: "applied",
    reason: input.reason,
    ...extra,
  };
}

export function requiresCorrectionApproval(
  input: ExecuteContributionActionInput,
) {
  const approvalPolicy =
    input.approvalPolicy ?? resolveCorrectionApprovalPolicy(null);

  return correctionRequiresApproval({
    actionType: commandActionType(input),
    policy: approvalPolicy,
    actorCapabilities: input.actorCapabilities ?? [],
  });
}

export function stableSerialize(
  value: Json | ContributionCommandExtras | unknown[] | undefined,
): string {
  if (value === undefined) {
    return '"__undefined__"';
  }

  if (!isObjectValue(value)) {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    const items = value.map((item) => {
      if (item === undefined) {
        return '"__undefined__"';
      }

      return isRecord(item) || Array.isArray(item)
        ? stableSerialize(item)
        : JSON.stringify(item);
    });

    return `[${items.join(",")}]`;
  }

  const entries: [string, unknown][] = Object.entries(value);

  const serializedEntries = entries
    .filter(([, entryValue]) => entryValue !== undefined)
    .sort(([leftKey], [rightKey]) => leftKey.localeCompare(rightKey))
    .map(([key, entryValue]) => {
      const serialized =
        isRecord(entryValue) || Array.isArray(entryValue)
          ? stableSerialize(entryValue)
          : JSON.stringify(entryValue);

      return `${JSON.stringify(key)}:${serialized}`;
    });

  return `{${serializedEntries.join(",")}}`;
}

function stableFingerprint(
  value: ReturnType<typeof directMutationIdempotencyContext>,
): string {
  return createHash("sha256")
    .update(stableSerialize(value))
    .digest("hex")
    .slice(0, 32);
}

export function normalizedToken(
  value: string | null | undefined,
): string | null {
  const trimmedValue = value?.trim();

  return trimmedValue || null;
}

function directMutationIdempotencyContext(
  input: ExecuteContributionActionInput,
) {
  return {
    confirmationToken: normalizedToken(input.confirmationToken),
    payload: commandPayload(input),
  };
}

export function providerIdempotencyKey(
  input: ExecuteContributionActionInput,
): string {
  const explicitIdempotencyKey = normalizedToken(input.idempotencyKey);

  if (explicitIdempotencyKey) {
    return explicitIdempotencyKey;
  }

  if (normalizedToken(input.confirmationToken)) {
    return [
      "contribution-action",
      input.tenantId,
      input.contributionId,
      commandActionType(input),
      `confirmation-${stableFingerprint(directMutationIdempotencyContext(input))}`,
    ].join("/");
  }

  throw new ApiHttpError(
    400,
    `An idempotency key is required for ${commandActionType(input)}.`,
  );
}
