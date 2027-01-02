import { rpcArgs, toJson } from "@asym/database/types";
import type { RpcClient } from "@asym/database/types";
import { z } from "zod";

import { anchorOf, checked } from "./import-job-records";
import type { Anchor } from "./import-job-records";
import { excludedUnit, reversalUnit } from "./people-reversal";
import type { PASS_CODES, StayCode } from "./people-reversal";
import { checkImportReversal, jobSwitchReader } from "./switch-state";
import { importFailure } from "./telemetry";

export const abandonCode = z.enum([
  "superseded",
  "still_writing",
  "window_closed",
  "authority_lost",
  "import_reversal_off",
  "evidence_unavailable",
  "repeated_failure",
]);

export type AbandonCode = z.output<typeof abandonCode>;

const interruption = abandonCode.exclude(["repeated_failure"]);

const stopCode = z.enum([
  "authority_lost",
  "organization_suspended",
  "import_reversal_off",
  "switch_unknown",
]);

export type StopCode = z.output<typeof stopCode>;

export type InterruptCode =
  | z.output<typeof interruption>
  | StopCode
  | "owner_unavailable";

const facts = {
  outcome: z.literal("found"),
  tenant_id: z.guid(),
  import_id: z.guid(),
  reversal_id: z.guid(),
  acting_profile_id: z.guid(),
  generation: z.int().positive(),
  chunk: z.int().positive(),
};

const jobSchema = z.object({
  ...facts,
  refusal: z
    .enum([
      ...interruption.options,
      "organization_suspended",
      "replayed",
      "gone",
    ])
    .nullish(),
});

const pageSchema = z.union([
  z.object({
    ...facts,
    refusal: z.enum([...interruption.options, "replayed", "gone"]),
  }),
  z.object({
    ...facts,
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

const stopped = z.object({
  outcome: z.literal("stopped"),
  tenant_id: z.guid(),
  code: stopCode,
});

const paused = z.object({
  outcome: z.literal("paused"),
  tenant_id: z.guid(),
  code: z.enum(["owner_unavailable", "switch_unknown"]),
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

const startedSchema = z.discriminatedUnion("outcome", [
  stopped,
  z.object({
    outcome: z.enum(["started", "waiting", "busy", "replay", "replaced"]),
    tenant_id: z.guid(),
  }),
]);

const corrections = z.int().nonnegative();

const appliedSchema = z.discriminatedUnion("outcome", [
  stopped,
  paused,
  z.object({
    outcome: z.enum(["recorded", "replayed"]),
    tenant_id: z.guid(),
    processed: corrections,
    applied: corrections,
    skipped: corrections,
    ended: z.boolean(),
    has_next: z.boolean(),
  }),
]);

const interruptedSchema = z.discriminatedUnion("outcome", [
  abandoned,
  stopped,
  paused,
  unchanged,
]);

const givenUpSchema = z.discriminatedUnion("outcome", [
  unchanged,
  z.object({
    outcome: z.literal("given_up"),
    tenant_id: z.guid(),
    failure: importFailure.extend({
      reversal_id: z.guid(),
      code: z.enum(["repeated_failure", "asked", ...stopCode.options]),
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

export function openReversalJob(
  client: RpcClient,
  anchor: Anchor & { readonly fencingToken: number },
) {
  const { tenantId, dispatchRequestId, fencingToken } = anchor;
  const fence = { ...anchorOf(anchor), p_fencing_token: fencingToken };

  return {
    switchState: async () =>
      await checkImportReversal(
        jobSwitchReader(client, dispatchRequestId),
        tenantId,
      ),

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

    start: async () =>
      checked(
        startedSchema,
        await client.rpc(
          "start_waiting_reversal",
          rpcArgs("start_waiting_reversal", {
            ...anchorOf(anchor),
            p_held_token: fencingToken,
          }),
        ),
        anchor,
      ),

    apply: async () =>
      checked(
        appliedSchema,
        await client.rpc(
          "apply_reversal_chunk",
          rpcArgs("apply_reversal_chunk", fence),
        ),
        anchor,
      ),

    interrupt: async (code: InterruptCode) =>
      checked(
        interruptedSchema,
        await client.rpc(
          "interrupt_reversal",
          rpcArgs("interrupt_reversal", { ...fence, p_code: code }),
        ),
        anchor,
      ),
  };
}

export type ReversalJobRecords = ReturnType<typeof openReversalJob>;
