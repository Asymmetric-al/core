import { z } from "zod";

export const staffPasswordProofAnswerSchema = z.object({ ok: z.literal(true) });

export type StaffPasswordProofAnswer = z.infer<
  typeof staffPasswordProofAnswerSchema
>;
