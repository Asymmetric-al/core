import type { JsonObject } from "@asym/database/types";
import { z } from "zod";

import { cardRateBpsSchema } from "./guest/card-fee";
import type { RecurringOperationOutcome } from "./recurring-operations/contract";

type RecurringCard = {
  brand: string;
  last4: string;
  exp_month: number;
  exp_year: number;
};

type RecurringPaymentSummary = {
  id: string;
  type?: string;
  card?: RecurringCard;
};

type AccountRequest = {
  account: string;
  timeoutMs: number;
};

export type RecurringProviderRequest = AccountRequest & {
  idempotencyKey: string;
  params: JsonObject;
  remainingMs?: () => number;
};

export type RecurringCollectionPause = {
  behavior: "void" | "keep_as_draft" | "mark_uncollectible";
  resumesAt: number | null;
} | null;

export type RecurringProviderAnswer =
  | {
      result: "succeeded";
      providerObjectId: string;
      productId?: string;
      customerId?: string;
      subscriptionId?: string;
      latestInvoiceId?: string | null;
      paymentIntentId?: string | null;
      items?: { lineId: string; itemId: string; priceId: string | null }[];
      status?: string;
      paymentMethod?: RecurringPaymentSummary;
      pauseCollection?: RecurringCollectionPause;
    }
  | {
      result: "refused" | "not_performed" | "unknown";
      errorCode: string;
      pauseCollection?: RecurringCollectionPause;
    };

type ProviderOperation = (
  input: RecurringProviderRequest,
) => Promise<RecurringProviderAnswer>;

export type RecurringProviderAdapter = {
  createSubscription: ProviderOperation;
  updateItemAmount: ProviderOperation;
  setPaymentMethod: ProviderOperation;
  cancelSubscription: ProviderOperation;
  disableInvoiceAutoAdvance: ProviderOperation;
  skipOccurrence: ProviderOperation;
  pauseCollection: ProviderOperation;
  resumeCollection: ProviderOperation;
  checkCollection: ProviderOperation;
  changeNextDate: ProviderOperation;
  endLines: ProviderOperation;
};

type InvoiceRequest = AccountRequest & { invoiceId: string };

type ProviderReference = string | { id: string };

export type RecurringInvoice = {
  id: string;
  object?: string;
  lines?: {
    object?: string;
    has_more?: boolean;
    data: unknown[];
  };
  parent?: unknown;
  payment_method?: RecurringPaymentSummary;
  payments?: {
    object?: string;
    has_more?: boolean;
    data: {
      id?: string;
      object?: string;
      status: string;
      payment: { type?: string; payment_intent?: ProviderReference };
    }[];
  };
};

export type RecurringInvoiceReader = {
  retrieveInvoiceWithPayments: (
    input: InvoiceRequest,
  ) => Promise<RecurringInvoice>;
  retrieveInvoiceClientSecret: (
    input: InvoiceRequest,
  ) => Promise<string | null>;
};

export type RecurringPaymentMethod = {
  id: string;
  customer: ProviderReference | null;
  type: string;
  card?: RecurringCard;
};

export type RecurringSetupIntent = {
  id: string;
  customer: ProviderReference | null;
  status: string;
  usage: string;
  livemode: boolean;
  payment_method: string | RecurringPaymentMethod | null;
};

export type RecurringSetupAdapter = {
  createSetupIntent: (
    input: AccountRequest & {
      customerId: string;
      idempotencyKey: string;
    },
  ) => Promise<{ setupIntentId: string; clientSecret: string }>;
  retrieveSetupIntent: (
    input: AccountRequest & {
      setupIntentId: string;
    },
  ) => Promise<RecurringSetupIntent>;
};

export type RecurringDispatchPort = {
  sendOperation: (
    opId: string,
  ) => Promise<RecurringOperationOutcome | null | undefined>;
};

const status = z.enum([
  "pending",
  "active",
  "past_due",
  "stop_pending",
  "cancelled",
  "not_started",
]);

const invoiceStatus = z.enum([
  "draft",
  "open",
  "paid",
  "payment_failed",
  "void",
  "zero_due",
  "reconciliation_needed",
]);

const cents = z.int().positive();
const currency = z.string().regex(/^[a-zA-Z]{3}$/);

const line = z.object({
  line_id: z.guid(),
  label: z.string(),
  amount_cents: cents,
  is_fee_cover: z.boolean(),
  last_date: z.iso.date().nullish(),
});

const pause = z.object({
  state: z.enum([
    "requested",
    "paused",
    "uncertain",
    "failed",
    "resume_requested",
    "resume_uncertain",
    "resume_blocked",
    "changed",
  ]),
  confirming: z.boolean().optional(),
  starts_on: z.iso.date().nullable(),
  resumes_on: z.iso.date().nullable(),
  first_date: z.iso.date().nullish(),
  reason: z.string().nullish(),
  provider_paused: z.boolean().optional(),
});

