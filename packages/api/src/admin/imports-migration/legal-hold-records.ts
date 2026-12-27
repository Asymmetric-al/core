import type { RpcClient } from "@asym/database/types";
import { rpcArgs } from "@asym/database/types";
import { z } from "zod";

import type { OutcomeCode } from "./outcome-codes";
import { refuse } from "./source-binding-ports";
import type { Refused } from "./source-binding-ports";
import { failureCode } from "./source-namespaces";
import type { Reply } from "./source-namespaces";

export const HOLD_REASONS = ["litigation", "regulator", "audit"] as const;

export const RELEASE_REASONS = [
  "matter_ended",
  "placed_by_mistake",
  "replaced",
] as const;

export const HOLD_AUTHORITIES = ["member", "asym_legal"] as const;

export type HoldAuthority = (typeof HOLD_AUTHORITIES)[number];

const count = z.int().nonnegative();

const holdSchema = z
  .object({
    id: z.guid(),
    scope: z.enum(["ministry", "import"]),
    import_id: z.guid().nullable(),
    reason: z.enum(HOLD_REASONS),
    review_on: z.iso.date(),
    placed_as: z.enum(HOLD_AUTHORITIES),
    placed_by: z.guid().nullable(),
    placed_at: z.string(),
    released: z
      .object({
        reason: z.enum(RELEASE_REASONS),
        released_as: z.enum(HOLD_AUTHORITIES),
        released_by: z.guid().nullable(),
        released_at: z.string(),
      })
      .nullable(),
    classes: z.record(z.string(), count),
    already_deleted: count,
    partly_deleted: count,
    files: count,
    files_pending: count,
  })
  .transform((row) => ({
    id: row.id,
    scope: row.scope,
    importId: row.import_id,
    reason: row.reason,
    reviewOn: row.review_on,
    placedAs: row.placed_as,
    placedBy: row.placed_by,
    placedAt: row.placed_at,
    released:
      row.released === null
        ? null
        : {
            reason: row.released.reason,
            releasedAs: row.released.released_as,
            releasedBy: row.released.released_by,
            releasedAt: row.released.released_at,
          },
    classes: row.classes,
    alreadyDeleted: row.already_deleted,
    partlyDeleted: row.partly_deleted,
    files: row.files,
    filesPending: row.files_pending,
  }));

export type LegalHold = z.output<typeof holdSchema>;

const changedSchema = z.object({
  outcome: z.enum(["recorded", "existing"]),
  tenant_id: z.guid(),
  request_id: z.guid().nullable(),
  hold: holdSchema,
});

const foundSchema = z.object({
  outcome: z.literal("found"),
  tenant_id: z.guid(),
  holds: z.array(holdSchema),
});

const REFUSALS = {
  import_not_found: "import_not_found",
  import_deleted: "import_already_deleted",
  hold_not_found: "hold_not_found",
  placed_by_others: "hold_placed_by_others",
  review_date_passed: "review_date_passed",
  changed_elsewhere: "changed_elsewhere",
} as const satisfies Readonly<Record<string, OutcomeCode>>;

const refusedSchema = z.object({
  outcome: z.enum([
    "import_not_found",
    "import_deleted",
    "hold_not_found",
    "placed_by_others",
    "review_date_passed",
    "changed_elsewhere",
  ]),
});

export interface ChangedHold {
  readonly outcome: "recorded" | "existing";
  readonly requestId: string | undefined;
  readonly hold: LegalHold;
}

export interface FoundHolds {
  readonly outcome: "found";
  readonly holds: readonly LegalHold[];
}

export interface HoldPlacing {
  readonly operationId: string;
  readonly importId?: string | undefined;
  readonly scope: LegalHold["scope"];
  readonly reason: LegalHold["reason"];
  readonly reviewOn: string;
}

export interface HoldRelease {
  readonly operationId: string;
  readonly holdId: string;
  readonly reason: (typeof RELEASE_REASONS)[number];
}

export interface LegalHoldRecords {
  readonly place: (placing: HoldPlacing) => Promise<ChangedHold | Refused>;
  readonly release: (release: HoldRelease) => Promise<ChangedHold | Refused>;
  readonly list: () => Promise<FoundHolds | Refused>;
}

function answered<Answer extends { readonly tenant_id: string }>(
  schema: z.ZodType<Answer>,
  { data, error }: Reply,
  tenantId: string,
): Answer | Refused {
  if (error !== null) {
    return refuse(failureCode(error));
  }

  const refused = refusedSchema.safeParse(data).data;

  if (refused !== undefined) {
    return refuse(REFUSALS[refused.outcome]);
  }

  const answer = schema.safeParse(data).data;

  return answer?.tenant_id === tenantId.toLowerCase()
    ? answer
    : refuse("unexpected_failure");
}

export function createMemberHoldRecords(
  client: RpcClient,
  tenantId: string,
): LegalHoldRecords {
  const changed = (reply: Reply): ChangedHold | Refused => {
    const answer = answered(changedSchema, reply, tenantId);

    return answer.outcome === "refused"
      ? answer
      : {
          outcome: answer.outcome,
          requestId: answer.request_id ?? undefined,
          hold: answer.hold,
        };
  };

  return {
    place: async ({ operationId, scope, importId, reason, reviewOn }) =>
      changed(
        await client.rpc(
          "place_import_legal_hold",
          rpcArgs("place_import_legal_hold", {
            p_tenant_id: tenantId,
            p_operation_id: operationId,
            p_scope: scope,
            p_import_id: importId ?? null,
            p_reason: reason,
            p_review_on: reviewOn,
          }),
        ),
      ),

    release: async ({ operationId, holdId, reason }) =>
      changed(
        await client.rpc(
          "release_import_legal_hold",
          rpcArgs("release_import_legal_hold", {
            p_tenant_id: tenantId,
            p_operation_id: operationId,
            p_hold_id: holdId,
            p_reason: reason,
          }),
        ),
      ),

    list: async () => {
      const answer = answered(
        foundSchema,
        await client.rpc(
          "list_import_legal_holds",
          rpcArgs("list_import_legal_holds", { p_tenant_id: tenantId }),
        ),
        tenantId,
      );

      return answer.outcome === "refused"
        ? answer
        : { outcome: "found", holds: answer.holds };
    },
  };
}
