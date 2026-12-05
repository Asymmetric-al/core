import { supportTicketSchema } from "@asym/database/collections/support-workspace";

import type { z } from "zod";

export const supportTicketCreatedAnswerSchema = supportTicketSchema;

export type SupportTicketCreatedAnswer = z.infer<
  typeof supportTicketCreatedAnswerSchema
>;
