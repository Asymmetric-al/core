import { z } from "zod";

import { isFrozenMailOn } from "./frozen-mail-switch";
import { reportReplyCheck } from "./reply-check-alert";
import { invalid, refuse } from "./reply-check-parts";
import type { ReplyCheckPorts } from "./reply-check-parts";
import type { ReplyDestinations } from "./reply-destination-answers";
import {
  confirmMailboxCheck,
  readReplyMailboxes,
  startMailboxCheck,
} from "./reply-mailbox";
import {
  acceptRouteCheck,
  readRouteCheck,
  startRouteCheck,
} from "./reply-route";
import {
  deliverReplyCheck,
  openReplyCheckLetters,
  tryReplyMailboxCode,
} from "./sender-secrets";
import { NextResponse } from "next/server";
import { ensureJsonBody } from "../shared/http-errors";
import { withOperation } from "../shared/with-operation";
import type { OperationContext } from "../shared/with-operation";

const privateAnswer = <Answer extends object>(answer: Answer, status = 200) =>
  NextResponse.json(answer, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });

const READ_ACCESS = {
  capability: "system_messages.reply.manage",
  tenantAdministrator: true,
  roleClasses: ["staff"],
} as const;

const CHANGE_ACCESS = { ...READ_ACCESS, freshProof: true } as const;

const BODY = { maxBytes: 4096 };

const setupIdSchema = z.guid().nullable();

const portsOf = ({
  auth,
  sessionClient,
}: OperationContext): ReplyCheckPorts => ({
  tenantId: auth.tenantId,
  actorId: auth.userId,
  session: sessionClient,
  isEnabled: () => isFrozenMailOn("reply_mailbox_check"),
  openLetters: openReplyCheckLetters,
  tryCode: tryReplyMailboxCode,
  deliver: deliverReplyCheck,
  warn: (signal) => {
    reportReplyCheck(auth.tenantId, signal);
  },
});

function setupIdOf({ request }: OperationContext) {
  const setupId = setupIdSchema.safeParse(
    request.nextUrl.searchParams.get("setupId"),
  );

  if (!setupId.success) {
    throw invalid();
  }

  return setupId.data;
}

async function checkIdOf({ routeContext }: OperationContext) {
  const params = await routeContext?.params;
  const checkId = z.guid().safeParse(params?.id);

  if (!checkId.success) {
    throw refuse(404, "not_found", "This check wasn’t found.");
  }

  return checkId.data;
}

export const GET = withOperation(async (operation) => {
  const ports = portsOf(operation);
  const setupId = setupIdOf(operation);

  const [mailboxes, route] = await Promise.all([
    readReplyMailboxes(ports),
    setupId === null ? null : readRouteCheck(ports, setupId),
  ]);

  const answer: ReplyDestinations = { ...mailboxes, route };

  return privateAnswer(answer);
}, READ_ACCESS);

export const POST_MAILBOX_CHECK = withOperation(
  async (operation) =>
    privateAnswer(
      await startMailboxCheck(
        portsOf(operation),
        await ensureJsonBody(operation.request, BODY),
      ),
    ),
  CHANGE_ACCESS,
);

export const POST_MAILBOX_CODE = withOperation(
  async (operation) =>
    privateAnswer(
      await confirmMailboxCheck(
        portsOf(operation),
        await checkIdOf(operation),
        await ensureJsonBody(operation.request, BODY),
      ),
    ),
  CHANGE_ACCESS,
);

export const POST_ROUTE_CHECK = withOperation(
  async (operation) =>
    privateAnswer(
      await startRouteCheck(
        portsOf(operation),
        await ensureJsonBody(operation.request, BODY),
      ),
    ),
  CHANGE_ACCESS,
);

export const POST_ROUTE_ACCEPTANCE = withOperation(
  async (operation) =>
    privateAnswer(
      await acceptRouteCheck(
        portsOf(operation),
        await checkIdOf(operation),
        await ensureJsonBody(operation.request, BODY),
      ),
    ),
  CHANGE_ACCESS,
);
