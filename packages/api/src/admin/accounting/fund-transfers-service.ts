import { z } from "zod";

import {
  entryPostedRow,
  entryPreviewRow,
  entryRefusedRow,
} from "./entries-rows";
import { askedTransferSchema, transferArgument } from "./fund-transfers-answer";
import { changeOf, commandOf, failureOf, readOf } from "./service-answers";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { EntryPosted, EntryPreview, EntryRefusal } from "./entries-answer";
import type { AccountingContext } from "./service";
import type { ChangeResult, FoundResult } from "./service-answers";

const previewCommandSchema = z.object({ transfer: askedTransferSchema });

const transferCommandSchema = previewCommandSchema.extend({
  previewSha256: z.string().regex(/^[0-9a-f]{64}$/u),
  commandId: z.guid(),
});

export type TransferPreviewResult =
  | FoundResult<EntryPreview>
  | { readonly outcome: "invalid" };

export function createFundTransfersService(
  context: AccountingContext,
  database: Pick<RequestSessionClient, "rpc">,
) {
  return {
    async previewTransfer(input: Json): Promise<TransferPreviewResult> {
      const asked = commandOf(
        previewCommandSchema,
        Object.keys(previewCommandSchema.shape),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      return readOf(
        await database.rpc("preview_fund_transfer", {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: asked.entity,
          p_transfer: transferArgument(asked.command.transfer),
        }),
        entryPreviewRow,
      );
    },

    async postTransfer(
      input: Json,
    ): Promise<ChangeResult<EntryPosted, EntryRefusal>> {
      const asked = commandOf(
        transferCommandSchema,
        Object.keys(transferCommandSchema.shape),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const { command } = asked;

      const { data, error } = await database.rpc("post_fund_transfer", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: asked.entity,
        p_transfer: transferArgument(command.transfer),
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
