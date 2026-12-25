import { z } from "zod";

import { mapCrmNoteRow } from "./model";
import type { CrmNoteRecord } from "./model";
import { encodeCrmNoteCursor } from "./query";
import type { AdminCrmNotesParams } from "./query";
import { assertCrmTenantAccess } from "../../../crm/auth/access";
import { ApiHttpError } from "../../../shared/api-http-error";

import type { ActorContext } from "../../../crm/types";
import { rpcArgs } from "@asym/database/types";
import type {
  AdminCrmNoteCreateResponse,
  AdminCrmNotesListResponse,
  Json,
} from "@asym/database/types";
import type { RequestSessionClient } from "../../../shared/request-session-client";

export type NotesClient =
  | RequestSessionClient
  | {
      rpc: (
        fn: "crm_notes_page",
        args: NotesPageArgs,
      ) => PromiseLike<{
        data: Json;
        error: { message?: string; code?: string } | null;
      }>;
    };

type NotesPageArgs = {
  p_tenant_id: string;
  p_search: string | null;
  p_sort: string;
  p_descending: boolean;
  p_offset: number;
  p_limit: number;
};

export type NoteCommandClient =
  | RequestSessionClient
  | {
      rpc: (
        fn: "create_crm_note",
        args: CreateCrmNoteCommandArgs,
      ) => PromiseLike<{
        data: Json;
        error: { message?: string; code?: string; hint?: string } | null;
      }>;
    };

export type CreateCrmNoteCommandArgs = {
  p_tenant_id: string;
  p_idempotency_key: string;
  p_title: string;
  p_body: string;
  p_visibility: "standard" | "restricted";
  p_linked_record_id: string | null;
  p_linked_record_type:
    | "donor_profile"
    | "missionary_profile"
    | "organization"
    | null;
  p_linked_record_label: string | null;
  p_request_id: string | null;
};

export interface ListMissionControlCrmNotesOptions {
  actor: ActorContext;
  params: AdminCrmNotesParams;
  supabase: NotesClient;
}

export interface CreateMissionControlCrmNoteInput {
  title: string;
  body: string;
  linkedRecordId?: string | null;
  linkedRecordType?:
    | "donor_profile"
    | "missionary_profile"
    | "organization"
    | null;
  linkedRecordLabel?: string | null;
  visibility?: "standard" | "restricted";
}

export interface CreateMissionControlCrmNoteOptions {
  actor: ActorContext;
  supabase: NoteCommandClient;
  input: CreateMissionControlCrmNoteInput;
  idempotencyKey: string;
  requestId?: string | null;
}

const ROLLBACK_CONTRACT = {
  existingCrmPath: "/crm",
} as const;

const COMMAND_REFUSALS = new Map<string, readonly [number, string]>([
  ["22023", [400, "The CRM note is not valid."]],
  [
    "23505",
    [409, "This submission key was already used for another CRM note."],
  ],
]);

function commandRefusal(error: {
  message?: string;
  code?: string;
  hint?: string;
}): Error {
  if (error.hint === "linked_record_not_found") {
    return new ApiHttpError(
      400,
      "The note was not saved because its linked record was not found. Reload the page and try again.",
    );
  }

  if (error.code === "42501") {
    return new ApiHttpError(
      403,
      /tenant-administrator flag/i.test(error.message ?? "")
        ? "Restricted CRM notes require the tenant-administrator flag."
        : "Forbidden: this assignment cannot create CRM notes.",
    );
  }

  const refusal = error.code ? COMMAND_REFUSALS.get(error.code) : undefined;

  if (refusal) {
    return new ApiHttpError(refusal[0], refusal[1]);
  }

  return new Error(error.message ?? "Failed to save CRM note.");
}

const crmNoteRowSchema = z.object({
  id: z.string().trim().min(1),
  tenant_id: z.string().trim().min(1),
  title: z.string().trim().min(1),
  body: z.string().nullable().optional(),
  author_name: z.string().nullable().optional(),
  created_at: z.string().nullable().optional(),
  updated_at: z.string().nullable().optional(),
  linked_record_id: z.string().nullable().optional(),
  linked_record_label: z.string().nullable().optional(),
  linked_record_type: z.string().nullable().optional(),
  visibility: z.string().nullable().optional(),
});

const createCrmNoteReplySchema = z.object({
  commandLogId: z.string().min(1),
  duplicate: z.boolean(),
  note: crmNoteRowSchema,
});

