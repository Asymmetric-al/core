import { fundSchema } from "@asym/database/collections/schemas/giving";
import { z } from "zod";

export const fundDirectoryRowSchema = fundSchema.pick({
  id: true,
  name: true,
  description: true,
  missionary_id: true,
  tenant_id: true,
});

export const fundDirectoryAnswerSchema = z.object({
  funds: z.array(fundDirectoryRowSchema),
});

export type FundDirectoryRow = z.infer<typeof fundDirectoryRowSchema>;

export type FundDirectoryAnswer = z.infer<typeof fundDirectoryAnswerSchema>;
