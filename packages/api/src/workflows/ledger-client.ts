import type {
  Database,
  Tables,
  TablesInsert,
  TablesUpdate,
} from "@asym/database/types";
import type { PostgrestSingleResponse } from "@supabase/supabase-js";

type Functions = Database["public"]["Functions"];

type ResponseFor<Data> = {
  data: Data | null;
  error: { message: string; code?: string } | null;
  count?: number | null;
};

type Query<Data> = PromiseLike<ResponseFor<Data>>;

type Command<Name extends keyof Functions> = (
  name: Name,
  args: Functions[Name]["Args"],
) =>
  | ResponseFor<Functions[Name]["Returns"]>
  | Query<Functions[Name]["Returns"]>;

export interface WorkflowClaimsClient {
  rpc: Command<"acquire_workflow_work_claim"> &
    Command<"release_workflow_work_claim">;
}

export interface ChunkClaimClient {
  rpc: Command<"claim_workflow_chunk">;
}

export interface ChunkLeaseClient {
  rpc: Command<"claim_workflow_chunk"> &
    Command<"pause_workflow_chunk"> &
    Command<"renew_workflow_chunk"> &
    Command<"complete_workflow_chunk">;
}

type Ledger = "workflow_dispatch_requests";

type Messages = "email_inbound_messages";

type LedgerRow = Omit<Tables<Ledger>, "lease_expires_at" | "max_attempts">;

type HistoryRow = Pick<
  LedgerRow,
  "id" | "idempotency_key" | "status" | "dispatch_attempts" | "created_at"
>;

interface Ordered<Row, Column extends string> extends Query<Row[]> {
  order: (
    column: Column,
    options: { ascending: boolean },
  ) => Ordered<Row, Column>;
  limit: (count: number) => Query<Row[]>;
}

interface LedgerRead<Row> {
  eq: (
    column:
      | "id"
      | "tenant_id"
      | "idempotency_key"
      | "workflow_name"
      | "subject_id"
      | "subject_type"
      | "status"
      | "tenants.status",
    value: string,
  ) => LedgerRead<Row>;
  in: (
    column:
      | "status"
      | "subject_id"
      | "subject_type"
      | "tenant_id"
      | "idempotency_key",
    values: string[],
  ) => LedgerRead<Row>;
  lte: (
    column: "next_attempt_at" | "lease_expires_at",
    value: string,
  ) => LedgerRead<Row>;
  neq: (column: "workflow_name", value: string) => LedgerRead<Row>;
  order: (
    column: "next_attempt_at" | "created_at" | "lease_expires_at",
    options: { ascending: boolean },
  ) => Ordered<Row, "id">;
  single: () => Query<Row>;
  maybeSingle: () => Query<Row>;
}

interface LedgerWrite extends Query<null> {
  eq: ((
    column: "id" | "tenant_id" | "status" | "next_attempt_at",
    value: string,
  ) => LedgerWrite) &
    ((column: "dispatch_attempts", value: number) => LedgerWrite);
  in: (column: "id" | "status", values: string[]) => LedgerWrite;
  select: (() => { maybeSingle: () => Query<LedgerRow> }) &
    ((column: "id") => { maybeSingle: () => Query<Pick<LedgerRow, "id">> });
}

interface LedgerTable {
  select: ((
    columns: "*" | "*, tenants!inner(status)",
  ) => LedgerRead<LedgerRow>) &
    ((
      columns: "id, idempotency_key, status, dispatch_attempts, created_at",
    ) => LedgerRead<HistoryRow>);
  upsert: (
    input: TablesInsert<Ledger>,
    options: {
      onConflict: "tenant_id,idempotency_key";
      ignoreDuplicates: true;
    },
  ) => { select: () => { maybeSingle: () => Query<LedgerRow> } };
  update: (
    fields: TablesUpdate<Ledger>,
    options?: { count: "exact" },
  ) => LedgerWrite;
}

type InboxLink = Pick<Tables<Messages>, "initial_dispatch_request_id">;

interface Lookup<Row> {
  eq: (column: "id" | "tenant_id", value: string) => Lookup<Row>;
  maybeSingle: () => Query<Row>;
}

interface LinkWrite {
  eq: (column: "id" | "tenant_id", value: string) => LinkWrite;
  is: (
    column: "initial_dispatch_request_id",
    value: null,
  ) => {
    select: (column: "id") => Query<Pick<Tables<Messages>, "id">[]>;
  };
}

