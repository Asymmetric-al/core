import { z } from "zod";

import { provesRollback } from "../../shared/command-outcome";
import { accountingBlockSchema } from "./answer";
import { booksStaleRow } from "./books-rows";
import {
  policyConfirmedRow,
  policyRefusedRow,
  policyStaleRow,
  setupNotStartedRow,
} from "./policy-rows";

import type { Json } from "@asym/database/types";
import type {
  AccountingBlock,
  PolicyBlock,
  PolicyConfirmed,
  PolicyRefusal,
} from "./answer";

export type NotFound = { readonly outcome: "not_permitted_or_not_found" };

export type SemanticConflict = { readonly outcome: "semantic_conflict" };

export type Blocked = {
  readonly outcome: "blocked";
  readonly reason: AccountingBlock;
};

export type Unavailable = {
  readonly outcome: "unavailable";
  readonly cause: unknown;
};

export type Unconfirmed = {
  readonly outcome: "unconfirmed";
  readonly cause: unknown;
};

export type PolicyBlocked = {
  readonly outcome: "blocked";
  readonly reason: PolicyBlock;
};

export type ChangeResult<
  Changed,
  Refusal extends string,
  Block extends string = PolicyBlock,
> =
  | Changed
  | { readonly outcome: "stale" }
  | SemanticConflict
  | {
      readonly outcome: "invalid";
      readonly reason?: Refusal;
      readonly line?: number | undefined;
    }
  | { readonly outcome: "blocked"; readonly reason: Block }
  | NotFound
  | Unavailable
  | Unconfirmed;

export const SETUP_NOT_STARTED: PolicyBlocked = {
  outcome: "blocked",
  reason: "setup_not_started",
};

export const NOT_FOUND: NotFound = { outcome: "not_permitted_or_not_found" };

export const scopeSchema = z.strictObject({
  legalEntityId: z.guid().optional(),
});

export const recordSchema = z.record(z.string(), z.unknown());

export const semanticConflictRow = z.object({
  outcome: z.literal("semantic_conflict"),
});

export const blockedRow = z.object({ outcome: accountingBlockSchema });

export const missingRow = z.object({ outcome: z.literal("not_found") });

export function refusalOf(data: Json): Blocked | NotFound | null {
  const blocked = blockedRow.safeParse(data);

  if (blocked.success) {
    return { outcome: "blocked", reason: blocked.data.outcome };
  }

  return missingRow.safeParse(data).success ? NOT_FOUND : null;
}

export function failureOf(error: {
  code: string;
  hint: string;
}): NotFound | Unavailable | Unconfirmed {
  if (error.code === "42501" && !error.hint) {
    return NOT_FOUND;
  }

  return provesRollback(error.code)
    ? { outcome: "unavailable", cause: error }
    : { outcome: "unconfirmed", cause: error };
}

export const readFailureOf = (error: {
  code: string;
  hint: string;
}): NotFound | Unavailable =>
  error.code === "42501" && !error.hint
    ? NOT_FOUND
    : { outcome: "unavailable", cause: error };

export type FoundResult<Found> =
  | { readonly outcome: "found"; readonly found: Found }
  | PolicyBlocked
  | NotFound
  | Unavailable;

export function readOf<Found>(
  { data, error }: { data: Json; error: { code: string; hint: string } | null },
  foundRow: z.ZodType<Found>,
): FoundResult<Found> {
  if (error) {
    return readFailureOf(error);
  }

  const refusal = refusalOf(data);

  if (refusal) {
    return refusal;
  }

  if (setupNotStartedRow.safeParse(data).success) {
    return SETUP_NOT_STARTED;
  }

  const row = foundRow.safeParse(data);

  return row.success
    ? { outcome: "found", found: row.data }
    : { outcome: "unavailable", cause: row.error };
}

export function changeOf<Changed, Refusal extends string>(
  data: Json,
  refusedRow: z.ZodType<{ reason: Refusal; line?: number | undefined }>,
  changedRow: z.ZodType<Changed>,
): ChangeResult<Changed, Refusal> {
  const refusal = refusalOf(data);

  if (refusal) {
    return refusal;
  }

  if (setupNotStartedRow.safeParse(data).success) {
    return SETUP_NOT_STARTED;
  }

  if (semanticConflictRow.safeParse(data).success) {
    return { outcome: "semantic_conflict" };
  }

  if (booksStaleRow.safeParse(data).success) {
    return { outcome: "stale" };
  }

  const refused = refusedRow.safeParse(data);

  if (refused.success) {
    const { reason, line } = refused.data;

    return { outcome: "invalid", reason, line };
  }

  const changed = changedRow.safeParse(data);

  return changed.success
    ? changed.data
    : { outcome: "unconfirmed", cause: changed.error };
}

export function commandOf<Command>(
  schema: z.ZodType<Command>,
  names: readonly string[],
  input: Json,
) {
  const body = recordSchema.safeParse(input);

  if (!body.success) {
    return { outcome: "invalid" } as const;
  }

  const entries = Object.entries(body.data);

  const scope = scopeSchema.safeParse(
    Object.fromEntries(entries.filter(([name]) => !names.includes(name))),
  );

  if (!scope.success) {
    return NOT_FOUND;
  }

  const command = schema.safeParse(
    Object.fromEntries(entries.filter(([name]) => names.includes(name))),
  );

  return command.success
    ? ({
        outcome: "read",
        entity: scope.data.legalEntityId ?? null,
        command: command.data,
      } as const)
    : ({ outcome: "invalid" } as const);
}

export type ConfirmPolicyResult =
  | PolicyConfirmed
  | { readonly outcome: "stale"; readonly currentVersion: number }
  | SemanticConflict
  | { readonly outcome: "invalid"; readonly reason?: PolicyRefusal }
  | PolicyBlocked
  | NotFound
  | Unavailable
  | Unconfirmed;

export function confirmationOf(data: Json): ConfirmPolicyResult {
  const refusal = refusalOf(data);

  if (refusal) {
    return refusal;
  }

  if (setupNotStartedRow.safeParse(data).success) {
    return SETUP_NOT_STARTED;
  }

  if (semanticConflictRow.safeParse(data).success) {
    return { outcome: "semantic_conflict" };
  }

  const stale = policyStaleRow.safeParse(data);

  if (stale.success) {
    return { outcome: "stale", currentVersion: stale.data.version };
  }

  const refused = policyRefusedRow.safeParse(data);

  if (refused.success) {
    return { outcome: "invalid", reason: refused.data.reason };
  }

  const confirmed = policyConfirmedRow.safeParse(data);

  return confirmed.success
    ? confirmed.data
    : { outcome: "unconfirmed", cause: confirmed.error };
}
