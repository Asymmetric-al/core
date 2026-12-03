"use client";

import { assetSchema } from "../schemas/app";
import { defineSupabaseCollection } from "../supabase-collection";

export const assetsCollection = defineSupabaseCollection({
  tableName: "assets",
  schema: assetSchema,
  keys: ["id"],
  realtime: {
    enabled: false,
    reason:
      "Asset metadata can contain private upload context and does not need live sync by default.",
  },
});
