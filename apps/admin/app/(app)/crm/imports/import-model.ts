import type {
  ImportActivePhase,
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

export type ImportBadgeVariant =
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

export function summaryRowCount(summary: Summary | null): number {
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
    return `In progress: ${status.cursor} people records checked so far.`;
  }

  return null;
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

export function formatImportTotal(
  key: string,
  amount: string,
): {
  entity: string;
  amount: string;
} {
  const [entity = "", currency = ""] = key.split("/");
  const digits = minorDigits(currency.toUpperCase());

  if (digits === null || !/^\d+$/.test(amount)) {
    return { entity, amount: `${amount} ${currency}` };
  }

  const padded = amount.padStart(digits + 1, "0");
  const whole = padded.slice(0, padded.length - digits);
  const fraction = padded.slice(padded.length - digits);
  const decimal = digits > 0 ? `${whole}.${fraction}` : whole;

  return {
    entity,
    amount: new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: currency.toUpperCase(),
    }).format(decimal as `${number}`),
  };
}

export function problemText(code: string): string {
  return code.replaceAll("_", " ");
}
