import { NextResponse } from "next/server";
import { z } from "zod";

import { assignmentIdOf } from "./contract";
import { UPDATE_READER_STATES, updateReaderChangeSchema } from "./envelopes";
import type { UpdateReaderChange, UpdateReaders } from "./envelopes";
import {
  ApiHttpError,
  ensureJsonBody,
  toApiHttpError,
} from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import type { OperationRouteContext } from "../../shared/with-operation";
import { withNoStore } from "../sites/contract";

const PAGE_SIZE = 25;
const SEARCH_LENGTH = 200;
const CURSOR_LENGTH = 2000;
const NOT_FOUND = "This person or worker can’t be found.";
const INVALID_PAGE = "This page of the list can’t be read. Start again.";

const HELD = { capability: "updates.review" } as const;

const askedSchema = z.object({
  search: z
    .string()
    .max(SEARCH_LENGTH)
    .refine((text) => !text.includes("\0"), "Invalid search")
    .optional(),
  after: z.string().max(CURSOR_LENGTH).optional(),
});

const cursorSchema = z.strictObject({ name: z.string(), id: z.guid() });

const rowsSchema = z.array(
  z.object({
    donor_id: z.guid(),
    name: z.string(),
    state: z.enum(UPDATE_READER_STATES),
    has_sign_in: z.boolean(),
  }),
);

type Cursor = z.infer<typeof cursorSchema>;

function encodeCursor(cursor: Cursor) {
  return Buffer.from(JSON.stringify(cursor), "utf-8").toString("base64url");
}

function decodeCursor(value: string): Cursor {
  try {
    return cursorSchema.parse(
      JSON.parse(Buffer.from(value, "base64url").toString("utf-8")),
    );
  } catch {
    throw new ApiHttpError(400, INVALID_PAGE);
  }
}

async function workerIdOf(context?: OperationRouteContext) {
  const workerId = await assignmentIdOf(context);

  if (!workerId) {
    throw new ApiHttpError(404, NOT_FOUND);
  }

  return workerId;
}

export const GET_UPDATE_READERS = withNoStore(
  withOperation(async ({ request, sessionClient }, context) => {
    const workerId = await workerIdOf(context);

    const { search, after } = askedSchema.parse(
      Object.fromEntries(new URL(request.url).searchParams),
    );

    const cursor = after ? decodeCursor(after) : null;

    const { data, error } = await sessionClient.rpc("staff_update_readers", {
      p_worker_id: workerId,
      p_limit: PAGE_SIZE + 1,
      ...(search ? { p_search: search } : undefined),
      ...(cursor
        ? { p_after_name: cursor.name, p_after_id: cursor.id }
        : undefined),
    });

    if (error) {
      throw toApiHttpError(error);
    }

    const rows = rowsSchema.parse(data);
    const shown = rows.slice(0, PAGE_SIZE);
    const last = shown.at(-1);

    return NextResponse.json({
      readers: shown.map((row) => ({
        donorId: row.donor_id,
        name: row.name,
        state: row.state,
        hasSignIn: row.has_sign_in,
      })),
      next:
        last && rows.length > PAGE_SIZE
          ? encodeCursor({ name: last.name, id: last.donor_id })
          : null,
    } satisfies UpdateReaders);
  }, HELD),
);

export const POST_UPDATE_READER = withNoStore(
  withOperation(async ({ request, auth, sessionClient }, context) => {
    const workerId = await workerIdOf(context);

    const change = updateReaderChangeSchema.parse(
      await ensureJsonBody(request),
    );

    const { data, error } = await sessionClient.rpc("staff_set_update_reader", {
      p_tenant_id: auth.tenantId,
      p_worker_id: workerId,
      p_donor_id: change.donorId,
      p_removed: change.removed,
    });

    if (error) {
      throw toApiHttpError(error);
    }

    if (!data) {
      throw new ApiHttpError(404, NOT_FOUND);
    }

    return NextResponse.json(change satisfies UpdateReaderChange);
  }, HELD),
);
