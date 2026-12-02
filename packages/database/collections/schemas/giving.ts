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

export const donorPledgeSchema = z.object({
  id: z.string().min(1),
  tenant_id: z.string().nullable(),
  donor_id: z.string().nullable(),
  missionary_id: z.string().nullable(),
  fund_id: z.string().nullable(),
  // Mirrors the DB CHECK constraint donor_pledges_amount_nonnegative.
  amount: z.number().nonnegative(),
  currency: z.string(),
  frequency: z.string().nullable(),
  status: z.string(),
  start_date: z.string().nullable(),
  end_date: z.string().nullable(),
  next_payment_date: z.string().nullable(),
  stripe_subscription_id: z.string().nullable(),
  billing_day_of_month: z.number().int().nullable(),
  billing_timezone: z.string().nullable(),
  stripe_payment_method_id: z.string().nullable(),
  retry_count: z.number().int(),
  last_charge_at: z.string().nullable(),
  last_charge_attempt: z.string().nullable(),
  failed_charge_count: z.number().int(),
  pause_reason: z.string().nullable(),
  paused_at: z.string().nullable(),
  next_charge_at: z.string().nullable(),
  // Mirror donor_pledges_total_paid_nonnegative / _total_expected_nonnegative.
  total_paid: z.number().nonnegative(),
  total_expected: z.number().nonnegative(),
  payments_completed: z.number().int().nullable(),
  payments_remaining: z.number().int().nullable(),
  payment_method: z.string().nullable(),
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
