import { z } from "zod";

import { provesRollback } from "../shared/command-outcome";
import { isNotPermitted } from "../starting-guide/service";
import {
  offeredResourceSchema,
  resourceDraftSchema,
  resourceStandingSchema,
  storedDraftSchema,
} from "./answer";
import { publicLink } from "./link";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../shared/request-session-client";
import type {
  OfferedResourceAnswer,
  OfferedResourcesAnswer,
  ResourceChanged,
  ResourceDraft,
  ResourceStanding,
  StaffResourceAnswer,
  StaffResourcesAnswer,
} from "./answer";

export interface ResourceLibraryContext {
  readonly tenantId: string;
  readonly correlationId: string;
}

export interface ResourceQuery {
  readonly search: string | null;
  readonly after: string | null;
}

export interface OfferedQuery extends ResourceQuery {
  readonly category: string | null;
  readonly limit?: number;
}

type ResourceLibraryDatabase = Pick<RequestSessionClient, "rpc">;

type NotPermitted = { readonly outcome: "not_permitted" };

type Unavailable = { readonly outcome: "unavailable"; readonly cause: unknown };

type Unconfirmed = { readonly outcome: "unconfirmed"; readonly cause: unknown };

type Refused = {
  readonly outcome:
    | "stale"
    | "semantic_conflict"
    | "draft_not_ready"
    | "not_published";
  readonly standing: ResourceStanding;
};

export type ReadResult<Answer> =
  | { readonly outcome: "found"; readonly answer: Answer }
  | NotPermitted
  | Unavailable;

export type ResourceChangeResult =
  | (ResourceChanged & { readonly draft?: ResourceDraft })
  | Refused
  | { readonly outcome: "invalid" }
  | { readonly outcome: "link_not_allowed" }
  | NotPermitted
  | Unavailable
  | Unconfirmed;

type DatabaseAnswer = {
  readonly data: Json;
  readonly error: { readonly code: string; readonly hint: string } | null;
};

const PAGE_SIZE = 25;

const NOT_PERMITTED: NotPermitted = { outcome: "not_permitted" };

const saveSchema = z.strictObject({
  draft: resourceDraftSchema,
  expectedRevision: z.number().int().nonnegative(),
  commandId: z.uuid(),
});

const changeSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("publish"),
    expectedRevision: z.number().int().nonnegative(),
    accessibleConfirmed: z.literal(true),
    sharingConfirmed: z.literal(true),
    commandId: z.uuid(),
  }),
  z.strictObject({
    action: z.literal("withdraw"),
    commandId: z.uuid(),
  }),
]);

const placeSchema = z.object({ title: z.string(), id: z.uuid() });

const nextRow = placeSchema
  .nullable()
  .transform((place) =>
    place
      ? Buffer.from(JSON.stringify(place), "utf-8").toString("base64url")
      : null,
  );

const standingRow = z
  .object({
    revision: z.number(),
    state: z.string(),
    published_at: z.string().nullable(),
    withdrawn_at: z.string().nullable(),
    draft_saved_at: z.string().nullable(),
    unpublished_changes: z.boolean(),
  })
  .transform((row) => ({
    revision: row.revision,
    state: row.state,
    publishedAt: row.published_at,
    withdrawnAt: row.withdrawn_at,
    draftSavedAt: row.draft_saved_at,
    unpublishedChanges: row.unpublished_changes,
  }))
  .pipe(resourceStandingSchema);

const staffRow = z
  .looseObject({ draft: storedDraftSchema.nullable() })
  .transform(({ draft, ...standing }) => ({ draft, standing }))
  .pipe(
    z.object({ draft: resourceDraftSchema.nullable(), standing: standingRow }),
  );

const staffListRow = z.object({
  resources: z.array(
    z.object({ id: z.uuid(), title: z.string(), standing: standingRow }),
  ),
  total: z.number(),
  next: nextRow,
});

const changeRow = z.object({
  outcome: z.enum([
    "applied",
    "exact_replay",
    "stale",
    "semantic_conflict",
    "draft_not_ready",
    "not_published",
  ]),
  current: standingRow,
});

const offeredListRow = z.object({
  offered: z.boolean(),
  resources: z.array(offeredResourceSchema),
  categories: z.array(z.string()),
  total: z.number(),
  next: nextRow,
});

const offeredRow = z
  .discriminatedUnion("outcome", [
    z.object({
      outcome: z.literal("offered"),
      resource: offeredResourceSchema,
    }),
    z.object({ outcome: z.literal("not_available") }),
  ])
  .transform((row): OfferedResourceAnswer =>
    row.outcome === "offered"
      ? { state: "offered", resource: row.resource }
      : { state: "not_available" },
  );

