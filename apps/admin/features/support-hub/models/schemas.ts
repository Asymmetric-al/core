import {
  SUPPORT_CONVERSATION_STATUSES,
  SUPPORT_PRIORITIES,
} from "@asym/database/hooks";
import { z } from "zod";

export const supportConversationStatusSchema = z.enum(
  SUPPORT_CONVERSATION_STATUSES,
);

export const supportPrioritySchema = z.enum(SUPPORT_PRIORITIES);
