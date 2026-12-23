import { z } from "zod";

import type { Json } from "@asym/database/types";

type Row = Record<string, Json | undefined>;

type Tables = Record<string, readonly Row[] | undefined>;

const readerArgs = z.object({
  p_donor_id: z.string().nullish(),
  p_donation_ids: z.array(z.string()).nullish(),
  p_worker_id: z.string().nullish(),
  p_since: z.string().nullish(),
  p_after_created_at: z.string().nullish(),
  p_after_id: z.string().nullish(),
  p_limit: z.number().nullish(),
  p_pledge_id: z.string().nullish(),
  p_staged_gift_id: z.string().nullish(),
  p_attempt_id: z.string().nullish(),
  p_parent_id: z.string().nullish(),
  p_donation_id: z.string().nullish(),
  p_actions: z.array(z.string()).nullish(),
});

const surfaceSchema = z.looseObject({ source_surface: z.string().optional() });

type ReaderArgs = z.infer<typeof readerArgs>;

const cellText = z.union([z.string(), z.number().transform(String)]).catch("");

const cell = (row: Row, column: string) => cellText.parse(row[column]);

function byColumns(columns: readonly string[], direction: 1 | -1) {
  return (left: Row, right: Row) => {
    for (const column of columns) {
      const compared = cell(left, column).localeCompare(cell(right, column));

      if (compared !== 0) {
        return direction * compared;
      }
    }

    return 0;
  };
}

function pick(row: Row, columns: readonly string[]): Row {
  return Object.fromEntries(
    columns.map((column) => [column, row[column] ?? null]),
  );
}

const INTAKE_COLUMNS = [
  "id",
  "donor_id",
  "missionary_id",
  "fund_id",
  "amount",
  "currency",
  "status",
  "intake_format",
  "is_recurring",
  "recurring_interval",
  "pledge_id",
  "donation_type",
  "gift_date",
  "refund_amount",
  "refunded_at",
  "created_at",
  "updated_at",
];

const LEGACY_COLUMNS = [
  "id",
  "amount",
  "currency",
  "refund_amount",
  "fund_id",
  "missionary_id",
  "status",
];

const WORKER_COLUMNS = [
  ...LEGACY_COLUMNS,
  "donation_type",
  "created_at",
  "gift_date",
];

const AGREEMENT_COLUMNS = [
  "id",
  "status",
  "frequency",
  "amount",
  "currency",
  "fund_id",
  "missionary_id",
  "next_payment_date",
  "next_charge_at",
  "stripe_subscription_id",
];

const ATTEMPT_COLUMNS = [
  "id",
  "status",
  "purpose",
  "recipient_id",
  "resend_of",
  "error_code",
];

const isLegacy = (row: Row) => row.intake_format !== "line_based";

function intakeGifts(args: ReaderArgs, donations: Row[], tables: Tables) {
  const asked = args.p_donation_ids
    ? donations.filter((row) => args.p_donation_ids?.includes(cell(row, "id")))
    : donations.filter(
        (row) =>
          row.donor_id === args.p_donor_id &&
          !tables.posted_gifts?.some((gift) => gift.donation_id === row.id),
      );

  return asked
    .sort(byColumns(["gift_date", "created_at", "id"], -1))
    .map((row) => ({
      ...pick(row, INTAKE_COLUMNS),
      has_provider_charge:
        cell(row, "stripe_charge_id") !== "" ||
        cell(row, "stripe_payment_intent_id") !== "",
    }));
}

function workerGifts(args: ReaderArgs, donations: Row[], tables: Tables) {
  const after = { created_at: args.p_after_created_at, id: args.p_after_id };
  const order = byColumns(["created_at", "id"], 1);

  return donations
    .filter(
      (row) =>
        isLegacy(row) &&
        (args.p_donation_ids
          ? args.p_donation_ids.includes(cell(row, "id"))
          : row.missionary_id === args.p_worker_id) &&
        cell(row, "created_at") >= (args.p_since ?? "") &&
        (!args.p_after_id || order(row, after) > 0),
    )
    .sort(order)
    .map((row) => ({
      ...pick(row, WORKER_COLUMNS),
      donor_id:
        row.missionary_id === args.p_worker_id &&
        row.is_anonymous !== true &&
        tables.donors?.some(
          (donor) =>
            donor.id === row.donor_id &&
            donor.ministry_assignment_id === args.p_worker_id,
        )
          ? (row.donor_id ?? null)
          : null,
    }));
}

