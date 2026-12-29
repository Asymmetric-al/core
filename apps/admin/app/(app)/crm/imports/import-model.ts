import type {
  ImportActivePhase,
  ImportApi,
  ImportBatchState,
  ImportSummaryCounts,
  Status,
  Summary,
} from "@asym/database/types";

export const IMPORT_CAPABILITY = "imports.commit";

export const IMPORT_SOURCE_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;

export const IMPORT_STATE_LABELS: Record<ImportBatchState, string> = {
  uploading: "Waiting for the file",
  validating: "Checking the file",
  ready: "Ready to import",
  rejected: "File rejected",
  committing: "Importing",
  committed: "Imported",
  reversing: "Reversing",
  reversed: "Reversed",
  stopped: "Stopped",
  paused: "Paused",
};

type ImportBadgeVariant =
  | "secondary"
  | "info"
  | "success"
  | "warning"
  | "destructive-subtle";

export const IMPORT_STATE_BADGES: Record<ImportBatchState, ImportBadgeVariant> =
  {
    uploading: "secondary",
    validating: "info",
    ready: "success",
    rejected: "destructive-subtle",
    committing: "info",
    committed: "success",
    reversing: "info",
    reversed: "secondary",
    stopped: "secondary",
    paused: "warning",
  };

export const IMPORT_KIND_ROWS: {
  kind: keyof ImportSummaryCounts;
  label: string;
}[] = [
  { kind: "worker", label: "Workers" },
  { kind: "fund", label: "Funds" },
  { kind: "donor", label: "Donors" },
  { kind: "gift", label: "Gifts" },
];

const ACTIVE_PHASES: readonly ImportActivePhase[] = [
  "validate",
  "apply",
  "reverse",
];

function summaryRowCount(summary: Summary | null): number {
  if (!summary) {
    return 0;
  }

  const { worker, fund, donor, gift } = summary.counts;

  return worker + fund + donor + gift;
}

export function importProgressText(status: Status): string | null {
  if (status.state === "validating") {
    return `In progress: ${status.cursor} rows checked so far.`;
  }

  if (status.state === "committing") {
    return `In progress: ${status.cursor} of ${summaryRowCount(status.expected)} rows imported.`;
  }

  if (status.state === "reversing") {
    return status.reversal
      ? `In progress: ${status.reversal.people_archived} people archived and ${status.reversal.people_kept} kept so far.`
      : "In progress: the reversal has started.";
  }

  return null;
}

export function formatImportDay(value: string): string {
  return new Date(value).toLocaleDateString("en-US", { dateStyle: "long" });
}

export function canCommit(status: Status): boolean {
  return (
    status.state === "ready" &&
    status.rejected === 0 &&
    status.digest !== null &&
    status.expected !== null
  );
}

export function canReverse(status: Status, now: number): boolean {
  if (status.state !== "committed" || status.reverse_until === null) {
    return false;
  }

  const until = Date.parse(status.reverse_until);

  return Number.isFinite(until) && now < until;
}

export function canConfirmAddresses(status: Status): boolean {
  return (
    (status.expected?.counts.donor ?? 0) > 0 &&
    (status.state === "committed" ||
      (status.phase === "apply" &&
        (status.state === "committing" || status.state === "paused")))
  );
}

export function importNotFound(status: number | undefined): boolean {
  return status === 403 || status === 404;
}

export interface PendingImportStart {
  source: string;
  file: File;
  requestId: string;
  batchId: string | null;
  uploadFailed?: boolean;
}

export function pendingImportStart(
  current: PendingImportStart | null,
  source: string,
  file: File,
  newId: () => string,
): PendingImportStart {
  if (
    current?.file === file &&
    current.source === source &&
    !current.uploadFailed
  ) {
    return current;
  }

  return { source, file, requestId: newId(), batchId: null };
}

