import { z } from "zod";

import {
  entryPostedRow,
  entryPreviewRow,
  entryRefusedRow,
} from "./entries-rows";
import { setupNotStartedRow } from "./policy-rows";
import { askedReleaseSchema, askedReviewSchema } from "./restrictions-answer";
import {
  donorRestrictionsRow,
  evidenceRefusedRow,
  releaseArgument,
  releaseEvidenceRow,
  reviewRefusedRow,
  reviewSavedRow,
} from "./restrictions-rows";
import {
  NOT_FOUND,
  SETUP_NOT_STARTED,
  changeOf,
  commandOf,
  failureOf,
  readFailureOf,
  refusalOf,
  scopeSchema,
} from "./service-answers";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { EntryPosted, EntryPreview, EntryRefusal } from "./entries-answer";
import type {
  DonorRestrictions,
  ReleaseEvidence,
  ReviewRefusal,
  ReviewSaved,
} from "./restrictions-answer";
import type { AccountingContext } from "./service";
import type {
  ChangeResult,
  NotFound,
  PolicyBlocked,
  Unavailable,
} from "./service-answers";

type ReadFailed = PolicyBlocked | NotFound | Unavailable;

export type RestrictionsResult =
  | { readonly outcome: "found"; readonly found: DonorRestrictions }
  | ReadFailed;

export type ReleaseEvidenceResult =
  | { readonly outcome: "found"; readonly found: ReleaseEvidence }
  | ReadFailed;

export type ReleasePreviewResult =
  | { readonly outcome: "found"; readonly found: EntryPreview }
  | { readonly outcome: "invalid" }
  | ReadFailed;

const wholeNumber = z
  .string()
  .regex(/^\d{1,9}$/u)
  .transform(Number);

const listScopeSchema = scopeSchema.extend({
  fundId: z.guid().optional(),
  skip: wholeNumber.optional(),
  setAsideSkip: wholeNumber.optional(),
});

const evidenceScopeSchema = scopeSchema
  .extend({
    fundId: z.guid(),
    afterEntryId: z.guid().optional(),
    afterOrdinal: wholeNumber.optional(),
  })
  .refine(
    ({ afterEntryId, afterOrdinal }) =>
      (afterEntryId === undefined) === (afterOrdinal === undefined),
  );

const previewCommandSchema = z.object({ release: askedReleaseSchema });

const releaseCommandSchema = previewCommandSchema.extend({
  previewSha256: z.string().regex(/^[0-9a-f]{64}$/u),
  commandId: z.guid(),
});

const reviewCommandSchema = z.object({
  review: askedReviewSchema,
  commandId: z.guid(),
});

type Answered = {
  data: Json;
  error: { code: string; hint: string } | null;
};

function readOf<Found>({ data, error }: Answered, foundRow: z.ZodType<Found>) {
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
    ? ({ outcome: "found", found: row.data } as const)
    : ({ outcome: "unavailable", cause: row.error } as const);
}

export function createRestrictionsService(
  context: AccountingContext,
  database: Pick<RequestSessionClient, "rpc">,
) {
  return {
    async getRestrictions(input: Json): Promise<RestrictionsResult> {
      const scope = listScopeSchema.safeParse(input);

      if (!scope.success) {
        return NOT_FOUND;
      }

      return readOf(
        await database.rpc("read_accounting_restrictions", {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: scope.data.legalEntityId ?? null,
          p_fund_id: scope.data.fundId ?? null,
          p_skip: scope.data.skip ?? 0,
          p_set_aside_skip: scope.data.setAsideSkip ?? 0,
        }),
        donorRestrictionsRow,
      );
    },

    async getEvidence(input: Json): Promise<ReleaseEvidenceResult> {
      const scope = evidenceScopeSchema.safeParse(input);

      if (!scope.success) {
        return NOT_FOUND;
      }

      const answered = await database.rpc("read_restriction_evidence", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: scope.data.legalEntityId ?? null,
        p_fund_id: scope.data.fundId,
        p_after_entry_id: scope.data.afterEntryId ?? null,
        p_after_ordinal: scope.data.afterOrdinal ?? null,
      });

      return evidenceRefusedRow.safeParse(answered.data).success
        ? NOT_FOUND
        : readOf(answered, releaseEvidenceRow);
    },

    async previewRelease(input: Json): Promise<ReleasePreviewResult> {
      const asked = commandOf(
        previewCommandSchema,
        Object.keys(previewCommandSchema.shape),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      return readOf(
        await database.rpc("preview_restriction_release", {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: asked.entity,
          p_release: releaseArgument(asked.command.release),
        }),
        entryPreviewRow,
      );
    },

    async postRelease(
      input: Json,
    ): Promise<ChangeResult<EntryPosted, EntryRefusal>> {
      const asked = commandOf(
        releaseCommandSchema,
        Object.keys(releaseCommandSchema.shape),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const { command } = asked;

      const { data, error } = await database.rpc("post_restriction_release", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: asked.entity,
        p_release: releaseArgument(command.release),
        p_preview_sha256: command.previewSha256,
        p_command_id: command.commandId,
        p_correlation_id: context.correlationId,
      });

      return error
        ? failureOf(error)
        : changeOf(data, entryRefusedRow, entryPostedRow);
    },

    async reviewEvidence(
      input: Json,
    ): Promise<ChangeResult<ReviewSaved, ReviewRefusal>> {
      const asked = commandOf(
        reviewCommandSchema,
        Object.keys(reviewCommandSchema.shape),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const { review, commandId } = asked.command;

      const { data, error } = await database.rpc(
        "review_restriction_evidence",
        {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: asked.entity,
          p_finding: review.finding,
          p_fund_id: review.restriction?.fundId ?? null,
          p_restriction_key: review.restriction?.restrictionKey ?? null,
          p_evidence_entry_id: review.line?.entryId ?? null,
          p_evidence_ordinal: review.line?.ordinal ?? null,
          p_reason: review.reason,
          p_command_id: commandId,
          p_correlation_id: context.correlationId,
        },
      );

      return error
        ? failureOf(error)
        : changeOf(data, reviewRefusedRow, reviewSavedRow);
    },
  };
}
