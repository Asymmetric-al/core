import { sharedContributionCorrectionStateSchema } from "./row-schema";
import { ApiHttpError } from "../../shared/api-http-error";

import type { SharedContributionCorrectionState } from "./row-contract";
import type { LineBasedGiftLine } from "../../shared/line-based-gifts";
import type { RequestSessionClient } from "../../shared/request-session-client";

export interface PostedContributionRowsClient {
  rpc(
    fn: "staff_posted_contribution_rows",
    args: { p_tenant_id: string; p_donation_ids: string[] },
  ): PromiseLike<{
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
}

const MAX_POSTED_CONTRIBUTION_ROW_BATCH = 100;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseNullableString(value: unknown, field: string): string | null {
  if (value === null) {
    return null;
  }

  if (typeof value === "string") {
    return value;
  }

  throw new ApiHttpError(
    500,
    `Invalid posted contribution line field: ${field}.`,
  );
}

function parsePositiveInteger(value: unknown, field: string): number {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) {
    return value;
  }

  throw new ApiHttpError(500, `Invalid posted contribution field: ${field}.`);
}

function parseNonNegativeCents(value: unknown): number {
  if (typeof value === "number") {
    if (Number.isSafeInteger(value) && value >= 0) {
      return value;
    }

    throw new ApiHttpError(500, "Invalid posted contribution line amount.");
  }

  if (typeof value === "string") {
    const trimmed = value.trim();

    if (/^(?:0|[1-9]\d*)$/.test(trimmed)) {
      const parsed = Number(trimmed);

      if (Number.isSafeInteger(parsed) && parsed >= 0) {
        return parsed;
      }
    }
  }

  throw new ApiHttpError(500, "Invalid posted contribution line amount.");
}

export function parseStaffPostedContributionRows(
  expectedDonationIds: readonly string[],
  raw: unknown,
): Map<string, StaffPostedContributionRow> {
  if (!Array.isArray(raw)) {
    throw new ApiHttpError(500, "Invalid posted contribution rows payload.");
  }

  const expectedSet = new Set(expectedDonationIds);
  const rowsByDonationId = new Map<string, StaffPostedContributionRow>();

  for (const item of raw) {
    if (!isPlainRecord(item) || typeof item.donation_id !== "string") {
      throw new ApiHttpError(500, "Malformed posted contribution row.");
    }

    const donationId = item.donation_id;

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
      sharedContributionCorrectionStateSchema.safeParse(item.correction_state);

    if (!parsedCorrectionState.success) {
      throw new ApiHttpError(
        500,
        "Invalid correction state in posted contribution rows.",
      );
    }

    const correctionState = parsedCorrectionState.data;

    const lineCount = parsePositiveInteger(item.line_count, "line_count");

    if (!Array.isArray(item.lines) || item.lines.length !== lineCount) {
      throw new ApiHttpError(
        500,
        "Incomplete line set in posted contribution rows.",
      );
    }

    const seenLineNumbers = new Set<number>();
    let feeCoverCount = 0;
    const lines: LineBasedGiftLine[] = [];

    for (const rawLine of item.lines) {
      if (!isPlainRecord(rawLine)) {
        throw new ApiHttpError(500, "Malformed posted contribution line.");
      }

      const lineNumber = parsePositiveInteger(
        rawLine.line_number,
        "line_number",
      );

      if (seenLineNumbers.has(lineNumber)) {
        throw new ApiHttpError(
          500,
          "Duplicate line number in posted contribution rows.",
        );
      }

      seenLineNumbers.add(lineNumber);

      if (typeof rawLine.is_fee_cover !== "boolean") {
        throw new ApiHttpError(
          500,
          "Invalid fee cover flag in posted contribution rows.",
        );
      }

      if (rawLine.is_fee_cover) {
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
        fund_id: parseNullableString(rawLine.fund_id, "fund_id"),
        fund_name: parseNullableString(rawLine.fund_name, "fund_name"),
        missionary_id: parseNullableString(
          rawLine.missionary_id,
          "missionary_id",
        ),
        worker_public_name: parseNullableString(
          rawLine.worker_public_name,
          "worker_public_name",
        ),
        is_fee_cover: rawLine.is_fee_cover,
        amount: parseNonNegativeCents(rawLine.amount),
      });
    }

    lines.sort((left, right) => left.line_number - right.line_number);
    rowsByDonationId.set(donationId, {
      donationId,
      correctionState,
      lineCount,
      lines,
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

export async function loadStaffPostedContributionRows(
  client:
    | PostedContributionRowsSourceClient
    | Partial<PostedContributionRowsClient>
    | null
    | undefined,
  tenantId: string,
  donationIds: readonly string[],
): Promise<Map<string, StaffPostedContributionRow>> {
  const uniqueIds = Array.from(new Set(donationIds.filter(Boolean)));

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

  if (typeof client === "function") {
    result = await client(args);
  } else if (client && "from" in client) {
    result = await client.rpc("staff_posted_contribution_rows", args);
  } else if (client && typeof client.rpc === "function") {
    result = await client.rpc("staff_posted_contribution_rows", args);
  } else {
    throw new ApiHttpError(500, "Posted contribution row reader unavailable.");
  }

  const { data, error } = result;

  if (error) {
    throw new ApiHttpError(
      500,
      error.message ?? "Failed to load posted contribution rows.",
    );
  }

  return parseStaffPostedContributionRows(uniqueIds, data);
}