export async function startImportCheck(
  api: Pick<
    ImportApi,
    "issue_import_upload" | "start_import_dry_run" | "read_import_batch"
  >,
  put: (signedUrl: string, file: Blob) => Promise<void>,
  pending: PendingImportStart,
): Promise<Status> {
  if (pending.batchId === null) {
    const upload = await api.issue_import_upload({
      p_source: pending.source,
      p_request_id: pending.requestId,
    });

    try {
      await put(upload.signedUrl, pending.file);
    } catch (error) {
      pending.uploadFailed = true;
      throw error;
    }

    pending.batchId = upload.batch_id;
  } else {
    const batch = await api.read_import_batch({
      p_batch_id: pending.batchId,
      p_after: 0,
    });

    if (batch.state !== "uploading") {
      return batch;
    }
  }

  return await api.start_import_dry_run({ p_batch_id: pending.batchId });
}

export function canStop(status: Status): boolean {
  return status.state === "paused" && status.phase === "apply";
}

export function resumablePhase(status: Status): ImportActivePhase | null {
  if (status.state !== "paused") {
    return null;
  }

  return ACTIVE_PHASES.find((phase) => phase === status.phase) ?? null;
}

function minorDigits(currency: string): number | null {
  try {
    return (
      new Intl.NumberFormat("en-US", {
        style: "currency",
        currency,
      }).resolvedOptions().maximumFractionDigits ?? 2
    );
  } catch {
    return null;
  }
}

function isImportDecimal(value: string): value is Intl.StringNumericLiteral {
  return /^\d+(?:\.\d+)?$/.test(value);
}

export function formatImportTotal(key: string, amount: string) {
  const [entity = "", currency = ""] = key.split("/");
  const digits = minorDigits(currency.toUpperCase());

  if (digits === null || !/^\d+$/.test(amount)) {
    return { entity, amount: `${amount} ${currency}` };
  }

  const padded = amount.padStart(digits + 1, "0");
  const whole = padded.slice(0, padded.length - digits);
  const fraction = padded.slice(padded.length - digits);
  const decimal = digits > 0 ? `${whole}.${fraction}` : whole;

  if (!isImportDecimal(decimal)) {
    return { entity, amount: `${amount} ${currency}` };
  }

  return {
    entity,
    amount: new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: currency.toUpperCase(),
    }).format(decimal),
  };
}

export function importEntityLabel(
  entities: Status["legal_entities"],
  entity: string,
) {
  const name = entities[entity] ?? null;
  const namesakes = Object.values(entities).filter((other) => other === name);

  return {
    name,
    shortId: namesakes.length === 1 ? null : entity.slice(0, 8),
  };
}

export function reversalRows({ reversal }: Status) {
  return [
    { label: "People archived", records: reversal?.people_archived },
    { label: "People kept", records: reversal?.people_kept },
    { label: "Gifts that stay", records: reversal?.gifts_stay },
    { label: "Funds that stay", records: reversal?.funds_stay },
  ].flatMap(({ label, records }) =>
    records === null || records === undefined ? [] : [{ label, records }],
  );
}

export function importProblemMessage(status: Status): string | null {
  if (status.problem === "upload_missing") {
    return "We could not find the uploaded file. Start a new import and upload the file again.";
  }

  if (status.problem === "row_too_large_remaining_rows_unchecked") {
    return "A row exceeded the read limit. Later rows were not checked. Shorten the row and start a new import.";
  }

  if (status.problem === "gift_total_overflow") {
    if (status.state === "rejected") {
      return "These gifts would put a donor’s total or a monthly giving total over the limit. Nothing was posted. Check the amounts and existing gifts, then check the file again.";
    }

    if (status.state === "paused" && status.phase === "apply") {
      return "Giving totals changed after the file check. Posting more gifts would exceed the limit. Any gifts already posted stay on record. Review existing gifts before you resume or stop this import.";
    }
  }

  return null;
}

export function problemText(code: string): string {
  return code.replaceAll("_", " ");
}
