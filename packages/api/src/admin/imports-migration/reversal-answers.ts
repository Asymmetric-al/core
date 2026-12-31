import { z } from "zod";

export const REVERSAL_STATES = [
  "preparing",
  "prepared",
  "running",
  "stopping",
  "stopped",
  "failed",
  "finished",
  "finished_left",
  "expired",
] as const;

export const preparedReversalAnswer = z.object({
  reversalId: z.guid(),
  version: z.int().positive(),
  state: z.enum(REVERSAL_STATES),
});

export type PreparedReversalAnswer = z.output<typeof preparedReversalAnswer>;
