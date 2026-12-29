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
    const { hidesValues, ...ports } = importPorts();
    const subject = accessSubject(auth);

    const answer = await createImportsList(ports).read(
      { subject, client: sessionClient },
      wantedIn(request.nextUrl.searchParams),
    );

    if ("outcome" in answer) {
      throw refusal(answer.code);
    }

    const shown: ListAnswer = (await hidesValues(request, subject))
      ? {
          ...answer,
          imports: answer.imports.map((each) => ({ ...each, name: null })),
        }
      : answer;

    return NextResponse.json(shown, {
      headers: { "cache-control": "no-store" },
    });
  },
);
