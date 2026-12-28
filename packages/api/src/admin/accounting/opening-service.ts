import { z } from "zod";

import { openingFileShowsSchema } from "./opening-answer";
import { OPENING_TEXT_LIMITS } from "./opening-package";
import {
  openingFileKeptRow,
  openingFileRefusedRow,
  openingReviewRow,
  openingUnknownRow,
} from "./opening-rows";
import { setupNotStartedRow } from "./policy-rows";
import {
  NOT_FOUND,
  SETUP_NOT_STARTED,
  changeOf,
  commandOf,
  failureOf,
  readFailureOf,
  refusalOf,
} from "./service-answers";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type {
  OpeningFileKept,
  OpeningFileRefusal,
  OpeningReview,
} from "./opening-answer";
import type { AccountingContext } from "./service";
import type {
  ChangeResult,
  NotFound,
  PolicyBlocked,
  Unavailable,
} from "./service-answers";

export type OpeningDatabase = Pick<RequestSessionClient, "rpc">;

export type OpeningReviewResult =
  | {
      readonly outcome: "found";
      readonly review: Omit<OpeningReview, "filesCanBeAdded">;
    }
  | PolicyBlocked
  | NotFound
  | Unavailable;

const reviewQuerySchema = z.strictObject({
  legalEntityId: z.guid(),
  preparation: z
    .string()
    .regex(/^[1-9]\d{0,8}$/u)
    .transform(Number),
});

const keepCommandSchema = z.strictObject({
  fileId: z.guid(),
  shows: openingFileShowsSchema,
  label: z
    .string()
    .trim()
    .min(1)
    .max(OPENING_TEXT_LIMITS.fileLabel)
    .regex(/^\P{Cc}*$/u),
});

const FILE_GONE = new Set(["P0002", "55000"]);

export function createOpeningService(
  context: AccountingContext,
  database: OpeningDatabase,
) {
  return {
    async getReview(input: Json): Promise<OpeningReviewResult> {
      const query = reviewQuerySchema.safeParse(input);

      if (!query.success) {
        return NOT_FOUND;
      }

      const { data, error } = await database.rpc("read_opening_package", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: query.data.legalEntityId,
        p_preparation: query.data.preparation,
      });

      if (error) {
        return readFailureOf(error);
      }

      const refusal = refusalOf(data);

      if (refusal) {
        return refusal;
      }

      if (setupNotStartedRow.safeParse(data).success) {
        return SETUP_NOT_STARTED;
      }

      if (openingUnknownRow.safeParse(data).success) {
        return NOT_FOUND;
      }

      const row = openingReviewRow.safeParse(data);

      return row.success
        ? { outcome: "found", review: row.data }
        : { outcome: "unavailable", cause: row.error };
    },

    async keepFile(
      input: Json,
    ): Promise<ChangeResult<OpeningFileKept, OpeningFileRefusal>> {
      const asked = commandOf(
        keepCommandSchema,
        Object.keys(keepCommandSchema.shape),
        input,
      );

      if (asked.outcome !== "read") {
        return asked;
      }

      const { data, error } = await database.rpc("keep_opening_file", {
        p_tenant_id: context.tenantId,
        p_legal_entity_id: asked.entity,
        p_file_id: asked.command.fileId,
        p_shows: asked.command.shows,
        p_label: asked.command.label,
        p_correlation_id: context.correlationId,
      });

      if (error) {
        return FILE_GONE.has(error.code)
          ? { outcome: "invalid", reason: "file_missing" }
          : failureOf(error);
      }

      return changeOf(data, openingFileRefusedRow, openingFileKeptRow);
    },
  };
}
