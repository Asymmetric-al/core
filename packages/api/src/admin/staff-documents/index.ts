import { NextResponse } from "next/server";
import { z } from "zod";

import { startStaffDocumentSchema } from "./contract";
import { fileAnswer } from "../../files/commands";
import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { startPrivateFile } from "../../storage/media-store";

const NOT_CACHED = { "cache-control": "private, no-store" };

const listedSchema = z.array(
  z.object({
    file_id: z.string(),
    title: z.string(),
    content_type: z.string(),
    byte_size: z.number(),
    added_at: z.string(),
  }),
);

export const GET = withOperation(
  async ({ sessionClient }) => {
    const rows = fileAnswer(
      await sessionClient.rpc("list_staff_documents"),
      listedSchema,
    );

    return NextResponse.json(
      {
        documents: rows.map((row) => ({
          fileId: row.file_id,
          title: row.title,
          contentType: row.content_type,
          byteSize: row.byte_size,
          addedAt: row.added_at,
        })),
      },
      { headers: NOT_CACHED },
    );
  },
  { capability: "admin.dashboard.access" },
);

export const POST = withOperation(
  async ({ request, sessionClient }) => {
    const file = startStaffDocumentSchema.parse(await ensureJsonBody(request));

    return NextResponse.json(
      await startPrivateFile(sessionClient, "staff_document", file),
      { status: 201, headers: NOT_CACHED },
    );
  },
  { capability: "people.manage_members" },
);
