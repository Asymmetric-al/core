export type DeferredAction =
  | {
      readonly name: string;
      readonly class: "proves_assignment";
      readonly functions: readonly string[];
    }
  | {
      readonly name: string;
      readonly class: "decided_when_asked";
      readonly reason: string;
    }
  | {
      readonly name: string;
      readonly class: "system";
      readonly reason?: string;
    };

const IMPORT_CHUNK_FUNCTIONS = [
  "tenant_guard.claim_import_chunk",
  "tenant_guard.stage_import_chunk",
  "tenant_guard.apply_import_chunk",
  "tenant_guard.reverse_import_chunk",
];

export const DEFERRED_ACTIONS: readonly DeferredAction[] = [
  {
    name: "workflows/chunk.requested/import_plan",
    class: "proves_assignment",
    functions: [
      "tenant_guard.read_import_plan_job",
      "tenant_guard.read_import_plan_chunk",
      "tenant_guard.read_import_chunk_sources",
      "tenant_guard.open_import_plan",
      "tenant_guard.stage_import_plan_rows",
      "tenant_guard.record_import_plan_rows",
      "tenant_guard.finish_import_plan",
      "tenant_guard.stop_import_plan",
    ],
  },
  {
    name: "workflows/chunk.requested/import_file",
    class: "proves_assignment",
    functions: [
      "tenant_guard.read_import_file_job",
      "tenant_guard.record_import_file_verdict",
      "tenant_guard.finish_import_file_read",
      "tenant_guard.stop_import_file_read",
    ],
  },
  {
    name: "workflows/chunk.requested/import",
    class: "proves_assignment",
    functions: [
      "tenant_guard.read_import_job",
      "tenant_guard.read_import_chunk",
      "tenant_guard.read_import_chunk_sources",
      "tenant_guard.record_import_outcomes",
      "tenant_guard.read_import_unfiled_duplicates",
      "tenant_guard.record_import_duplicates",
    ],
  },
  {
    name: "workflows/chunk.requested/import_review",
    class: "proves_assignment",
    functions: [
      "tenant_guard.read_held_review",
      "tenant_guard.settle_held_review",
    ],
  },
  {
    name: "workflows/chunk.requested/import_reversal",
    class: "proves_assignment",
    functions: [
      "tenant_guard.read_reversal_page",
      "tenant_guard.record_reversal_page",
      "tenant_guard.start_waiting_reversal",
      "tenant_guard.apply_reversal_chunk",
    ],
  },
  {
    name: "import-schedule",
    class: "proves_assignment",
    functions: IMPORT_CHUNK_FUNCTIONS,
  },
  {
    name: "imports/run.requested",
    class: "proves_assignment",
    functions: IMPORT_CHUNK_FUNCTIONS,
  },
  {
    name: "site-publish",
    class: "proves_assignment",
    functions: ["tenant_guard.fulfil_site_publish"],
  },
  {
    name: "membership/invitation.requested",
    class: "decided_when_asked",
    reason:
      "The invitation is written when the person asks. A trigger withdraws the open invitations of a person who stops being an administrator.",
  },
  {
    name: "contributions/receipt-resend.requested",
    class: "decided_when_asked",
    reason:
      "The facts, the file and the receiver of the receipt are fixed when the person asks. A request for a first receipt may name only the gift. Its receipt is sent only while it is still version 1.",
  },
  {
    name: "workflows/chunk.requested/import_reversal_notice",
    class: "decided_when_asked",
    reason:
      "The receiver and the result are fixed when the Import reversal finishes. The job only passes the notice on.",
  },
  {
    name: "workflows/chunk.requested/import_legal_hold",
    class: "decided_when_asked",
    reason:
      "The hold or its release is recorded when the person asks. The job only tells storage which files a hold covers now.",
  },
  {
    name: "workflows/chunk.requested/support_route_resume",
    class: "decided_when_asked",
    reason:
      "The person saves the route for its address, and the save asks for the job. The job only lets mail go that this route settles at that moment. A route that was moved, turned off or deleted decides, not the job.",
  },
  {
    name: "support/mail-release.requested",
    class: "decided_when_asked",
    reason:
      "The address goes live, or its older mail is let in, when the administrator asks. The run delivers only mail that the stored setup admits, and asks the database again about every message.",
  },
  {
    name: "mail-schedule",
    class: "decided_when_asked",
    reason:
      "It sends receipts whose facts, file and receiver are already fixed.",
  },
  {
    name: "money-schedule",
    class: "decided_when_asked",
    reason:
      "Each money operation is decided and reserved before the provider is called.",
  },
  {
    name: "email/inbound-email.process.requested",
    class: "system",
  },
  { name: "workflows/chunk.requested/import_sweep", class: "system" },
  { name: "workflows/smoke.requested", class: "system" },
  { name: "workflow-dispatch-recovery-scan", class: "system" },
  { name: "website-recheck", class: "system" },
  { name: "receipt-file-schedule", class: "system" },
  {
    name: "settlement-schedule",
    class: "system",
    reason:
      "It keeps what the payment provider says about payouts and balance movements, and no person asks for that work, so there is no person whose assignment could be proved.",
  },
  { name: "giving-contract-check", class: "system" },
  { name: "crm-duplicate-scan", class: "system" },
  { name: "crm/duplicate-scan.requested", class: "system" },
  { name: "media-purge", class: "system" },
  { name: "file-cleanup", class: "system" },
  { name: "check-in-cleanup", class: "system" },
  {
    name: "packages/eve-runtime/agent/schedules/operator-notifications",
    class: "system",
  },
  {
    name: "packages/eve-runtime/agent/schedules/engineering-health",
    class: "system",
  },
  {
    name: "packages/eve-runtime/agent/schedules/launch-canary-watchdog",
    class: "system",
  },
];
