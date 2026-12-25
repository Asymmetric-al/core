import type { Json, RpcClient } from "@asym/database/types";
import { rpcArgs } from "@asym/database/types";
import { z } from "zod";

import { columnUseSchema } from "./column-use";
import { DATA_TOOLS_KEYS } from "./data-tools-levels";
import type { JobAuthority } from "./acting-person";
import type { RowReason } from "./import-owners";
import { identifier } from "./telemetry";

const LEASE_LOST_CODE = "55000";
const LEASE_LOST_MESSAGE = "workflow_chunk_lease_lost";

const count = z.int().nonnegative();
const row = z.int().positive();

const needSchema = z.strictObject({ key: z.enum(DATA_TOOLS_KEYS) });

const jobSchema = z.object({
  outcome: z.literal("found"),
  tenant_id: z.guid(),
  acting_profile_id: z.guid(),
  acting_needs: z.tuple([needSchema], needSchema),
  profile_id: z.string(),
  profile_version: z.string(),
});

export const changesSchema = z.array(
  z.discriminatedUnion("kept", [
    z.object({ field: z.string(), kept: z.literal(true) }),
    z.object({
      field: z.string(),
      kept: z.literal(false),
      result: z.string(),
    }),
  ]),
);

const contentSchema = z.object({
  ordinal: row,
  effects: z.array(z.object({ field: z.string(), value: z.string() })),
  household_rows: count,
});

const rowsSchema = z.object({
  outcome: z.literal("found"),
  tenant_id: z.guid(),
  row_count: count,
  plan_revision: row,
  confirmed_on: z.iso.date(),
  use: columnUseSchema,
  rows: z.array(
    z.discriminatedUnion("planned", [
      contentSchema.extend({ planned: z.literal("new") }),
      contentSchema.extend({
        planned: z.enum(["fill_in", "kept"]),
        record_id: z.guid(),
        record_revision: z.string().min(1),
        changes: changesSchema,
      }),
    ]),
  ),
});

const recordedSchema = z.object({
  outcome: z.literal("recorded"),
  tenant_id: z.guid(),
  status: z.enum(["importing", "done", "needs_attention"]),
  written_count: count,
  not_written_count: count,
});

const refusedSchema = z.object({
  outcome: z.enum(["unknown_anchor", "not_found", "replaced"]),
});

const lostSchema = z.object({ outcome: z.literal("authority_lost") });

export type MatchedOutcome = "filled_in" | "kept" | "not_filled_in";

export type RowOutcome =
  | {
      readonly row: number;
      readonly addedRecordId: string;
      readonly reasonCode?: RowReason | undefined;
    }
  | { readonly row: number; readonly reasonCode: RowReason }
  | {
      readonly row: number;
      readonly matched: MatchedOutcome;
      readonly reasonCode?: RowReason | undefined;
    };

const storedOutcome = (outcome: RowOutcome) => {
  const stored = {
    row_number: outcome.row,
    reason_code: outcome.reasonCode ?? null,
    added_record_id: null,
  };

  if ("matched" in outcome) {
    return { ...stored, outcome: outcome.matched };
  }

  return "addedRecordId" in outcome
    ? {
        ...stored,
        outcome: "added",
        added_record_id: outcome.addedRecordId,
      }
    : { ...stored, outcome: "not_added" };
};

type Unavailable = "authority_lost" | "lease_lost" | "refused";

export interface Reply {
  readonly data: Json | null;
  readonly error: (Error & { readonly code: string }) | null;
}

export function answered<Answer extends { readonly tenant_id: string }>(
  schema: z.ZodType<Answer>,
  { data, error }: Reply,
  tenantId: string,
): Answer | Unavailable {
  if (error !== null) {
    if (
      error.code === LEASE_LOST_CODE &&
      error.message === LEASE_LOST_MESSAGE
    ) {
      return "lease_lost";
    }

    throw error;
  }

  if (lostSchema.safeParse(data).success) {
    return "authority_lost";
  }

  if (refusedSchema.safeParse(data).success) {
    return "refused";
  }

  const answer = schema.parse(data);

  if (answer.tenant_id !== tenantId.toLowerCase()) {
    throw new Error("unexpected_failure");
  }

  return answer;
}

export interface Anchor {
  readonly tenantId: string;
  readonly dispatchRequestId: string;
}

export async function readImportJob(
  client: RpcClient,
  { tenantId, dispatchRequestId }: Anchor,
): Promise<
  | (JobAuthority & {
      readonly profile: { readonly id: string; readonly version: string };
    })
  | "authority_lost"
  | undefined
> {
  const answer = answered(
    jobSchema,
    await client.rpc(
      "read_import_job",
      rpcArgs("read_import_job", { p_dispatch_request_id: dispatchRequestId }),
    ),
    tenantId,
  );

  if (answer === "authority_lost") {
    return answer;
  }

  if (answer === "lease_lost" || answer === "refused") {
    return undefined;
  }

  return {
    actingPerson: {
      tenantId: identifier(answer.tenant_id),
      personId: identifier(answer.acting_profile_id),
    },
    needs: answer.acting_needs,
    profile: { id: answer.profile_id, version: answer.profile_version },
  };
}

export function openImportChunk(
  client: RpcClient,
  {
    tenantId,
    dispatchRequestId,
    fencingToken,
  }: Anchor & { readonly fencingToken: number },
) {
  const held = {
    p_dispatch_request_id: dispatchRequestId,
    p_fencing_token: fencingToken,
  };

  return {
    readRows: async () =>
      answered(
        rowsSchema,
        await client.rpc(
          "read_import_chunk",
          rpcArgs("read_import_chunk", held),
        ),
        tenantId,
      ),

    recordOutcomes: async (outcomes: readonly RowOutcome[]) =>
      answered(
        recordedSchema,
        await client.rpc(
          "record_import_outcomes",
          rpcArgs("record_import_outcomes", {
            ...held,
            p_outcomes: outcomes.map(storedOutcome),
          }),
        ),
        tenantId,
      ),
  };
}

export type ImportChunkRecords = ReturnType<typeof openImportChunk>;

export type ImportChunkRows = Readonly<z.output<typeof rowsSchema>>;
