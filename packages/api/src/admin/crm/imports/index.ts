import { after, NextResponse } from "next/server";
import { z } from "zod";

import { IMPORT_CAPABILITY } from "./contract";
import type { ActiveImport, SignedUpload, Status } from "./contract";
import { humanImports, ImportRpcError } from "./rpc";
import { changeImport, readImport } from "./service";
import { requestImportRun } from "./wake";
import { withOperation } from "../../../shared/with-operation";
import { signImportUpload } from "../../../storage/import-store";

const access = {
  capability: IMPORT_CAPABILITY,
  tenantAdministrator: true,
  roleClasses: ["staff"],
} as const;

const headers = { "Cache-Control": "private, no-store" };

async function respond(
  run: () => Promise<ActiveImport | Status | SignedUpload>,
) {
  try {
    return NextResponse.json(await run(), { headers });
  } catch (error) {
    if (error instanceof z.ZodError || error instanceof SyntaxError) {
      return NextResponse.json(
        { error: "Invalid import request." },
        { headers, status: 400 },
      );
    }

    if (error instanceof ImportRpcError) {
      const status =
        error.code === "42501" || error.code === "P0002" ? 403 : 409;

      const running = error.message === "people_import_running";

      return NextResponse.json(
        {
          error: running
            ? "A People import is running. Try again when it's done."
            : "Import request refused.",
        },
        { headers, status },
      );
    }

    return NextResponse.json(
      { error: "Import unavailable." },
      { headers, status: 503 },
    );
  }
}

export const GET = withOperation(
  async ({ sessionClient, request }) =>
    await respond(() =>
      readImport(
        humanImports(sessionClient),
        new URL(request.url).searchParams,
      ),
    ),
  access,
);

export const POST = withOperation(
  async ({ auth, sessionClient, request }) =>
    await respond(
      async () =>
        await changeImport(
          humanImports(sessionClient),
          signImportUpload,
          z.json().parse(await request.json()),
          (method, status) => {
            after(() => requestImportRun(auth.tenantId, method, status));
          },
        ),
    ),
  access,
);