function agreements(args: ReaderArgs, pledges: Row[], donations: Row[]) {
  const linked = donations
    .filter((row) => row.pledge_id === args.p_pledge_id)
    .sort(byColumns(["gift_date"], -1));

  const agreement = pledges.find((row) => row.id === args.p_pledge_id);

  return agreement
    ? [
        {
          ...pick(agreement, AGREEMENT_COLUMNS),
          linked_gift_count: linked.length,
          last_linked_gift_date: linked[0]?.gift_date ?? null,
        },
      ]
    : [];
}

function receiptAttempts(args: ReaderArgs, mail: Row[]) {
  return mail
    .filter(
      (row) =>
        row.staged_gift_id === args.p_staged_gift_id &&
        (row.purpose === "receipt" || row.purpose === "updated_receipt") &&
        (!args.p_attempt_id || row.id === args.p_attempt_id) &&
        (!args.p_parent_id || row.resend_of === args.p_parent_id),
    )
    .sort(byColumns(["requested_at", "id"], -1))
    .slice(0, 1)
    .map((row) => pick(row, ATTEMPT_COLUMNS));
}

function commandHistory(args: ReaderArgs, logs: Row[], records: Row[]): Row[] {
  const ids = new Set(
    records.flatMap((row) =>
      row.donation_id === args.p_donation_id ? [row.id] : [],
    ),
  );

  return logs
    .filter(
      (row) =>
        ids.has(row.resource_id) &&
        args.p_actions?.includes(cell(row, "action")),
    )
    .sort(byColumns(["created_at"], -1))
    .map((row) => ({
      ...pick(row, ["id", "action", "created_at"]),
      source_surface: surfaceSchema.parse(row.details).source_surface ?? null,
    }));
}

export function staffGiftReaderRows(
  name: string,
  params: unknown,
  tables: Tables,
  tenantId: string | null,
): Row[] | null {
  const args = readerArgs.parse(params);

  const rowsOf = (table: string) =>
    (tables[table] ?? []).filter(
      (row) => tenantId === null || row.tenant_id === tenantId,
    );

  const limit = args.p_limit ?? Infinity;

  switch (name) {
    case "staff_donor_intake_gifts": {
      return intakeGifts(args, rowsOf("donations"), tables).slice(0, limit);
    }

    case "staff_donor_legacy_gifts": {
      return rowsOf("donations")
        .filter(
          (row) =>
            isLegacy(row) &&
            row.donor_id === args.p_donor_id &&
            cell(row, "id") > (args.p_after_id ?? ""),
        )
        .sort(byColumns(["id"], 1))
        .map((row) => pick(row, LEGACY_COLUMNS))
        .slice(0, limit);
    }

    case "staff_worker_legacy_gifts": {
      return workerGifts(args, rowsOf("donations"), tables).slice(0, limit);
    }

    case "staff_contribution_agreement": {
      return agreements(args, rowsOf("donor_pledges"), rowsOf("donations"));
    }

    case "staff_gift_receipt_attempt": {
      return receiptAttempts(args, rowsOf("email_send_logs"));
    }

    case "staff_gift_command_history": {
      return commandHistory(args, rowsOf("audit_logs"), [
        ...rowsOf("staged_gifts"),
        ...rowsOf("posted_gifts"),
      ]).slice(0, limit);
    }

    default: {
      return null;
    }
  }
}

export function staffGiftReaderResponse(
  rows: Row[],
  headers: HeadersInit | undefined,
): Response {
  if (
    new Headers(headers).get("accept") !== "application/vnd.pgrst.object+json"
  ) {
    return Response.json(rows);
  }

  return rows.length === 1
    ? Response.json(rows[0])
    : Response.json(
        {
          code: "PGRST116",
          details: `The result contains ${rows.length} rows`,
          hint: null,
          message: "Cannot coerce the result to a single JSON object",
        },
        { status: 406 },
      );
}
