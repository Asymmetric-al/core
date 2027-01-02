import { z } from "zod";

import {
  entryPostedRow,
  entryRefusedRow,
  namedPreviewRow,
} from "./entries-rows";
import { askedNamedEntrySchema, namedArgument } from "./named-entries-answer";
import { namedChoicesRow, noChoicesRow } from "./named-entries-rows";
import {
  NOT_FOUND,
  changeOf,
  commandOf,
  failureOf,
  readOf,
  scopeSchema,
} from "./service-answers";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { EntryPosted, EntryRefusal } from "./entries-answer";
import type { NamedChoices, NamedPreview } from "./named-entries-answer";
import type { AccountingContext } from "./service";
import type { ChangeResult, FoundResult } from "./service-answers";

const choicesScopeSchema = scopeSchema.extend({
  entryId: z.guid().optional(),
  afterGiftId: z.guid().optional(),
});

const previewCommandSchema = z.object({ act: askedNamedEntrySchema });

const postCommandSchema = previewCommandSchema.extend({
  previewSha256: z.string().regex(/^[0-9a-f]{64}$/u),
  commandId: z.guid(),
});

export type NamedPreviewResult =
  | FoundResult<NamedPreview>
  | { readonly outcome: "invalid" };

export function createNamedEntriesService(
  context: AccountingContext,
  database: Pick<RequestSessionClient, "rpc">,
) {
  return {
    async getChoices(input: Json): Promise<FoundResult<NamedChoices>> {
      const scope = choicesScopeSchema.safeParse(input);

      if (!scope.success) {
        return NOT_FOUND;
      }

      const answer = await database.rpc("read_named_entry_choices", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: scope.data.legalEntityId ?? null,
        p_entry_id: scope.data.entryId ?? null,
        p_after_gift_id: scope.data.afterGiftId ?? null,
      });

      return noChoicesRow.safeParse(answer.data).success
        ? NOT_FOUND
        : readOf(answer, namedChoicesRow);
    },

    async previewNamedEntry(input: Json): Promise<NamedPreviewResult> {
      const asked = commandOf(
        previewCommandSchema,
        Object.keys(previewCommandSchema.shape),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      return readOf(
        await database.rpc("preview_named_entry", {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: asked.entity,
          p_act: namedArgument(asked.command.act),
        }),
        namedPreviewRow,
      );
    },

    async postNamedEntry(
      input: Json,
    ): Promise<ChangeResult<EntryPosted, EntryRefusal>> {
      const asked = commandOf(
        postCommandSchema,
        Object.keys(postCommandSchema.shape),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const { command } = asked;

      const { data, error } = await database.rpc("post_named_entry", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: asked.entity,
        p_act: namedArgument(command.act),
        p_preview_sha256: command.previewSha256,
        p_command_id: command.commandId,
        p_correlation_id: context.correlationId,
      });

      return error
        ? failureOf(error)
        : changeOf(data, entryRefusedRow, entryPostedRow);
    },
  };
}
