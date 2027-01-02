export const JOBS = [
  "database_backup",
  "stored_file_copy",
  "outside_journal_write",
  "restore_rehearsal",
] as const;

export type Job = (typeof JOBS)[number];

export const ROLES = ["responsible", "backup"] as const;

export type Role = (typeof ROLES)[number];

export const RUNBOOK = "docs/ops/operational-alerts.md";

export const CATALOG = {
  gift_not_staged: {
    title: "Money was collected and no gift waits for review",
    action:
      "Do not enter the gift by hand. List the records and follow the runbook.",
  },
  refund_uncertain: {
    title: "The result of a refund is not known",
    action:
      "Do not refund again. Look the refund up at the provider, then settle it in Contributions.",
  },
  provider_uncertain: {
    title: "The result of a request to the payment provider is not known",
    action:
      "Do not repeat the request by hand. Compare it with the provider, then settle it in Contributions.",
  },
  payment_events_stuck: {
    title: "Messages from the payment provider are not processed",
    action: "Check the money schedule in Inngest, then the stopped messages.",
  },
  mail_uncertain: {
    title: "The mail provider may already have sent a message",
    action:
      "Check the delivery record with the provider before deciding whether to send again.",
  },
  jobs_overdue: {
    title: "Background work is long overdue",
    action: "Check that the schedules run in Inngest.",
  },
  jobs_failed: {
    title: "Background work stopped for good",
    action: "List the records, find the cause, then start the work again.",
  },
  publication_failed: {
    title: "A publication began and never finished",
    action:
      "Ask the organization's editor to look at the page and publish it again.",
  },
  journal_unwritten: {
    title: "Decisions wait for their copy outside the database",
    action: "Check the schedule of the outside journal's write.",
  },
  schema_mismatch: {
    title: "The database is not at the migration the release recorded",
    action: "Stop further releases and compare the release run's report.",
  },
  app_mismatch: {
    title: "An application expects a newer database than it has",
    action:
      "Stop further releases. Finish the migration or return to the last good deployment.",
  },
  stored_copy_old: {
    title: "The second copy of stored files is too old",
    action: "Run the check of the copy and read its failures.",
  },
  outside_journal_old: {
    title: "The outside journal is too old",
    action: "Run its write by hand and read the answer.",
  },
  database_backup_failed: {
    title: "The database backup failed or has no recent proof",
    action: "Make a backup now, then repair its schedule.",
  },
  stored_file_copy_failed: {
    title: "The copy of stored files failed or has no recent proof",
    action: "Read the last run's output. Restore files it names as lost.",
  },
  outside_journal_write_failed: {
    title: "The outside journal's write failed or has no recent proof",
    action: "Read the last run's output and run it again.",
  },
  restore_rehearsal_failed: {
    title: "The restore rehearsal failed or has no recent proof",
    action: "Run the rehearsal and repair what it names.",
  },
  alerts_to_responsible: {
    title: "Alerts may not reach the responsible person",
    action:
      "You may be the only one who knows. Tell them, correct the address, then run confirm.",
  },
  alerts_to_backup: {
    title: "Alerts may not reach the backup person",
    action:
      "You may be the only one who knows. Tell them, correct the address, then run confirm.",
  },
} as const;

export type Code = keyof typeof CATALOG;

export const isCode = (value: string): value is Code =>
  Object.hasOwn(CATALOG, value);

export const CODES = Object.keys(CATALOG).filter(isCode);

export type Finding =
  | { state: "clear" }
  | { state: "off" }
  | { state: "unknown" }
  | {
      state: "failing";
      count: number | null;
      organizations: number | null;
      since: string | null;
    };

export type Findings = Map<Code, Finding>;

export const CLEAR: Finding = { state: "clear" };
export const OFF: Finding = { state: "off" };
export const UNKNOWN: Finding = { state: "unknown" };

export const failing = (since: string | null = null): Finding => ({
  state: "failing",
  count: null,
  organizations: null,
  since,
});