function placeAfter(after: string | null) {
  try {
    const place = placeSchema.safeParse(
      JSON.parse(Buffer.from(after ?? "", "base64url").toString("utf-8")),
    );

    return place.success ? place.data : null;
  } catch {
    return null;
  }
}

const pageArguments = ({ search, after }: ResourceQuery) => {
  const place = placeAfter(after);

  return {
    p_search: search?.replaceAll("\0", "") || null,
    p_after_title: place?.title ?? null,
    p_after_id: place?.id ?? null,
  };
};

function found<Answer>(
  { data, error }: DatabaseAnswer,
  schema: z.ZodType<Answer>,
): ReadResult<Answer> {
  if (error) {
    return isNotPermitted(error)
      ? NOT_PERMITTED
      : { outcome: "unavailable", cause: error };
  }

  const row = schema.safeParse(data);

  return row.success
    ? { outcome: "found", answer: row.data }
    : { outcome: "unavailable", cause: row.error };
}

function changed({ data, error }: DatabaseAnswer): ResourceChangeResult {
  if (error) {
    if (isNotPermitted(error)) {
      return NOT_PERMITTED;
    }

    return provesRollback(error.code)
      ? { outcome: "unavailable", cause: error }
      : { outcome: "unconfirmed", cause: error };
  }

  const row = changeRow.safeParse(data);

  return row.success
    ? { outcome: row.data.outcome, standing: row.data.current }
    : { outcome: "unconfirmed", cause: row.error };
}

export function createResourceLibraryService(
  context: ResourceLibraryContext,
  database: ResourceLibraryDatabase,
) {
  return {
    async listForStaff(
      query: ResourceQuery,
    ): Promise<ReadResult<StaffResourcesAnswer>> {
      return found(
        await database.rpc("read_workspace_resources", {
          p_tenant_id: context.tenantId,
          ...pageArguments(query),
          p_limit: PAGE_SIZE,
        }),
        staffListRow,
      );
    },

    async readForStaff(
      resourceId: string,
    ): Promise<ReadResult<StaffResourceAnswer>> {
      return found(
        await database.rpc("read_workspace_resource", {
          p_tenant_id: context.tenantId,
          p_resource_id: resourceId,
        }),
        staffRow,
      );
    },

    async saveDraft(
      resourceId: string,
      input: Json,
    ): Promise<ResourceChangeResult> {
      const command = saveSchema.safeParse(input);

      if (!command.success) {
        return { outcome: "invalid" };
      }

      const { draft: typed, expectedRevision, commandId } = command.data;
      const link = typed.link.trim() ? publicLink(typed.link) : "";

      if (link === null) {
        return { outcome: "link_not_allowed" };
      }

      const draft = resourceDraftSchema.safeParse({ ...typed, link });

      if (!draft.success) {
        return { outcome: "invalid" };
      }

      const result = changed(
        await database.rpc("save_workspace_resource_draft", {
          p_tenant_id: context.tenantId,
          p_resource_id: resourceId,
          p_draft: draft.data,
          p_expected_revision: expectedRevision,
          p_command_id: commandId,
        }),
      );

      return result.outcome === "applied" || result.outcome === "exact_replay"
        ? { ...result, draft: draft.data }
        : result;
    },

    async changeOffer(
      resourceId: string,
      input: Json,
    ): Promise<ResourceChangeResult> {
      const command = changeSchema.safeParse(input);

      if (!command.success) {
        return { outcome: "invalid" };
      }

      const shared = {
        p_tenant_id: context.tenantId,
        p_resource_id: resourceId,
        p_command_id: command.data.commandId,
        p_correlation_id: context.correlationId,
      };

      return changed(
        command.data.action === "publish"
          ? await database.rpc("publish_workspace_resource", {
              ...shared,
              p_expected_revision: command.data.expectedRevision,
              p_accessible_confirmed: command.data.accessibleConfirmed,
              p_sharing_confirmed: command.data.sharingConfirmed,
            })
          : await database.rpc("withdraw_workspace_resource", shared),
      );
    },

    async findOffered({
      category,
      limit = PAGE_SIZE,
      ...query
    }: OfferedQuery): Promise<ReadResult<OfferedResourcesAnswer>> {
      return found(
        await database.rpc("read_offered_resources", {
          p_tenant_id: context.tenantId,
          ...pageArguments(query),
          p_category: category?.replaceAll("\0", "") || null,
          p_limit: limit,
        }),
        offeredListRow,
      );
    },

    async openOffered(
      resourceId: string,
    ): Promise<ReadResult<OfferedResourceAnswer>> {
      return found(
        await database.rpc("read_offered_resource", {
          p_tenant_id: context.tenantId,
          p_resource_id: resourceId,
        }),
        offeredRow,
      );
    },
  };
}
