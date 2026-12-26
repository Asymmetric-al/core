import type { Json, JsonObject } from "@asym/database/types";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { ensureJsonBody } from "../../shared/http-errors";
import { accessSubject } from "./data-tools-access";
import { importPorts } from "./import-bindings";
import { createLegalHoldCommands } from "./legal-hold-commands";
import { createMemberHoldRecords } from "./legal-hold-records";
import type { ChangedHold } from "./legal-hold-records";
import { refusal } from "./outcome-codes";
import type { Refused } from "./source-binding-ports";
import { identifier, sendJob } from "./telemetry";
import { withImportsOperation } from "./with-imports-operation";
import type { ImportsOperationContext } from "./with-imports-operation";

const HOLD_ADDRESS =
  /^\/api\/admin\/data-tools\/legal-holds\/([^/]+)\/release$/;

const objectSchema = z.record(z.string(), z.json());

const answerWith = (body: Json) =>
  NextResponse.json(body, { headers: { "cache-control": "no-store" } });

async function givenIn(request: NextRequest): Promise<JsonObject> {
  const given = objectSchema.safeParse(await ensureJsonBody(request));

  if (!given.success) {
    throw refusal("request_refused");
  }

  return given.data;
}

function foundHold({ nextUrl }: NextRequest): string {
  const holdId = HOLD_ADDRESS.exec(nextUrl.pathname)?.[1];

  if (!z.guid().safeParse(holdId).success || holdId === undefined) {
    throw refusal("hold_not_found");
  }

  return holdId;
}

const commandsFor = ({
  auth,
  sessionClient,
}: Pick<ImportsOperationContext, "auth" | "sessionClient">) =>
  createLegalHoldCommands({
    access: importPorts().access,
    openRecords: async (authority) =>
      await Promise.resolve(
        authority === "member"
          ? createMemberHoldRecords(sessionClient, auth.tenantId)
          : undefined,
      ),
  });

function changed(
  tenantId: string,
  planRevision: number,
  result: ChangedHold | Refused,
): NextResponse {
  if (result.outcome === "refused") {
    throw refusal(result.code);
  }

  const { hold, requestId } = result;

  if (requestId !== undefined) {
    const { later, dispatch } = importPorts();

    later(
      async () =>
        await sendJob(
          {
            workflowName: "workflows/chunk.requested",
            tenantId: identifier(tenantId),
            subject: { type: "import_legal_hold", id: identifier(hold.id) },
            dispatchRequestId: identifier(requestId),
            facts: { planRevision, chunk: 1 },
          },
          dispatch,
        ),
    );
  }

  return answerWith({ hold });
}

export const list = withImportsOperation(async ({ auth, sessionClient }) => {
  const found = await commandsFor({ auth, sessionClient }).list(
    accessSubject(auth),
  );

  if (found.outcome === "refused") {
    throw refusal(found.code);
  }

  return answerWith({ holds: [...found.holds] });
});

export const place = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    changed(
      auth.tenantId,
      1,
      await commandsFor({ auth, sessionClient }).place(
        accessSubject(auth),
        await givenIn(request),
      ),
    ),
);

export const release = withImportsOperation(
  async ({ auth, request, sessionClient }) =>
    changed(
      auth.tenantId,
      2,
      await commandsFor({ auth, sessionClient }).release(accessSubject(auth), {
        ...(await givenIn(request)),
        holdId: foundHold(request),
      }),
    ),
);