export type RecurringPause = z.infer<typeof pause>;

const PAUSE_STANDING = {
  requested: null,
  failed: null,
  paused: "paused",
  resume_blocked: "paused",
  resume_requested: "paused",
  uncertain: "unconfirmed",
  resume_uncertain: "unconfirmed",
  changed: "unconfirmed",
} as const satisfies Record<RecurringPause["state"], string | null>;

export function pauseStanding(shown: RecurringPause | null | undefined) {
  if (!shown) {
    return null;
  }

  return shown.state === "changed" && shown.provider_paused
    ? "paused"
    : PAUSE_STANDING[shown.state];
}

export const RecurringPausePreview = z.object({
  action: z.enum(["pause", "resume"]),
  revision: z.int().nonnegative(),
  starts_on: z.iso.date().nullable(),
  resumes_on: z.iso.date().nullable(),
  ends_on: z.iso.date().nullable(),
  today_goes_through: z.boolean(),
  today_stays_paused: z.boolean(),
  first_paused: z.iso.date().nullable(),
  paused_count: z.int().nonnegative().nullable(),
  paused_dates: z.array(z.iso.date()),
  next_dates: z.array(z.iso.date()),
  final_date: z.iso.date().nullable(),
});

export const RECURRING_LINE_ACTIONS = [
  "destination",
  "last_date",
  "end",
  "next_date",
] as const;

export const RecurringChangePreview = z.object({
  action: z.enum(RECURRING_LINE_ACTIONS),
  revision: z.int().nonnegative(),
  next_date: z.iso.date(),
  next_dates: z.array(z.iso.date()),
  line: z
    .object({
      line_id: z.guid(),
      label: z.string(),
      amount_cents: cents,
      last_date: z.iso.date().nullable(),
    })
    .nullable(),
  target_label: z.string().nullable(),
  last_date: z.iso.date().nullable(),
  final_date: z.iso.date().nullable(),
  today_goes_through: z.boolean(),
  rest_cents: cents.nullable(),
});

export type RecurringChangePreviewRow = z.infer<typeof RecurringChangePreview>;

export const RecurringDestination = z.union([
  z.object({
    fund_id: z.guid(),
    missionary_id: z.null(),
    label: z.string(),
  }),
  z.object({
    fund_id: z.null(),
    missionary_id: z.guid(),
    label: z.string(),
  }),
]);

export type RecurringDestinationRow = z.infer<typeof RecurringDestination>;

export type RecurringPausePreviewRow = z.infer<typeof RecurringPausePreview>;

const startedAgain = z.object({
  group_id: z.guid(),
  started_on: z.iso.date(),
  state: z.enum(["running", "stopped", "unconfirmed"]),
});

export type StartedAgain = z.infer<typeof startedAgain>;

const restartTarget = z.union([
  z.object({ fund_id: z.guid(), missionary_id: z.never().optional() }),
  z.object({ missionary_id: z.guid(), fund_id: z.never().optional() }),
]);

export const RecurringRestartTerms = z.discriminatedUnion("state", [
  z.object({
    group_id: z.guid(),
    state: z.enum(["running", "stopping", "unresolved"]),
  }),
  z.object({
    group_id: z.guid(),
    state: z.literal("ready"),
    stopped_on: z.iso.date(),
    currency,
    cover_fees: z.boolean(),
    was_anonymous: z.boolean(),
    had_final_date: z.boolean(),
    restarted_as: z.array(
      startedAgain.extend({
        started_from: z.guid(),
        state: z.enum(["running", "unconfirmed"]),
        targets: z.array(z.guid()),
      }),
    ),
    destinations: z
      .array(
        z.union([
          z.intersection(
            restartTarget,
            z.object({
              amount_cents: cents.nullable(),
              open: z.literal(true),
              label: z.string().nullable(),
            }),
          ),
          z.object({ amount_cents: cents.nullable(), open: z.literal(false) }),
        ]),
      )
      .min(1),
  }),
]);

export type RecurringRestartTermsRow = z.infer<typeof RecurringRestartTerms>;

const commitment = z.object({
  group_id: z.guid(),
  status,
  revision: z.int().nonnegative(),
  ctrl_state: z.enum(["managed", "control_lost", "quarantined"]),
  stop_failed: z.boolean().optional(),
  amount_change: z.enum(["pending", "failed", "uncertain"]).nullish(),
  amount_cents: cents,
  currency,
  lines: z.array(line),
  giving_tz: z.string(),
  anchor_date: z.iso.date(),
  next_date: z.iso.date().nullable(),
  skip: z
    .object({
      date: z.iso.date(),
      state: z.enum(["requested", "confirmed", "uncertain", "failed"]),
    })
    .nullish(),
  skipped_dates: z.array(z.iso.date()).optional(),
  paused_dates: z.array(z.iso.date()).optional(),
  pause: pause.nullish(),
  restart_of: z
    .object({ group_id: z.guid(), stopped_on: z.iso.date() })
    .nullish(),
  restarted_as: z.array(startedAgain).optional(),
  invoice_status: invoiceStatus.nullable(),
});

