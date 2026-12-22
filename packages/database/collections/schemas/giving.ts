import { z } from "zod";

export const donationStatusSchema = z.enum([
  "pending",
  "processing",
  "completed",
  "failed",
  "refunded",
  "abandoned",
]);

export const donorActivitySchema = z.object({
  id: z.string().min(1),
  donor_id: z.string().nullable(),
  type: z.string().min(1),
  title: z.string().min(1),
  description: z.string().nullable(),
  date: z.string().nullable(),
  amount: z.number().nullable(),
  status: z.string().nullable(),
  gift_type: z.string().nullable(),
  note: z.string().nullable(),
  created_at: z.string().min(1),
  updated_at: z.string().min(1),
});

export const fundSchema = z.object({
  id: z.string().min(1),
  tenant_id: z.string().min(1),
  legal_entity_id: z.string().min(1),
  system_purpose: z.literal("fee_cover").nullable(),
  name: z.string(),
  description: z.string().nullable(),
  target_amount: z.number(),
  goal_amount: z.number(),
  current_amount: z.number(),
  currency: z.string().nullable(),
  missionary_id: z.string().nullable(),
  is_active: z.boolean(),
  start_date: z.string().nullable(),
  end_date: z.string().nullable(),
  created_at: z.string().min(1),
  updated_at: z.string().min(1),
});
