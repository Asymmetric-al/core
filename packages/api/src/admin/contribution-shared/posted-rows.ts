import { z } from "zod";

import { sharedContributionCorrectionStateSchema } from "./row-schema";
import { ApiHttpError } from "../../shared/api-http-error";

import type { SharedContributionCorrectionState } from "./row-contract";
import type { LineBasedGiftLine } from "../../shared/line-based-gifts";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { Json } from "@asym/database/types";

export interface PostedContributionRowsClient {
  rpc: (
    fn: "staff_posted_contribution_rows",
    args: { p_tenant_id: string; p_donation_ids: string[] },
  ) => PromiseLike<{
    data: unknown;
    error: { message?: string | null } | null;
  }>;
}

export type PostedContributionRowsReader = (args: {
  p_tenant_id: string;
  p_donation_ids: string[];
}) => PromiseLike<{
  data: unknown;
  error: { message?: string | null } | null;
}>;

export type PostedContributionRowsSourceClient =
  | RequestSessionClient
  | PostedContributionRowsClient
  | PostedContributionRowsReader;

export interface StaffPostedContributionRow {
  donationId: string;
  correctionState: SharedContributionCorrectionState;
  lineCount: number;
  lines: LineBasedGiftLine[];
  correctionCents: number | null;
}

const MAX_POSTED_CONTRIBUTION_ROW_BATCH = 100;

const jsonValueSchema = z.json();

const nullableStringSchema = z.string().nullable();

const booleanSchema = z.boolean();

const positiveSafeIntegerSchema = z
  .number()
  .refine((value) => Number.isSafeInteger(value) && value > 0);

const signedCentsSchema = z.int();

const nonNegativeCentsSchema = z.union([
  z.number().refine((value) => Number.isSafeInteger(value) && value >= 0),
  z
    .string()
    .trim()
    .refine((value) => /^(?:0|[1-9]\d*)$/.test(value))
    .transform(Number)
    .refine((value) => Number.isSafeInteger(value) && value >= 0),
]);

const rawPostedContributionRowSchema = z.object({
  donation_id: z.string(),
  correction_state: jsonValueSchema.optional(),
  line_count: jsonValueSchema.optional(),
  lines: jsonValueSchema.optional(),
});

const rawPostedContributionLineSchema = z.object({
  line_number: jsonValueSchema.optional(),
  fund_id: jsonValueSchema.optional(),
  fund_name: jsonValueSchema.optional(),
  missionary_id: jsonValueSchema.optional(),
  worker_public_name: jsonValueSchema.optional(),
  is_fee_cover: jsonValueSchema.optional(),
  amount: jsonValueSchema.optional(),
  correction_cents: jsonValueSchema.optional(),
});

function parseNullableString(
  value: Json | undefined,
  field: string,
): string | null {
  const parsed = nullableStringSchema.safeParse(value);

  if (parsed.success) {
    return parsed.data;
  }

  throw new ApiHttpError(
    500,
    `Invalid posted contribution line field: ${field}.`,
  );
}

function parsePositiveInteger(value: Json | undefined, field: string): number {
  const parsed = positiveSafeIntegerSchema.safeParse(value);

  if (parsed.success) {
    return parsed.data;
  }

  throw new ApiHttpError(500, `Invalid posted contribution field: ${field}.`);
}

function parseNonNegativeCents(value: Json | undefined): number {
  const parsed = nonNegativeCentsSchema.safeParse(value);

  if (parsed.success) {
    return parsed.data;
  }

  throw new ApiHttpError(500, "Invalid posted contribution line amount.");
}

function parseCorrectionCents(value: Json): number {
  const parsed = signedCentsSchema.safeParse(value);

  if (parsed.success) {
    return parsed.data;
  }

  throw new ApiHttpError(500, "Invalid posted contribution line correction.");
}

