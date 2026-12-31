import type { RpcClient } from "@asym/database/types";
import { rpcArgs } from "@asym/database/types";
import { z } from "zod";

import { columnUseSchema } from "./column-use";
import {
  answered,
  matchedRowSchema,
  storedOutcome,
} from "./import-job-records";
import type { Anchor, Reply, RowOutcome } from "./import-job-records";
import { namespaceSchema } from "./source-namespaces";
import { importFailure } from "./telemetry";

export class ReviewLeaseLostError extends Error {
  override readonly name = "ReviewLeaseLostError";
}

const refusal = z.enum([
  "authority_lost",
  "organization_suspended",
  "not_switched_on",
  "replace_not_held",
  "person_unavailable",
  "held_row_has_closed_column",
  "held_row_cannot_be_used",
]);

export type HeldRefusal = z.output<typeof refusal>;

const terminal = z.object({
  outcome: z.enum(["completed", "ended"]),
  tenant_id: z.guid(),
});

const metadata = z.object({
  outcome: z.literal("found"),
  tenant_id: z.guid(),
  import_id: z.guid(),
  kind: z.literal("people_import"),
  profile_id: z.string().min(1),
  profile_version: z.string().min(1),
  acting_profile_id: z.guid(),
  replaces: z.boolean(),
  refusal: refusal.nullable(),
});

const work = metadata
  .extend({
    refusal: z.null(),
    plan_revision: z.int().positive(),
    was_handed_out: z.boolean(),
    confirmed_on: z.iso.date(),
    use: columnUseSchema,
    left_out_fields: z.array(z.string()),
    required_fields: z.array(z.string()),
    review_email_match: z
      .object({ ids: z.array(z.guid()), marked: z.boolean() })
      .nullable(),
    namespace: namespaceSchema.nullable(),
    source_id: z.string().min(1).nullable(),
    row: matchedRowSchema.extend({ fitted_record_ids: z.null() }),
  })
  .refine(
    ({ namespace, tenant_id: tenant }) =>
      !namespace || namespace.tenant_id === tenant,
  );

const header = z.union([terminal, metadata]);
const detail = z.union([terminal, metadata.extend({ refusal }), work]);

export type ReviewWork = z.output<typeof work>;

const recorded = z
  .object({
    outcome: z.literal("recorded"),
    tenant_id: z.guid(),
    completion: z.object({
      outcome: z.enum(["completed", "replayed"]),
      tenant_id: z.guid(),
      result: z.object({
        reviewed: z.int().min(0).max(1),
        released: z.int().nonnegative(),
      }),
      next_request: z
        .object({
          tenant_id: z.guid(),
          subject_type: z.literal("import_review"),
          subject_id: z.guid(),
        })
        .nullable(),
    }),
    code: refusal.nullable(),
  })
  .refine(
    ({ tenant_id: tenant, completion }) =>
      completion.tenant_id === tenant &&
      (!completion.next_request ||
        completion.next_request.tenant_id === tenant),
  );

const givenUp = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("unchanged"), tenant_id: z.guid() }),
  z.object({
    outcome: z.literal("given_up"),
    tenant_id: z.guid(),
    failure: importFailure.extend({ code: z.literal("repeated_failure") }),
  }),
]);

export type ReviewResult =
  | Extract<RowOutcome, { matched: string }>
  | { row: number; matched: "no_change"; changed: false; effects: [] };

export function reviewResult(result: ReviewResult) {
  return result.matched === "no_change"
    ? {
        row_number: result.row,
        outcome: result.matched,
        changed: false,
        reason_code: null,
        added_record_id: null,
        effects: result.effects,
      }
    : storedOutcome(result);
}

const anchorOf = ({ tenantId, dispatchRequestId }: Anchor) => ({
  p_expected_tenant_id: tenantId,
  p_dispatch_request_id: dispatchRequestId,
});

function checked<Answer extends { tenant_id: string }>(
  schema: z.ZodType<Answer>,
  reply: Reply,
  anchor: Anchor,
): Answer | undefined {
  const result = answered(schema, reply, anchor.tenantId);

  if (result === "lease_lost") {
    throw new ReviewLeaseLostError("lease_lost");
  }

  if (result === "authority_lost" || result === "refused") {
    return undefined;
  }

  return result;
}

export async function readHeldReview(client: RpcClient, anchor: Anchor) {
  return checked(
    header,
    await client.rpc(
      "read_held_review",
      rpcArgs("read_held_review", {
        ...anchorOf(anchor),
        p_fencing_token: null,
        p_hand_out: false,
      }),
    ),
    anchor,
  );
}

export async function giveUpHeldReview(
  client: RpcClient,
  anchor: Anchor,
  token: number | undefined,
) {
  const answer = checked(
    givenUp,
    await client.rpc(
      "give_up_held_review",
      rpcArgs("give_up_held_review", {
        ...anchorOf(anchor),
        p_held_token: token ?? null,
      }),
    ),
    anchor,
  );

  return answer?.outcome === "given_up" ? answer.failure : undefined;
}

export function openHeldReview(
  client: RpcClient,
  anchor: Anchor & { fencingToken: number },
) {
  const fence = { ...anchorOf(anchor), p_fencing_token: anchor.fencingToken };

  const read = async (handOut: boolean) =>
    checked(
      detail,
      await client.rpc(
        "read_held_review",
        rpcArgs("read_held_review", {
          ...fence,
          p_hand_out: handOut,
        }),
      ),
      anchor,
    );

  return {
    read: async () => await read(false),
    handOut: async () => await read(true),
    settle: async (decision: ReviewResult | { code: HeldRefusal }) => {
      const answer = checked(
        recorded,
        await client.rpc(
          "settle_held_review",
          rpcArgs("settle_held_review", {
            ...fence,
            p_result: "code" in decision ? null : reviewResult(decision),
            p_code: "code" in decision ? decision.code : null,
          }),
        ),
        anchor,
      );

      if (!answer || ("code" in decision && answer.code === null)) {
        throw new Error("unexpected_failure");
      }

      return {
        result: answer.completion.result,
        hasNext: answer.completion.next_request !== null,
      };
    },
  };
}
