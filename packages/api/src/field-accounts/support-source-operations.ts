import { z } from "zod";

import { provesRollback } from "../shared/command-outcome";
import { missingRow } from "./support-assignment-rows";
import {
  SUPPORT_SOURCES_PER_SAVE,
  supportSourceKindSchema,
} from "./support-source-answer";
import { supportSourceSaveRow, supportSourcesRow } from "./support-source-rows";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../shared/request-session-client";
import type { SupportSourcesAnswer } from "./support-source-answer";

type NotFound = { readonly outcome: "not_permitted_or_not_found" };

type Unavailable = { readonly outcome: "unavailable"; readonly cause: unknown };

export type SupportSourcesResult =
  | { readonly outcome: "found"; readonly page: SupportSourcesAnswer }
  | NotFound
  | Unavailable;

export type SetSupportSourcesResult =
  | Readonly<z.infer<typeof supportSourceSaveRow>>
  | Unavailable
  | { readonly outcome: "unconfirmed"; readonly cause: unknown };

const NOT_FOUND: NotFound = { outcome: "not_permitted_or_not_found" };

const listSchema = z
  .strictObject({
    legalEntityId: z.guid(),
    list: z.enum(["assignment", "uncounted", "all"]),
    supportAssignmentId: z.guid().optional(),
    search: z.string().max(200).optional(),
    afterKind: supportSourceKindSchema.optional(),
    afterId: z.guid().optional(),
  })
  .refine(
    (asked) =>
      (asked.list === "assignment") ===
        (asked.supportAssignmentId !== undefined) &&
      (asked.afterKind === undefined) === (asked.afterId === undefined),
  );

const recordSchema = z.record(z.string(), z.unknown());

const targetSchema = z.strictObject({
  legalEntityId: z.guid(),
  supportAssignmentId: z.guid().nullable(),
});

const saveSchema = z.object({
  sources: z
    .array(
      z.strictObject({
        kind: supportSourceKindSchema,
        id: z.guid().toLowerCase(),
        version: z.number().int().nonnegative(),
      }),
    )
    .min(1)
    .max(SUPPORT_SOURCES_PER_SAVE)
    .refine(
      (sources) => new Set(sources.map(({ id }) => id)).size === sources.length,
    ),
  commandId: z.uuid(),
});

const isRefused = (error: { code: string; hint: string }) =>
  error.code === "42501" && !error.hint;

export function supportSourceOperations(
  context: { readonly tenantId: string; readonly correlationId: string },
  database: Pick<RequestSessionClient, "rpc">,
) {
  return {
    async listSupportSources(input: Json): Promise<SupportSourcesResult> {
      const asked = listSchema.safeParse(input);

      if (!asked.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc("read_field_support_sources", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: asked.data.legalEntityId,
        p_list: asked.data.list,
        p_support_assignment_id: asked.data.supportAssignmentId ?? null,
        p_search: asked.data.search ?? null,
        p_after_kind: asked.data.afterKind ?? null,
        p_after_id: asked.data.afterId ?? null,
      });

      if (error) {
        return isRefused(error)
          ? NOT_FOUND
          : { outcome: "unavailable", cause: error };
      }

      if (missingRow.safeParse(data).success) {
        return NOT_FOUND;
      }

      const page = supportSourcesRow.safeParse(data);

      return page.success
        ? { outcome: "found", page: page.data }
        : { outcome: "unavailable", cause: page.error };
    },

    async setSupportSources(input: Json): Promise<SetSupportSourcesResult> {
      const body = recordSchema.safeParse(input);

      if (!body.success) {
        return { outcome: "invalid" };
      }

      const { sources, commandId, ...rest } = body.data;
      const target = targetSchema.safeParse(rest);

      if (!target.success) {
        return NOT_FOUND;
      }

      const command = saveSchema.safeParse({ sources, commandId });

      if (!command.success) {
        return { outcome: "invalid" };
      }

      const { data, error } = await database.rpc("set_field_support_source", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: target.data.legalEntityId,
        p_support_assignment_id: target.data.supportAssignmentId,
        p_sources: command.data.sources,
        p_command_id: command.data.commandId,
        p_correlation_id: context.correlationId,
      });

      if (error) {
        if (isRefused(error)) {
          return NOT_FOUND;
        }

        return {
          outcome: provesRollback(error.code) ? "unavailable" : "unconfirmed",
          cause: error,
        };
      }

      const answer = supportSourceSaveRow.safeParse(data);

      return answer.success
        ? answer.data
        : { outcome: "unconfirmed", cause: answer.error };
    },
  };
}
