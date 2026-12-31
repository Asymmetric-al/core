import { z } from "zod";

import type { ImportReversal } from "../../identity/tenant-guard";
import { answered, ownAnswer } from "./import-records";
import type { EditTarget } from "./import-records";
import { REVERSAL_STATES } from "./reversal-answers";

const attempt = {
  tenant_id: z.guid(),
  reversal_id: z.guid(),
  version: z.int().positive(),
};

const preparedSchema = z.discriminatedUnion("outcome", [
  z.object({
    ...attempt,
    outcome: z.literal("preparing"),
    request_id: z.guid(),
  }),
  z.object({
    ...attempt,
    outcome: z.enum(["joined", "existing"]),
    state: z.enum(REVERSAL_STATES),
  }),
]);

const reversalsSchema = z.object({
  outcome: z.literal("found"),
  tenant_id: z.guid(),
});

export function createReversalRecords(
  reversal: ImportReversal,
  tenantId: string,
) {
  const own = ownAnswer(tenantId);

  return {
    find: async (importId: string) =>
      own(
        answered(
          reversalsSchema,
          await reversal.read({ p_import_ids: [importId] }),
        ),
      ),

    prepare: async ({ importId, operationId, expectedRevision }: EditTarget) =>
      own(
        answered(
          preparedSchema,
          await reversal.prepare({
            p_operation_id: operationId,
            p_import_id: importId,
            p_expected_revision: expectedRevision,
          }),
        ),
      ),
  };
}
