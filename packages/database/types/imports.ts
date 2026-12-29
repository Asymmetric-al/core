export type ImportWorkerSecurityLevel =
  | "standard"
  | "sensitive"
  | "restricted"
  | "high_risk";

export type ImportFundRestrictionClass = "unrestricted" | "purpose_restricted";

export type ImportDonorType =
  | "individual"
  | "church"
  | "foundation"
  | "organization";

export type ImportGiftLineKind = "worker" | "fund";

export interface ImportGiftLine {
  kind: ImportGiftLineKind;
  target_ref: string;
  amount: string;
}

export interface ImportWorkerFileRow {
  kind: "worker";
  source: string;
  external_id: string;
  legal_name: string;
  alias?: string | null;
  security_level?: ImportWorkerSecurityLevel | null;
  legal_entity_id?: string | null;
}

export interface ImportFundFileRow {
  kind: "fund";
  source: string;
  external_id: string;
  name: string;
  restriction_class: ImportFundRestrictionClass;
  legal_entity_id?: string | null;
}

export interface ImportDonorFileRow {
  kind: "donor";
  source: string;
  external_id: string;
  name: string;
  email?: string | null;
  type?: ImportDonorType | null;
}

export interface ImportGiftFileRow {
  kind: "gift";
  source: string;
  external_id: string;
  donor_ref: string;
  gift_date: string;
  currency: string;
  amount: string;
  is_anonymous: boolean;
  lines: ImportGiftLine[];
}

export type FileRow =
  | ImportWorkerFileRow
  | ImportFundFileRow
  | ImportDonorFileRow
  | ImportGiftFileRow;

export type ImportBatchState =
  | "uploading"
  | "validating"
  | "ready"
  | "rejected"
  | "committing"
  | "committed"
  | "reversing"
  | "reversed"
  | "stopped"
  | "paused";

export type ImportActivePhase = "validate" | "apply" | "reverse";

export type ImportPhase = ImportActivePhase | "purge";

export interface ImportSummaryCounts {
  worker: number;
  fund: number;
  donor: number;
  gift: number;
}

export interface Summary {
  counts: ImportSummaryCounts;
  totals: Record<string, string>;
  created: number;
  unchanged: number;
}

export interface ImportRowDetail {
  field?: string;
  reason?: string;
  value?: string;
  total?: string;
}

export interface ImportRowError {
  row_no: number;
  code: string;
  detail: ImportRowDetail | null;
}

export interface ImportReversal {
  people_archived: number;
  people_kept: number;
  gifts_stay: number | null;
  funds_stay: number | null;
}

export interface ImportAddressConfirmation {
  confirmed_at: string;
  withdrawn_at: string | null;
}

export interface Status {
  batch_id: string;
  state: ImportBatchState;
  phase: ImportPhase | null;
  cursor: number;
  digest: string | null;
  expected: Summary | null;
  actual: Summary | null;
  rejected: number;
  errors: ImportRowError[];
  problem: string | null;
  purge_problem: string | null;
  reverse_until: string | null;
  discard_at: string | null;
  discarded: boolean;
  source: string | null;
  created_at: string | null;
  legal_entities: Record<string, string>;
  reversal: ImportReversal | null;
  addresses: ImportAddressConfirmation | null;
}

export interface ActiveImport {
  batch_id: string | null;
}

export interface Upload {
  batch_id: string;
  object_key: string;
}

export interface SignedUpload {
  batch_id: string;
  signedUrl: string;
}

export interface Claim {
  batch_id: string;
  phase: ImportPhase;
  attempt: number;
  byte_offset: number;
  object_key: string | null;
  cursor: number;
}

export interface Parsed {
  row_no: number;
  raw_hash: string;
  row: FileRow | null;
  code: string | null;
  detail?: ImportRowDetail;
}

export interface PurgeDue {
  batch_id: string;
  tenant_id: string;
  state: ImportBatchState;
  purge_at: string;
  problem: string | null;
}

export interface PurgeReport {
  deletes: boolean;
  total: number;
  due: PurgeDue[];
}

export interface Tick {
  state: ImportBatchState;
  cursor: number;
  problem: string | null;
}

export interface IssueImportUploadArgs {
  p_source: string;
  p_request_id: string;
}

export interface StartImportDryRunArgs {
  p_batch_id: string;
}

export interface ReadImportBatchArgs {
  p_batch_id: string;
  p_after: number;
}

export interface CommitImportArgs {
  p_batch_id: string;
  p_digest: string;
  p_expected: Summary;
  p_reason: string;
}

export interface ReverseImportArgs {
  p_batch_id: string;
  p_action: "stop" | "reverse";
  p_reason: string;
}

export interface ConfirmImportAddressesArgs {
  p_batch_id: string;
  p_action: "confirm" | "withdraw";
  p_reason: string;
}

export interface ResumeImportArgs {
  p_batch_id: string;
  p_phase: ImportActivePhase;
  p_reason: string;
}

export interface ClaimImportChunkArgs {
  p_phase: ImportPhase;
}

export interface StageImportChunkArgs {
  p_batch_id: string;
  p_attempt: number;
  p_offset: number;
  p_next: number;
  p_rows: Parsed[] | [{ problem: "upload_missing" }];
  p_eof: boolean;
}

export interface ApplyImportChunkArgs {
  p_batch_id: string;
  p_attempt: number;
}

export interface ReverseImportChunkArgs {
  p_batch_id: string;
  p_attempt: number;
}

export interface PurgeImportChunkArgs {
  p_batch_id: string;
  p_attempt: number;
  p_problem: string | null;
}

export interface ImportApi {
  read_active_import: () => Promise<ActiveImport>;
  issue_import_upload: (args: IssueImportUploadArgs) => Promise<SignedUpload>;
  start_import_dry_run: (args: StartImportDryRunArgs) => Promise<Status>;
  read_import_batch: (args: ReadImportBatchArgs) => Promise<Status>;
  commit_import: (args: CommitImportArgs) => Promise<Status>;
  reverse_import: (args: ReverseImportArgs) => Promise<Status>;
  resume_import: (args: ResumeImportArgs) => Promise<Status>;
  confirm_import_addresses: (
    args: ConfirmImportAddressesArgs,
  ) => Promise<Status>;
}

export type ImportMethod = keyof ImportApi;

export type ImportPostRequest =
  | { method: "issue_import_upload"; args: IssueImportUploadArgs }
  | { method: "start_import_dry_run"; args: StartImportDryRunArgs }
  | { method: "commit_import"; args: CommitImportArgs }
  | { method: "reverse_import"; args: ReverseImportArgs }
  | { method: "resume_import"; args: ResumeImportArgs }
  | { method: "confirm_import_addresses"; args: ConfirmImportAddressesArgs };
