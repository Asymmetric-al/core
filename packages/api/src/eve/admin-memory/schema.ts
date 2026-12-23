import { z } from "zod";

import { EVE_ADMIN_MEMORY_CATEGORIES } from "./types";

export const eveAdminMemoryCategorySchema = z.enum(EVE_ADMIN_MEMORY_CATEGORIES);

export const createEveAdminMemorySchema = z
  .object({
    category: eveAdminMemoryCategorySchema,
    content: z.string().trim().min(1).max(4000),
    scopeType: z.literal("admin_private").default("admin_private"),
    source: z.enum(["manual", "auto_save"]).default("manual"),
    title: z.string().trim().min(1).max(120),
  })
  .strict();

export const updateEveAdminMemorySchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("edit"),
      category: eveAdminMemoryCategorySchema,
      content: z.string().trim().min(1).max(4000),
      entryId: z.uuid(),
      expectedVersion: z.number().int().positive(),
      title: z.string().trim().min(1).max(120),
    })
    .strict(),
  z
    .object({
      action: z.literal("set_auto_save"),
      category: eveAdminMemoryCategorySchema,
      enabled: z.boolean(),
    })
    .strict(),
]);

export const deleteEveAdminMemorySchema = z
  .object({
    entryId: z.uuid(),
    expectedVersion: z.number().int().positive(),
  })
  .strict();

export const eveAdminMemoryCursorSchema = z.object({
  id: z.uuid(),
  updatedAt: z.iso.datetime({ offset: true }),
});

export const searchEveAdminMemorySchema = z
  .object({
    after: eveAdminMemoryCursorSchema.optional(),
    includeDeleted: z
      .stringbool({ truthy: ["true"], falsy: ["false"] })
      .default(false),
    match: z.literal("contains").optional(),
    query: z.string().trim().max(100).default(""),
  })
  .strict();
