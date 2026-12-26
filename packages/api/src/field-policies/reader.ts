import { z } from "zod";

import { CATEGORY_ORDER } from "./taxonomy";
import type { SensitivityCategory, Surface } from "./taxonomy";

import type { RequestSessionClient } from "../shared/request-session-client";

export type FieldPolicyRow = Readonly<{
  recordType: string;
  fieldKey: string;
  surface: Surface;
  tenantId: string | null;
  visible: boolean;
  editable: boolean;
  exportable: boolean;
  sensitivityCategory: SensitivityCategory;
}>;

export type FieldPolicySet = Readonly<{
  surface: Surface;
  recordType: string;
  /** Missing, unclassified and dotted keys are denied, without a positive fallback. */
  get: (fieldKey: string) => FieldPolicyRow | undefined;
}>;

export type LoadFieldPoliciesInput = Readonly<{
  sessionClient: RequestSessionClient;
  surface: Surface;
  recordType: string;
  /** Reserved; deliberately ignored until tenant override qualification. */
  tenantId?: string | null;
}>;

const reservedReceipts = new Set([
  "receipts",
  "gift_receipt_records",
  "contribution_receipt_snapshots",
]);

const processorIdentifiers = new Set([
  "stripe_charge_id",
  "stripe_customer_id",
  "stripe_subscription_id",
  "stripe_payment_intent_id",
  "stripe_payment_method_id",
  "stripe_refund_ids",
]);

const restrictedCategories = new Set<SensitivityCategory>([
  "internal",
  "care",
  "security",
]);

const wholeKey = /^[a-z_][a-z0-9_]*$/;

const rawFieldPolicyRowSchema = z.object({
  record_type: z.string(),
  surface: z.string(),
  tenant_id: z.null(),
  field_key: z.string().regex(wholeKey),
  sensitivity_category: z.enum(CATEGORY_ORDER),
  visible: z.boolean(),
  editable: z.boolean(),
  exportable: z.boolean(),
});

export class FieldPolicyReadError extends Error {
  constructor(cause: Error) {
    super("Unable to load field policies", { cause });
    this.name = "FieldPolicyReadError";
  }
}

/** Returns a static ceiling, never actor authority. RLS remains a separate backup. */
export async function loadFieldPolicies({
  sessionClient,
  surface,
  recordType,
}: LoadFieldPoliciesInput): Promise<FieldPolicySet> {
  const rows = new Map<string, FieldPolicyRow>();

  const result: FieldPolicySet = Object.freeze({
    surface,
    recordType,
    get(fieldKey: string) {
      return wholeKey.test(fieldKey) ? rows.get(fieldKey) : undefined;
    },
  });

  if (!wholeKey.test(surface) || reservedReceipts.has(recordType)) {
    return result;
  }

  const { data, error } = await sessionClient
    .from("field_policies")
    .select(
      "record_type,field_key,surface,tenant_id,visible,editable,exportable,sensitivity_category",
    )
    .eq("record_type", recordType)
    .eq("surface", surface)
    .is("tenant_id", null);

  if (error) {
    throw new FieldPolicyReadError(error);
  }

  const duplicates = new Set<string>();

  for (const raw of data ?? []) {
    // Validate the boundary even if a privileged writer or malformed adapter supplied it.
    const parsedRow = rawFieldPolicyRowSchema.safeParse(raw);

    if (
      !parsedRow.success ||
      parsedRow.data.record_type !== recordType ||
      parsedRow.data.surface !== surface
    ) {
      continue;
    }

    const row = parsedRow.data;
    const fieldKey: string = row.field_key;

    if (rows.has(fieldKey) || duplicates.has(fieldKey)) {
      rows.delete(fieldKey);
      duplicates.add(fieldKey);
      continue;
    }

    const processor = processorIdentifiers.has(fieldKey);

    const deny =
      surface !== "mission_control" &&
      (processor || restrictedCategories.has(row.sensitivity_category));

    rows.set(
      fieldKey,
      Object.freeze({
        recordType,
        fieldKey,
        surface,
        tenantId: null,
        visible: !deny && row.visible,
        editable: !deny && fieldKey !== "stripe_refund_ids" && row.editable,
        exportable: !deny && !processor && row.exportable,
        sensitivityCategory: row.sensitivity_category,
      }),
    );
  }

  return result;
}