type ScanRows<
  Table extends "tenant_email_settings" | Messages,
  Column extends keyof Tables<Table>,
> = {
  [Key in Column]: NonNullable<Tables<Table>[Key]>;
};

type ActiveInbox<Row, Column extends string> = {
  eq: (column: "tenants.status", value: "active") => Ordered<Row, Column>;
};

interface InboxScan {
  is: (
    column: "initial_dispatch_request_id",
    value: null,
  ) => {
    not: (
      column: "tenant_id",
      operator: "is",
      value: null,
    ) => ActiveInbox<
      ScanRows<Messages, "id" | "tenant_id" | "resend_email_id">,
      "created_at" | "id"
    >;
  };
}

type RetryingEmail = ScanRows<
  Messages,
  "id" | "tenant_id" | "attachment_retrieval_attempts"
>;

interface RetryPage extends Query<RetryingEmail[]> {
  gt: (column: "id", value: string) => RetryPage;
}

interface RetryScan {
  eq: (
    column: "attachment_retrieval_status",
    value: "retrying",
  ) => {
    order: (column: "id") => { limit: (count: number) => RetryPage };
  };
}

interface SettingsScan {
  eq: ((column: "last_error", value: string) => SettingsScan) &
    ((column: "is_connected", value: true) => SettingsScan);
  not: (
    column: "connection_verified_at",
    operator: "is",
    value: null,
  ) => {
    not: (
      column: "resend_api_key_encrypted",
      operator: "is",
      value: null,
    ) => ActiveInbox<
      ScanRows<
        "tenant_email_settings",
        | "id"
        | "tenant_id"
        | "connection_verified_at"
        | "resend_api_key_encrypted"
      >,
      "updated_at"
    >;
  };
}

interface LedgerTables {
  workflow_dispatch_requests: LedgerTable;
  tenants: {
    select: (column: "status") => {
      eq: (
        column: "id",
        value: string,
      ) => { maybeSingle: () => Query<Pick<Tables<"tenants">, "status">> };
    };
  };
  email_inbound_messages: {
    select: ((column: "initial_dispatch_request_id") => Lookup<InboxLink>) &
      ((
        columns: "id, tenant_id, resend_email_id, tenants!inner(status)",
      ) => InboxScan) &
      ((columns: "id, tenant_id, attachment_retrieval_attempts") => RetryScan);
    update: (fields: InboxLink) => LinkWrite;
  };
}

export interface RecoveryTables extends LedgerTables {
  tenant_email_settings: {
    select: (
      columns: "id, tenant_id, connection_verified_at, resend_api_key_encrypted, tenants!inner(status)",
    ) => SettingsScan;
  };
}

export interface InboundStoreClient {
  rpc: (
    name: "mail_inbound_store",
    args: Functions["mail_inbound_store"]["Args"],
  ) => PromiseLike<
    PostgrestSingleResponse<Functions["mail_inbound_store"]["Returns"]>
  >;
}

export interface WorkflowReader<Table extends keyof RecoveryTables> {
  from: <Name extends Table>(table: Name) => RecoveryTables[Name];
}

export interface WorkflowLedgerClient extends WorkflowReader<
  keyof LedgerTables
> {
  rpc: WorkflowClaimsClient["rpc"] &
    Command<"record_workflow_dispatch_outcome">;
}

export interface WaitingImportClient extends WorkflowLedgerClient {
  rpc: WorkflowLedgerClient["rpc"] &
    Command<"list_given_up_import_starts"> &
    Command<"request_waiting_import">;
}

export interface HeldRowExpiryClient {
  rpc: Command<"expire_held_import_rows">;
}

export interface ChunkRecoveryClient extends WorkflowLedgerClient {
  rpc: WorkflowLedgerClient["rpc"] & ChunkClaimClient["rpc"];
}

export interface InboundReplyClient extends WorkflowLedgerClient {
  rpc: WorkflowLedgerClient["rpc"] & InboundStoreClient["rpc"];
}

export interface WorkflowRecoveryClient extends InboundReplyClient {
  from: WorkflowReader<keyof RecoveryTables>["from"];
  rpc: InboundReplyClient["rpc"] &
    Command<"mark_tenant_email_settings_inbound_proven"> &
    Command<"inbound_email_record_attachments">;
}
