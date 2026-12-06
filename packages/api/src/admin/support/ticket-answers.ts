import { supportTicketSchema } from "@asym/database/collections/support-workspace";
import { z } from "zod";

export const supportTicketCreatedAnswerSchema = supportTicketSchema;

export type SupportTicketCreatedAnswer = z.infer<
  typeof supportTicketCreatedAnswerSchema
>;

export const supportTicketListAnswerSchema = z.array(supportTicketSchema);

export type SupportTicketListAnswer = z.infer<
  typeof supportTicketListAnswerSchema
>;
