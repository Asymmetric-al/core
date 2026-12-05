import { z } from "zod";

import {
  EVE_ADMIN_MEMORY_CATEGORIES,
  EVE_ADMIN_MEMORY_EXCLUSION_CODES,
} from "./types";

const source = z.enum(["auto_save", "manual"]);

const entry = z.object({
  category: z.enum(EVE_ADMIN_MEMORY_CATEGORIES),
  content: z.string(),
  createdAt: z.string(),
  deletedAt: z.string().optional(),
  id: z.string(),
  isDeleted: z.boolean(),
  ownerProfileId: z.string(),
  scopeType: z.literal("admin_private"),
  source,
  tenantId: z.string(),
  title: z.string(),
  updatedAt: z.string(),
  version: z.number(),
});

const historyRecord = z.object({
  action: z.enum(["created", "deleted", "updated"]),
  category: z.enum(EVE_ADMIN_MEMORY_CATEGORIES),
  changedAt: z.string(),
  changedByProfileId: z.string(),
  content: z.string(),
  entryId: z.string(),
  id: z.string(),
  source,
  title: z.string(),
  version: z.number(),
});

const setting = z.object({
  autoSaveEnabled: z.boolean(),
  category: z.enum(EVE_ADMIN_MEMORY_CATEGORIES),
  updatedAt: z.string(),
});

const notStored = z.object({
  stored: z.literal(false),
  exclusions: z.array(z.enum(EVE_ADMIN_MEMORY_EXCLUSION_CODES)).min(1),
});

export const eveAdminMemoryAnswerSchema = z.object({
  entries: z.array(entry),
  history: z.array(historyRecord),
  settings: z.array(setting),
  mutation: z
    .union([
      notStored,
      z.object({ stored: z.literal(true), entry: entry.optional() }),
      z.object({ deleted: z.literal(true) }),
    ])
    .optional(),
  requestId: z.string(),
});

export const eveAdminMemoryRefusalSchema = z.object({ mutation: notStored });

export type EveAdminMemoryAnswer = z.infer<typeof eveAdminMemoryAnswerSchema>;