export function parseStaffPostedContributionRows(
  expectedDonationIds: readonly string[],
  raw: Json | undefined,
): Map<string, StaffPostedContributionRow> {
  if (!Array.isArray(raw)) {
    throw new ApiHttpError(500, "Invalid posted contribution rows payload.");
  }

  const expectedSet = new Set(expectedDonationIds);
  const rowsByDonationId = new Map<string, StaffPostedContributionRow>();

  for (const item of raw) {
    const parsedRow = rawPostedContributionRowSchema.safeParse(item);

    if (!parsedRow.success) {
      throw new ApiHttpError(500, "Malformed posted contribution row.");
    }

    const row = parsedRow.data;
    const donationId = row.donation_id;

    if (!expectedSet.has(donationId)) {
      throw new ApiHttpError(
        500,
        "Unexpected donation in posted contribution rows.",
      );
    }

    if (rowsByDonationId.has(donationId)) {
      throw new ApiHttpError(
        500,
        "Duplicate donation in posted contribution rows.",
      );
    }

    const parsedCorrectionState =
      sharedContributionCorrectionStateSchema.safeParse(row.correction_state);

    if (!parsedCorrectionState.success) {
      throw new ApiHttpError(
        500,
        "Invalid correction state in posted contribution rows.",
      );
    }

    const correctionState = parsedCorrectionState.data;

    const lineCount = parsePositiveInteger(row.line_count, "line_count");

    if (!Array.isArray(row.lines) || row.lines.length !== lineCount) {
      throw new ApiHttpError(
        500,
        "Incomplete line set in posted contribution rows.",
      );
    }

    const seenLineNumbers = new Set<number>();
    let feeCoverCount = 0;
    let correctionCents = 0;
    let knownCorrections = 0;
    const lines: LineBasedGiftLine[] = [];

    for (const rawLine of row.lines) {
      const parsedLine = rawPostedContributionLineSchema.safeParse(rawLine);

      if (!parsedLine.success) {
        throw new ApiHttpError(500, "Malformed posted contribution line.");
      }

      const line = parsedLine.data;

      const lineNumber = parsePositiveInteger(line.line_number, "line_number");

      if (seenLineNumbers.has(lineNumber)) {
        throw new ApiHttpError(
          500,
          "Duplicate line number in posted contribution rows.",
        );
      }

      seenLineNumbers.add(lineNumber);

      if (line.correction_cents !== undefined) {
        correctionCents += parseCorrectionCents(line.correction_cents);
        knownCorrections += 1;

        if (!Number.isSafeInteger(correctionCents)) {
          throw new ApiHttpError(
            500,
            "Invalid posted contribution correction total.",
          );
        }
      }

      const parsedFeeCover = booleanSchema.safeParse(line.is_fee_cover);

      if (!parsedFeeCover.success) {
        throw new ApiHttpError(
          500,
          "Invalid fee cover flag in posted contribution rows.",
        );
      }

      if (parsedFeeCover.data) {
        feeCoverCount += 1;

        if (feeCoverCount > 1) {
          throw new ApiHttpError(
            500,
            "Duplicate fee cover line in posted contribution rows.",
          );
        }
      }

      lines.push({
        donation_id: donationId,
        line_number: lineNumber,
        fund_id: parseNullableString(line.fund_id, "fund_id"),
        fund_name: parseNullableString(line.fund_name, "fund_name"),
        missionary_id: parseNullableString(line.missionary_id, "missionary_id"),
        worker_public_name: parseNullableString(
          line.worker_public_name,
          "worker_public_name",
        ),
        is_fee_cover: parsedFeeCover.data,
        amount: parseNonNegativeCents(line.amount),
      });
    }

    if (knownCorrections > 0 && knownCorrections !== lineCount) {
      throw new ApiHttpError(
        500,
        "Incomplete posted contribution corrections.",
      );
    }

    const legacyCorrection = correctionState === "none" ? 0 : null;
    lines.sort((left, right) => left.line_number - right.line_number);
    rowsByDonationId.set(donationId, {
      donationId,
      correctionState,
      lineCount,
      lines,
      correctionCents:
        knownCorrections === 0 ? legacyCorrection : correctionCents,
    });
  }

  if (rowsByDonationId.size !== expectedSet.size) {
    throw new ApiHttpError(
      500,
      "Missing donation in posted contribution rows.",
    );
  }

  return rowsByDonationId;
}

const callableSchema = z.function();

function isPostedReader(
  source:
    | PostedContributionRowsSourceClient
    | Partial<PostedContributionRowsClient>,
): source is PostedContributionRowsReader {
  return callableSchema.safeParse(source).success;
}

export async function loadStaffPostedContributionRows(
  client:
    | PostedContributionRowsSourceClient
    | Partial<PostedContributionRowsClient>
    | null
    | undefined,
  tenantId: string,
  donationIds: readonly string[],
): Promise<Map<string, StaffPostedContributionRow>> {
  const uniqueIds = [...new Set(donationIds.filter(Boolean))];

  if (uniqueIds.length === 0) {
    return new Map();
  }

  if (uniqueIds.length > MAX_POSTED_CONTRIBUTION_ROW_BATCH) {
    throw new ApiHttpError(
      500,
      "Posted contribution row batch exceeds page limit.",
    );
  }

  const args = {
    p_tenant_id: tenantId,
    p_donation_ids: uniqueIds,
  };

  let result: {
    data: unknown;
    error: { message?: string | null } | null;
  };

  if (client && isPostedReader(client)) {
    result = await client(args);
  } else if (!client?.rpc || !callableSchema.safeParse(client.rpc).success) {
    throw new ApiHttpError(500, "Posted contribution row reader unavailable.");
  } else if ("from" in client) {
    result = await client.rpc("staff_posted_contribution_rows", args);
  } else {
    result = await client.rpc("staff_posted_contribution_rows", args);
  }

  const { data, error } = result;

  if (error) {
    throw new ApiHttpError(
      500,
      error.message ?? "Failed to load posted contribution rows.",
    );
  }

  const parsedPayload = jsonValueSchema.safeParse(data);

  if (!parsedPayload.success) {
    throw new ApiHttpError(500, "Invalid posted contribution rows payload.");
  }

  return parseStaffPostedContributionRows(uniqueIds, parsedPayload.data);
}
