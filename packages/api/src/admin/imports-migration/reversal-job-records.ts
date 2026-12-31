import { rpcArgs, toJson } from "@asym/database/types";
import type { RpcClient } from "@asym/database/types";
import { z } from "zod";

import { anchorOf, checked } from "./import-job-records";
import type { Anchor } from "./import-job-records";
import { excludedUnit, reversalUnit } from "./people-reversal";
import type { PASS_CODES, StayCode } from "./people-reversal";
import { importFailure } from "./telemetry";

export const abandonCode = z.enum([
  "superseded",
  "window_closed",
  "authority_lost",
  "import_reversal_off",
  "evidence_unavailable",
  "repeated_failure",
]);

export type AbandonCode = z.output<typeof abandonCode>;

const jobSchema = z.object({
  outcome: z.literal("found"),
  tenant_id: z.guid(),
  import_id: z.guid(),
  reversal_id: z.guid(),
  acting_profile_id: z.guid(),
  generation: z.int().positive(),
  chunk: z.int().positive(),
  refusal: z.enum([...abandonCode.options, "replayed", "gone"]).nullish(),
});

const pageSchema = z.union([
  jobSchema.extend({ refusal: jobSchema.shape.refusal.unwrap().unwrap() }),
  jobSchema.extend({
    refusal: z.null().optional(),
    units: z.array(z.union([excludedUnit, reversalUnit])),
    has_next: z.boolean(),
  }),
]);

const abandoned = z.object({
  outcome: z.literal("abandoned"),
  tenant_id: z.guid(),
  code: abandonCode,
});

const unchanged = z.object({
  outcome: z.literal("unchanged"),
  tenant_id: z.guid(),
});

const recordedSchema = z.discriminatedUnion("outcome", [
  abandoned,
  z.object({
    outcome: z.enum(["recorded", "replayed"]),
    tenant_id: z.guid(),
    processed: z.int().nonnegative(),
    has_next: z.boolean(),
  }),
]);

const interruptedSchema = z.discriminatedUnion("outcome", [
  abandoned,
  unchanged,
]);

const givenUpSchema = z.discriminatedUnion("outcome", [
  unchanged,
  z.object({
    outcome: z.literal("given_up"),
    tenant_id: z.guid(),
    failure: importFailure.extend({
      reversal_id: z.guid(),
      code: z.literal("repeated_failure"),
    }),
  }),
]);

export interface Decision {
  readonly row_number: number;
  readonly ordinal: number;
  readonly code:
    | (typeof PASS_CODES)[keyof typeof PASS_CODES]
    | StayCode
    | z.output<typeof excludedUnit>["code"];
}

export async function readReversalJob(client: RpcClient, anchor: Anchor) {
  return checked(
    jobSchema,
    await client.rpc(
      "read_reversal_job",
      rpcArgs("read_reversal_job", anchorOf(anchor)),
    ),
    anchor,
  );
}

export async function giveUpReversal(
  client: RpcClient,
  anchor: Anchor,
  token: number | undefined,
) {
  const answer = checked(
    givenUpSchema,
    await client.rpc(
      "give_up_reversal",
      rpcArgs("give_up_reversal", {
        ...anchorOf(anchor),
        p_held_token: token ?? null,
      }),
    ),
    anchor,
  );

  return answer?.outcome === "given_up" ? answer.failure : undefined;
}

export function openReversalPage(
  client: RpcClient,
  anchor: Anchor & { readonly fencingToken: number },
) {
  const fence = { ...anchorOf(anchor), p_fencing_token: anchor.fencingToken };

  return {
    read: async () =>
      checked(
        pageSchema,
        await client.rpc(
          "read_reversal_page",
          rpcArgs("read_reversal_page", fence),
        ),
        anchor,
      ),

    record: async (decisions: readonly Decision[]) =>
      checked(
        recordedSchema,
        await client.rpc(
          "record_reversal_page",
          rpcArgs("record_reversal_page", {
            ...fence,
            p_decisions: toJson(decisions),
          }),
        ),
        anchor,
      ),

    interrupt: async (code: AbandonCode) => {
      const answer = checked(
        interruptedSchema,
        await client.rpc(
          "interrupt_reversal",
          rpcArgs("interrupt_reversal", { ...fence, p_code: code }),
        ),
        anchor,
      );

      return answer?.outcome === "abandoned" ? answer.code : undefined;
    },
  };
}
