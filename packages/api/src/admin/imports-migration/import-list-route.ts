import { NextResponse } from "next/server";

import { accessSubject } from "./data-tools-access";
import { importPorts } from "./import-bindings";
import { createImportsList } from "./import-list";
import { wantedIn } from "./import-list-answer";
import type { ListAnswer } from "./import-list-answer";
import { refusal } from "./outcome-codes";
import { withImportsOperation } from "./with-imports-operation";

export const list = withImportsOperation(
  async ({ auth, request, sessionClient }) => {
    const answer = await createImportsList(importPorts()).read(
      { subject: accessSubject(auth), client: sessionClient },
      wantedIn(request.nextUrl.searchParams),
    );

    if ("outcome" in answer) {
      throw refusal(answer.code);
    }

    return NextResponse.json(answer satisfies ListAnswer, {
      headers: { "cache-control": "no-store" },
    });
  },
);
