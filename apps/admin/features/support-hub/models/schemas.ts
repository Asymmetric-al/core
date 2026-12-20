/**
 * Small Zod enums that type the client mutation
 * inputs in `stores/support-store.ts`. Record schemas live in
 * `packages/database/collections/support-hub.schema.ts`; the server
 * validates requests with `packages/api/src/admin/support-hub/schemas.ts`.
 */
import {
  SUPPORT_CONVERSATION_STATUSES,
  SUPPORT_PRIORITIES,
} from "@asym/database/hooks";
import { z } from "zod";

export const supportConversationStatusSchema = z.enum(
  SUPPORT_CONVERSATION_STATUSES,
);

export const supportPrioritySchema = z.enum(SUPPORT_PRIORITIES);