const crmNotesPageSchema = z.object({
  totalCount: z.number().int().nonnegative(),
  rows: z.array(crmNoteRowSchema),
});

interface CreateCrmNoteCommandResult {
  note: CrmNoteRecord;
  commandLogId: string;
  duplicate: boolean;
}

interface CrmNotesPageResult {
  totalCount: number;
  rows: CrmNoteRecord[];
}

function readCommandResult(data: Json): CreateCrmNoteCommandResult {
  const parsed = createCrmNoteReplySchema.safeParse(data);

  if (!parsed.success) {
    throw new ApiHttpError(500, "Failed to save CRM note.");
  }

  return {
    commandLogId: parsed.data.commandLogId,
    duplicate: parsed.data.duplicate,
    note: parsed.data.note,
  };
}

async function loadNotesPage(
  supabase: NotesClient,
  args: NotesPageArgs,
): Promise<CrmNotesPageResult> {
  const { data, error } = await ("from" in supabase
    ? supabase.rpc("crm_notes_page", rpcArgs("crm_notes_page", args))
    : supabase.rpc("crm_notes_page", args));

  if (error) {
    throw new Error(error.message ?? "Failed to load CRM notes.");
  }

  const parsed = crmNotesPageSchema.safeParse(data);

  if (!parsed.success) {
    throw new ApiHttpError(500, "Failed to load CRM notes.");
  }

  return { totalCount: parsed.data.totalCount, rows: parsed.data.rows };
}

export async function listMissionControlCrmNotes(
  options: ListMissionControlCrmNotesOptions,
): Promise<AdminCrmNotesListResponse> {
  assertCrmTenantAccess(options.actor);

  const offset = options.params.cursor?.offset ?? 0;

  const page = await loadNotesPage(options.supabase, {
    p_tenant_id: options.actor.tenantId,
    p_search: options.params.search,
    p_sort: options.params.sort.field,
    p_descending: options.params.sort.direction !== "asc",
    p_offset: offset,
    p_limit: options.params.limit,
  });

  const pageRows = page.rows.map((record) => {
    const row = mapCrmNoteRow(record);

    if (!row) {
      throw new ApiHttpError(500, "Failed to load CRM notes.");
    }

    return row;
  });

  const nextOffset = offset + page.rows.length;
  const hasMore = nextOffset < page.totalCount;

  return {
    configured: true,
    filters: {
      search: options.params.search,
    },
    hasMore,
    limit: options.params.limit,
    missing: [],
    mode: "local",
    nextCursor: hasMore ? encodeCrmNoteCursor({ offset: nextOffset }) : null,
    rollback: ROLLBACK_CONTRACT,
    rows: pageRows,
    sort: options.params.sort,
    totalCount: page.totalCount,
  };
}

export async function createMissionControlCrmNote(
  options: CreateMissionControlCrmNoteOptions,
): Promise<AdminCrmNoteCreateResponse> {
  assertCrmTenantAccess(options.actor);

  const title = options.input.title.trim();
  const body = options.input.body.trim();
  const visibility = options.input.visibility ?? "standard";
  const linkedRecordId = options.input.linkedRecordId?.trim() || null;
  const linkedRecordType = options.input.linkedRecordType ?? null;
  const linkedRecordLabel = options.input.linkedRecordLabel?.trim() || null;

  if (!title || !body) {
    throw new ApiHttpError(400, "Note title and body are required.");
  }

  const createArgs: CreateCrmNoteCommandArgs = {
    p_body: body,
    p_idempotency_key: options.idempotencyKey,
    p_linked_record_id: linkedRecordId,
    p_linked_record_label: linkedRecordLabel,
    p_linked_record_type: linkedRecordType,
    p_request_id: options.requestId ?? null,
    p_tenant_id: options.actor.tenantId,
    p_title: title,
    p_visibility: visibility,
  };

  const { data, error } = await ("from" in options.supabase
    ? options.supabase.rpc(
        "create_crm_note",
        rpcArgs("create_crm_note", createArgs),
      )
    : options.supabase.rpc("create_crm_note", createArgs));

  if (error) {
    throw commandRefusal(error);
  }

  const result = readCommandResult(data);
  const note = mapCrmNoteRow(result.note);

  if (!note) {
    throw new ApiHttpError(500, "Failed to save CRM note.");
  }

  return {
    commandLogId: result.commandLogId,
    duplicate: result.duplicate,
    note,
    rollback: ROLLBACK_CONTRACT,
  };
}
