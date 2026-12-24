import { rpcArgs } from "@asym/database/types";
import { NextResponse } from "next/server";
import { z } from "zod";

import {
  WORKERS_CAPABILITY,
  assignmentIdOf,
  readBody,
  readWorkerRows,
  refusal,
  restrictBodySchema,
  withWorkersWrite,
  workerError,
  workersFailure,
} from "./contract";
import type { RpcError, WorkersOperation } from "./contract";
import { RESTRICTION_BASES } from "./envelopes";
import type { RestrictionPage, WithdrawnPage } from "./envelopes";
import { normalizesToNothing } from "./safety-text";
import { withOperation } from "../../shared/with-operation";
import { withNoStore } from "../sites/contract";

import type { RequestSessionClient } from "../../shared/request-session-client";

const HELD = { capability: WORKERS_CAPABILITY } as const;
const EVERY_ROW = { count: "exact" } as const;

const previewBodySchema = restrictBodySchema.pick({
  level: true,
  alias: true,
  doNotPublish: true,
});

const pageRowSchema = z.strictObject({
  doc_kind: z.enum(["page", "navigation"]),
  doc_id: z.guid(),
  site_id: z.guid(),
  locale: z.string(),
  title: z.string().nullable(),
  path: z.string().nullable(),
  basis: z.enum(RESTRICTION_BASES),
});

const withdrawnRowSchema = pageRowSchema.extend({ withdrawn_at: z.string() });

type RouteContext = {
  params?: Promise<Record<string, string | string[] | undefined>>;
};

const toPage = (row: z.infer<typeof pageRowSchema>): RestrictionPage => ({
  docKind: row.doc_kind,
  docId: row.doc_id,
  locale: row.locale,
  title: row.title,
  path: row.path,
  basis: row.basis,
});

async function readParty(
  operation: WorkersOperation,
  client: RequestSessionClient,
  assignmentId: string,
  requestId: string,
): Promise<{ id: string } | { refused: NextResponse }> {
  const read = await readWorkerRows(client, assignmentId);

  if (!read.ok) {
    return { refused: await refusal(operation, read.error ?? {}, requestId) };
  }

  const [row] = read.rows;

  return row && read.rows.length === 1
    ? { id: row.party_id }
    : { refused: workerError("NOT_FOUND") };
}

async function answerPages<Row>(
  operation: WorkersOperation,
  answer: { data: unknown; error: RpcError | null; count: number | null },
  rowSchema: z.ZodType<Row>,
  toAnswer: (row: Row) => RestrictionPage,
  requestId: string,
) {
  if (answer.error) {
    return await refusal(operation, answer.error, requestId);
  }

  const rows = z.array(rowSchema).safeParse(answer.data);

  if (
    !rows.success ||
    answer.count === null ||
    answer.count < rows.data.length
  ) {
    return await workersFailure(operation, null, requestId);
  }

  return NextResponse.json({
    count: answer.count,
    pages: rows.data.map(toAnswer),
  });
}

export const POST_RESTRICT_PREVIEW = withWorkersWrite(
  withOperation(
    async ({ request, sessionClient, requestId }, context?: RouteContext) => {
      const assignmentId = await assignmentIdOf(context);

      if (!assignmentId) {
        return workerError("NOT_FOUND");
      }

      const body = await readBody(request, previewBodySchema);

      if (!body.ok) {
        return body.response;
      }

      const party = await readParty(
        "restrictPreview",
        sessionClient,
        assignmentId,
        requestId,
      );

      if ("refused" in party) {
        return party.refused;
      }

      const { level, alias, doNotPublish } = body.data;

      return await answerPages(
        "restrictPreview",
        await sessionClient.rpc(
          "preview_worker_restriction",
          rpcArgs("preview_worker_restriction", {
            p_party_id: party.id,
            p_security_level: level ?? null,
            p_public_alias:
              alias === undefined || normalizesToNothing(alias) ? null : alias,
            p_do_not_publish: doNotPublish ?? null,
          }),
          EVERY_ROW,
        ),
        pageRowSchema,
        toPage,
        requestId,
      );
    },
    HELD,
  ),
);

export const GET_WITHDRAWN_PAGES = withNoStore(
  withOperation(
    async ({ sessionClient, requestId }, context?: RouteContext) => {
      const assignmentId = await assignmentIdOf(context);

      if (!assignmentId) {
        return workerError("NOT_FOUND");
      }

      const party = await readParty(
        "withdrawnPages",
        sessionClient,
        assignmentId,
        requestId,
      );

      if ("refused" in party) {
        return party.refused;
      }

      return await answerPages(
        "withdrawnPages",
        await sessionClient.rpc(
          "worker_withdrawn_pages",
          { p_party_id: party.id },
          EVERY_ROW,
        ),
        withdrawnRowSchema,
        (row): WithdrawnPage => ({
          ...toPage(row),
          withdrawnAt: row.withdrawn_at,
        }),
        requestId,
      );
    },
    HELD,
  ),
);
