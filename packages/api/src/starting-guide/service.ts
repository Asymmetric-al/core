import { z } from "zod";

import { provesRollback } from "../shared/command-outcome";
import {
  guideContentSchema,
  guideInvitationSchema,
  guideStandingSchema,
} from "./answer";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../shared/request-session-client";
import type {
  GuideChanged,
  GuideInvitation,
  GuideStanding,
  OfferedGuideAnswer,
  StaffGuideAnswer,
} from "./answer";

export interface StartingGuideContext {
  readonly tenantId: string;
  readonly correlationId: string;
}

type StartingGuideDatabase = Pick<RequestSessionClient, "rpc">;

type NotPermitted = { readonly outcome: "not_permitted" };

type Unavailable = { readonly outcome: "unavailable"; readonly cause: unknown };

type Unconfirmed = { readonly outcome: "unconfirmed"; readonly cause: unknown };

type Refused = {
  readonly outcome: "stale" | "semantic_conflict" | "draft_not_ready";
  readonly standing: GuideStanding;
};

export type StaffGuideResult =
  | { readonly outcome: "found"; readonly answer: StaffGuideAnswer }
  | NotPermitted
  | Unavailable;

export type OfferedGuideResult =
  | { readonly outcome: "found"; readonly answer: OfferedGuideAnswer }
  | NotPermitted
  | Unavailable;

export type GuideInvitationResult =
  | { readonly outcome: "found"; readonly answer: GuideInvitation }
  | { readonly outcome: "invalid" }
  | NotPermitted
  | Unavailable;

export type GuideChangeResult =
  | GuideChanged
  | Refused
  | { readonly outcome: "invalid" }
  | NotPermitted
  | Unavailable
  | Unconfirmed;

type DatabaseAnswer = {
  readonly data: Json;
  readonly error: { readonly code: string; readonly hint: string } | null;
};

const NOT_PERMITTED: NotPermitted = { outcome: "not_permitted" };

const saveSchema = z.strictObject({
  draft: guideContentSchema,
  expectedRevision: z.number().int().nonnegative(),
  commandId: z.uuid(),
});

const changeSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("publish"),
    expectedRevision: z.number().int().nonnegative(),
    commandId: z.uuid(),
  }),
  z.strictObject({
    action: z.literal("disable"),
    releaseNumber: z.number().int().positive(),
    commandId: z.uuid(),
  }),
]);

const standingRow = z
  .object({
    revision: z.number(),
    state: z.string(),
    release_number: z.number().nullable(),
    published_at: z.string().nullable(),
    disabled_at: z.string().nullable(),
    draft_saved_at: z.string().nullable(),
    unpublished_changes: z.boolean(),
  })
  .transform((row) => ({
    revision: row.revision,
    state: row.state,
    releaseNumber: row.release_number,
    publishedAt: row.published_at,
    disabledAt: row.disabled_at,
    draftSavedAt: row.draft_saved_at,
    unpublishedChanges: row.unpublished_changes,
  }))
  .pipe(guideStandingSchema);

const draftRow = z.object({ draft: guideContentSchema.nullable() });

const changeRow = z.object({
  outcome: z.enum([
    "applied",
    "exact_replay",
    "stale",
    "semantic_conflict",
    "draft_not_ready",
  ]),
  current: standingRow,
});

const offeredRow = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("offered"), guide: guideContentSchema }),
  z.object({ outcome: z.literal("not_offered") }),
]);

export const isNotPermitted = (error: { code: string; hint: string }) =>
  error.code === "42501" && !error.hint;

function changed({ data, error }: DatabaseAnswer): GuideChangeResult {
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

function invitation({ data, error }: DatabaseAnswer): GuideInvitationResult {
  if (error) {
    return isNotPermitted(error)
      ? NOT_PERMITTED
      : { outcome: "unavailable", cause: error };
  }

  const answer = guideInvitationSchema.safeParse({ hidden: data });

  return answer.success
    ? { outcome: "found", answer: answer.data }
    : { outcome: "unavailable", cause: answer.error };
}

export function createStartingGuideService(
  context: StartingGuideContext,
  database: StartingGuideDatabase,
) {
  return {
    async readForStaff(): Promise<StaffGuideResult> {
      const { data, error } = await database.rpc("read_workspace_guide", {
        p_tenant_id: context.tenantId,
      });

      if (error) {
        return isNotPermitted(error)
          ? NOT_PERMITTED
          : { outcome: "unavailable", cause: error };
      }

      const standing = standingRow.safeParse(data);
      const written = draftRow.safeParse(data);

      if (!standing.success || !written.success) {
        return {
          outcome: "unavailable",
          cause: standing.error ?? written.error,
        };
      }

      return {
        outcome: "found",
        answer: { standing: standing.data, draft: written.data.draft },
      };
    },

    async saveDraft(input: Json): Promise<GuideChangeResult> {
      const command = saveSchema.safeParse(input);

      if (!command.success) {
        return { outcome: "invalid" };
      }

      return changed(
        await database.rpc("save_workspace_guide_draft", {
          p_tenant_id: context.tenantId,
          p_draft: command.data.draft,
          p_expected_revision: command.data.expectedRevision,
          p_command_id: command.data.commandId,
        }),
      );
    },

    async changeOffer(input: Json): Promise<GuideChangeResult> {
      const command = changeSchema.safeParse(input);

      if (!command.success) {
        return { outcome: "invalid" };
      }

      const shared = {
        p_tenant_id: context.tenantId,
        p_command_id: command.data.commandId,
        p_correlation_id: context.correlationId,
      };

      return changed(
        command.data.action === "publish"
          ? await database.rpc("publish_workspace_guide", {
              ...shared,
              p_expected_revision: command.data.expectedRevision,
            })
          : await database.rpc("disable_workspace_guide", {
              ...shared,
              p_release_number: command.data.releaseNumber,
            }),
      );
    },

    async readOffered(): Promise<OfferedGuideResult> {
      const { data, error } = await database.rpc(
        "read_offered_starting_guide",
        { p_tenant_id: context.tenantId },
      );

      if (error) {
        return isNotPermitted(error)
          ? NOT_PERMITTED
          : { outcome: "unavailable", cause: error };
      }

      const row = offeredRow.safeParse(data);

      if (!row.success) {
        return { outcome: "unavailable", cause: row.error };
      }

      return {
        outcome: "found",
        answer:
          row.data.outcome === "offered"
            ? { state: "offered", guide: row.data.guide }
            : { state: "not_offered" },
      };
    },

    async readInvitation(): Promise<GuideInvitationResult> {
      return invitation(
        await database.rpc("starting_guide_invitation_hidden", {
          p_tenant_id: context.tenantId,
        }),
      );
    },

    async setInvitation(input: Json): Promise<GuideInvitationResult> {
      const choice = guideInvitationSchema.safeParse(input);

      if (!choice.success) {
        return { outcome: "invalid" };
      }

      return invitation(
        await database.rpc("set_starting_guide_invitation_hidden", {
          p_tenant_id: context.tenantId,
          p_hidden: choice.data.hidden,
        }),
      );
    },
  };
}