export const VerifiedDonorCommitment = commitment.extend({
  restart: z.enum(["running", "stopping", "unresolved", "ready"]).nullish(),
  unverified: z.never().optional(),
  can_edit: z.boolean().optional(),
  can_skip: z.boolean().optional(),
  can_pause: z.boolean().optional(),
  can_resume: z.boolean().optional(),
  following_date: z.iso.date().nullish(),
  can_change_lines: z.boolean().optional(),
  can_change_date: z.boolean().optional(),
  anchor_day: z.int().min(1).max(31).optional(),
  final_date: z.iso.date().nullish(),
  date_change: z
    .object({
      date: z.iso.date(),
      state: z.enum(["requested", "uncertain", "failed"]),
    })
    .nullish(),
  line_end: z.enum(["requested", "postponed"]).nullish(),
  can_request_stop: z.boolean().optional(),
  card_change: z
    .enum(["pending", "succeeded", "failed", "uncertain"])
    .nullish(),
  cover_fees: z.boolean(),
  card_rate_bps: cardRateBpsSchema.optional(),
  card_fee_offered: z.boolean().optional(),
  pm_brand: z.string().nullable(),
  pm_last4: z
    .string()
    .regex(/^\d{4}$/)
    .nullable(),
  pm_exp_month: z.int().min(1).max(12).nullable(),
  pm_exp_year: z.int().nullable(),
});

export const UnverifiedDonorCommitment = z.strictObject({
  group_id: z.guid(),
  status,
  revision: z.int().nonnegative(),
  ctrl_state: commitment.shape.ctrl_state,
  unverified: z.literal(true),
  can_edit: z.literal(false).optional(),
  can_request_stop: z.boolean(),
  stop_failed: z.boolean(),
});

export const DonorCommitment = z.union([
  UnverifiedDonorCommitment,
  VerifiedDonorCommitment,
]);

export type DonorCommitmentRow = z.infer<typeof DonorCommitment>;

export type VerifiedDonorCommitmentRow = z.infer<
  typeof VerifiedDonorCommitment
>;

export type UnverifiedDonorCommitmentRow = z.infer<
  typeof UnverifiedDonorCommitment
>;

export const StaffAllocation = z.object({
  line_id: z.guid(),
  amount_cents: cents,
});

export const StaffCommitment = commitment.extend({
  has_subscription: z.boolean().optional(),
  donor_id: z.guid().nullable(),
  donor_label: z.string().trim().min(1).nullish(),
  has_failed_invoice: z.boolean().optional(),
  needs_proof: z.boolean(),
  is_anonymous: z.boolean().nullish(),
  cases: z.array(
    z.object({
      case_id: z.guid(),
      kind: z.enum([
        "amount_mismatch",
        "retry_fired_anyway",
        "unexpected_period",
        "skipped_date_paid",
        "paused_date_paid",
      ]),
      expected_cents: z.int().nonnegative().nullable(),
      paid_cents: z.int().nonnegative(),
      fee_cover: z.union([StaffAllocation, z.literal("unverified")]).nullish(),
      currency,
      lines: z.array(line).nullish(),
    }),
  ),
});

export type StaffCommitmentRow = z.infer<typeof StaffCommitment>;

const adoptionIds = z.object({
  case_id: z.guid(),
  donation_id: z.guid(),
  staged_gift_id: z.guid(),
});

export const StaffAdoption = z.discriminatedUnion("outcome", [
  adoptionIds.extend({ outcome: z.enum(["adopted", "already_adopted"]) }),
  adoptionIds.extend({
    outcome: z.literal("allocation_conflict"),
    recorded_lines: z.array(StaffAllocation).min(1),
  }),
]);

export const MONTHLY_SUPPORT_LIMIT = 100;

export const MissionarySupportLine = z.object({
  donor_id: z.guid().nullable(),
  amount_cents: cents,
  currency,
  status,
  next_date: z.iso.date().nullable(),
  skipped_next: z.iso.date().nullish(),
  pause: z
    .object({
      resumes_on: z.iso.date().nullable(),
      indefinite: z.boolean(),
    })
    .nullish(),
  skipped_dates: z.array(z.iso.date()).optional(),
  invoice_status: invoiceStatus.nullable(),
  uncollected: z.boolean().optional(),
  end_date: z.iso.date().nullish(),
});

export type MissionarySupportRow = z.infer<typeof MissionarySupportLine>;
