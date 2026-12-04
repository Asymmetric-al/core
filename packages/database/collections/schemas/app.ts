import { z } from "zod";

export const assetSchema = z.object({
  id: z.string().min(1),
  public_id: z.string().min(1),
  secure_url: z.string().min(1),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  format: z.string().nullable(),
  resource_type: z.string(),
  purpose: z.string().nullable(),
  user_id: z.string().nullable(),
  tenant_id: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
  created_at: z.string().min(1),
  updated_at: z.string().min(1),
});
