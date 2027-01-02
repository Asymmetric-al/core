import { NextResponse } from "next/server";

import { accessSubject } from "./data-tools-access";
import { importPorts } from "./import-bindings";
import { createImportsList } from "./import-list";
import { wantedIn } from "./import-list-answer";
import type { ListAnswer } from "./import-list-answer";
import { LIST_WORDS } from "./import-list-words";
import { refusal } from "./outcome-codes";
import { withImportsOperation } from "./with-imports-operation";

export const list = withImportsOperation(
  async ({ auth, request, sessionClient }) => {
    const { hidesValues, ...ports } = importPorts();
    const subject = accessSubject(auth);

    const wanted = wantedIn(request.nextUrl.searchParams);

    const hidden = await hidesValues(request, subject);

    const answer = await createImportsList(ports).read(
      {
        subject,
        client: sessionClient,
        assignment: auth.assignment
          ? {
              assignmentId: auth.assignment.assignmentId,
              userId: auth.userId,
            }
          : undefined,
      },
      wanted,
      hidden,
    );

    if ("outcome" in answer) {
      throw refusal(answer.code);
    }

    const shown: ListAnswer = hidden
      ? {
          ...answer,
          imports: answer.imports.map((each) => ({
            ...each,
            name: null,
            startedBy: LIST_WORDS.noStarterName,
            renamed: each.renamed && {
              ...each.renamed,
              by: LIST_WORDS.noStarterName,
            },
          })),
          filters: {
            ...answer.filters,
            people: answer.filters.people.flatMap(({ value }) =>
              value === wanted.person
                ? [{ value, label: LIST_WORDS.noStarterName }]
                : [],
            ),
          },
        }
      : answer;

    return NextResponse.json(shown, {
      headers: { "cache-control": "no-store" },
    });
  },
);
