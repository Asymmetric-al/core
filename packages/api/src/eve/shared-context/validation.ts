import { eveSharedContextWriteSchema } from "./schema";
import { isPlainObject, isString } from "../value-guards";

import type {
  EveSharedContextClaim,
  EveSharedContextConflict,
  EveSharedContextRisk,
} from "./types";
import type { EveSpecialistId } from "../subagent-catalog/types";
import { toJson } from "@asym/database/types";
import type { Json } from "@asym/database/types";

// The shared-context contract forbids "secrets, credentials, payment data,
// donor/customer PII, private keys, one-time codes, sensitive tenant facts, raw
// production records, or unredacted logs"
// (openspec/specs/eve-subagent-catalog-shared-run-context/spec.md). The last
// three categories need their own patterns; the rest are covered above them.
const FORBIDDEN_KEY_PATTERN =
  /(?:authorization|cookie|credential|cvv|donor|customer|email|environment|otp|password|payment|private[_ -]?key|production[_ -]?(?:data|record|row)|raw[_ -]?(?:log|record|row)|secret|service[_ -]?role|ssn|tenant|token|unredacted)/iu;

const FORBIDDEN_VALUE_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/u,
  /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{12,}\b/u,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/u,
  /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/iu,
  /\b(?:\d[ -]*?){13,19}\b/u,
  /\b(?:otp|one[- ]time code)\b\s*[:=]?\s*\d{4,8}\b/iu,
] as const;

export interface EvePreparedSharedContextClaim {
  claim: EveSharedContextClaim;
  conflict?: EveSharedContextConflict;
}

export class EveSharedContextValidationError extends Error {
  readonly code: "forbidden_sensitive_content" | "invalid_context_write";

  constructor(
    code: "forbidden_sensitive_content" | "invalid_context_write",
    message: string,
  ) {
    super(message);
    this.code = code;
    this.name = "EveSharedContextValidationError";
  }
}

function containsForbiddenContent(
  value: Json | undefined,
  key?: string,
): boolean {
  if (key && FORBIDDEN_KEY_PATTERN.test(key)) {
    return true;
  }

  if (isString(value)) {
    return FORBIDDEN_VALUE_PATTERNS.some((pattern) => pattern.test(value));
  }

  if (Array.isArray(value)) {
    return value.some((entry) => containsForbiddenContent(entry));
  }

  if (isPlainObject(value)) {
    return Object.entries(value).some(([entryKey, entry]) =>
      containsForbiddenContent(entry, entryKey),
    );
  }

  return false;
}

function highestRisk(
  left: EveSharedContextRisk,
  right: EveSharedContextRisk,
): EveSharedContextRisk {
  const order: EveSharedContextRisk[] = ["low", "medium", "high", "protected"];

  return order.indexOf(left) >= order.indexOf(right) ? left : right;
}

export function prepareEveSharedContextClaim(input: {
  accountableRunId: string;
  existingClaims: EveSharedContextClaim[];
  now?: Date;
  rootSessionId: string;
  sessionId: string;
  tenantId: string;
  write: unknown;
  writerSubagentId: EveSpecialistId;
}): EvePreparedSharedContextClaim {
  const parsed = eveSharedContextWriteSchema.safeParse(input.write);

  if (!parsed.success) {
    throw new EveSharedContextValidationError(
      "invalid_context_write",
      "Shared context requires the complete versioned attribution schema.",
    );
  }

  const contentToValidate = { ...parsed.data, relatedClaimIds: [] };

  if (containsForbiddenContent(toJson(contentToValidate))) {
    throw new EveSharedContextValidationError(
      "forbidden_sensitive_content",
      "Sensitive content is forbidden in shared run context.",
    );
  }

  const now = (input.now ?? new Date()).toISOString();

  const claim: EveSharedContextClaim = {
    ...parsed.data,
    id: crypto.randomUUID(),
    tenantId: input.tenantId,
    rootSessionId: input.rootSessionId,
    sessionId: input.sessionId,
    accountableRunId: input.accountableRunId,
    writerSubagentId: input.writerSubagentId,
    createdAt: now,
  };

  const related = input.existingClaims.filter((candidate) =>
    claim.relatedClaimIds.includes(candidate.id),
  );

  if (
    claim.relationship !== "independent" &&
    (related.length !== claim.relatedClaimIds.length ||
      related.some(
        (candidate) =>
          candidate.fieldPath !== claim.fieldPath ||
          candidate.rootSessionId !== claim.rootSessionId ||
          candidate.tenantId !== claim.tenantId,
      ))
  ) {
    throw new EveSharedContextValidationError(
      "invalid_context_write",
      "A relationship may reference only visible claims for the same field and run.",
    );
  }

  if (claim.relationship !== "contradicts") {
    return { claim };
  }

  let risk = claim.risk;

  for (const candidate of related) {
    risk = highestRisk(risk, candidate.risk);
  }

  return {
    claim,
    conflict: {
      id: crypto.randomUUID(),
      tenantId: input.tenantId,
      rootSessionId: input.rootSessionId,
      fieldPath: claim.fieldPath,
      claimIds: [...new Set([...claim.relatedClaimIds, claim.id])],
      risk,
      createdAt: now,
    },
  };
}

export function hasBlockingEveSharedContextConflict(input: {
  conflicts: (EveSharedContextConflict & { resolution?: { id: string } })[];
  fieldPaths: readonly string[];
}): boolean {
  return input.conflicts.some(
    (conflict) =>
      input.fieldPaths.includes(conflict.fieldPath) &&
      !conflict.resolution &&
      (conflict.risk === "high" || conflict.risk === "protected"),
  );
}
