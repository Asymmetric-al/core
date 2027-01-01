import type { Json } from "@asym/database/types";
import { z } from "zod";

import {
  answered,
  deliverIssued,
  heldBack,
  invalid,
  keyReused,
  mailOf,
  refuse,
  SENDER_NOT_READY,
  waitRow,
} from "./reply-check-parts";
import type { ReplyCheckPorts } from "./reply-check-parts";
import { routeConditions } from "./reply-destination-answers";
import type {
  ReplyRoute,
  RouteAccepted,
  RouteStarted,
} from "./reply-destination-answers";

const startSchema = z.strictObject({
  requestId: z.guid(),
  setupId: z.guid(),
  generation: z.int32().positive(),
  testMailboxId: z.guid(),
});

const acceptSchema = z.strictObject({
  requestId: z.guid(),
  monitoredBy: z.guid(),
});

const problems = [
  "setup_changed",
  "setup_not_ready",
  "receiving_not_ready",
  "mailbox_not_proved",
  "same_mailbox",
  "still_sending",
] as const;

const startedRow = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("started"),
    mailbox: z.string(),
    public_address: z.string(),
  }),
  z.object({ outcome: z.literal("refused"), problem: z.enum(problems) }),
  waitRow,
  z.object({ outcome: z.literal("key_reused") }),
]);

const unmetRow = z.array(z.enum(routeConditions));

const acceptedRow = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("accepted") }),
  z.object({ outcome: z.literal("unmet"), unmet: unmetRow }),
  z.object({ outcome: z.literal("ended") }),
  z.object({ outcome: z.literal("key_reused") }),
]);

const messageProblems = [
  "automatic",
  "late",
  "no_evidence",
  "older_generation",
  "older_message",
  "wrong_address",
] as const;

const routeRow = z
  .object({
    id: z.guid(),
    generation: z.int(),
    reference: z.string(),
    public_address: z.string(),
    mailbox: z.string(),
    mailbox_label: z.string().nullable(),
    expires_at: z.string(),
    again_at: z.string(),
    written: z.boolean(),
    open: z.boolean(),
    ended_reason: z.enum(["accepted", "replaced"]).nullable(),
    mail_status: z.string().nullable(),
    mail_problem: z.string().nullable(),
    new_message_at: z.string().nullable(),
    new_message_problem: z.enum(messageProblems).nullable(),
    reply_at: z.string().nullable(),
    reply_problem: z.enum(messageProblems).nullable(),
    other_sender_at: z.string().nullable(),
    unmet: unmetRow,
    accepted_at: z.string().nullable(),
    monitored_by: z.guid().nullable(),
  })
  .nullable();

type Check = NonNullable<z.infer<typeof routeRow>>;

const REFUSALS: Record<(typeof problems)[number] | "sender_not_ready", string> =
  {
    setup_changed:
      "This address was changed in the meantime. Reload the page and try again.",
    setup_not_ready: "Finish the earlier steps for this address first.",
    receiving_not_ready:
      "Asym can’t receive mail at this address yet. Finish the receiving step first.",
    mailbox_not_proved: "Confirm a mailbox that you read outside Asym first.",
    same_mailbox:
      "This is the address that you want to test. Choose another mailbox.",
    still_sending:
      "The last test message is still on its way. Try again in a few minutes.",
    sender_not_ready: SENDER_NOT_READY,
  };

const UNMET: Record<(typeof routeConditions)[number], string> = {
  setup_changed:
    "The address or its inbox changed after this test started. Start a new test.",
  connection_changed:
    "The receiving connection changed after this test started. Start a new test.",
  receiving_not_ready:
    "Asym can’t receive mail at this address now. Check the receiving step.",
  expired: "This test ran out. Start a new one.",
  new_message_missing: "The new message hasn’t arrived yet.",
  reply_missing: "The reply hasn’t arrived yet.",
  monitor_missing: "Choose a person on your staff who reads what arrives.",
};

const PROBLEMS: Record<(typeof messageProblems)[number], string> = {
  automatic:
    "The last message looked automatic. Send one that you write yourself.",
  late: "The last message came after the test had ended.",
  no_evidence:
    "A message came, but Asym couldn’t confirm which address it reached.",
  older_generation:
    "The last message came over a different setup than the one you test.",
  older_message:
    "The last message belongs to an earlier test. Use the newest one.",
  wrong_address: "The last message didn’t go to the address that you test.",
};

const refused = (reason: keyof typeof REFUSALS): RouteStarted => ({
  outcome: "refused",
  reason,
  message: REFUSALS[reason],
});

const unmetOf = (codes: z.infer<typeof unmetRow>) =>
  codes.map((code) => ({ code, message: UNMET[code] }));

export async function startRouteCheck(
  ports: ReplyCheckPorts,
  input: Json,
): Promise<RouteStarted> {
  const request = startSchema.safeParse(input);

  if (!request.success) {
    throw invalid();
  }

  if (!ports.isEnabled()) {
    throw refuse(409, "sending_off", "Test messages can’t be sent yet.");
  }

  const { tenantId, session } = ports;
  const letters = await ports.openLetters(tenantId);

  if (!letters) {
    return refused("sender_not_ready");
  }

  const { requestId, setupId, generation, testMailboxId } = request.data;

  const row = answered(
    await session.rpc("request_reply_route_check", {
      p_tenant_id: tenantId,
      p_request_id: requestId,
      p_setup_id: setupId,
      p_generation: generation,
      p_test_mailbox_id: testMailboxId,
    }),
    startedRow,
  );

  if (row.outcome === "refused") {
    return refused(row.problem);
  }

  if (row.outcome === "wait") {
    return heldBack(ports, row);
  }

  if (row.outcome === "key_reused") {
    throw keyReused();
  }

  await deliverIssued(
    ports,
    "reply_route_check",
    await letters.issueTest({
      checkId: requestId,
      mailbox: row.mailbox,
      publicAddress: row.public_address,
    }),
  );

  return { outcome: "started", checkId: requestId };
}

export async function acceptRouteCheck(
  { tenantId, session }: Pick<ReplyCheckPorts, "session" | "tenantId">,
  checkId: string,
  input: Json,
): Promise<RouteAccepted> {
  const request = acceptSchema.safeParse(input);

  if (!request.success) {
    throw invalid();
  }

  const row = answered(
    await session.rpc("accept_reply_route_check", {
      p_tenant_id: tenantId,
      p_request_id: request.data.requestId,
      p_check_id: checkId,
      p_monitored_by: request.data.monitoredBy,
    }),
    acceptedRow,
  );

  if (row.outcome === "key_reused") {
    throw keyReused();
  }

  return row.outcome === "unmet"
    ? { outcome: "unmet", unmet: unmetOf(row.unmet) }
    : row;
}

function stateOf(check: Check): ReplyRoute["state"] {
  if (check.ended_reason !== null) {
    return check.ended_reason;
  }

  if (!check.written) {
    return "not_written";
  }

  return check.open ? "open" : "expired";
}

export async function readRouteCheck(
  { tenantId, session }: Pick<ReplyCheckPorts, "session" | "tenantId">,
  setupId: string,
): Promise<ReplyRoute | null> {
  const check = answered(
    await session.rpc("read_reply_route_check", {
      p_tenant_id: tenantId,
      p_setup_id: setupId,
    }),
    routeRow,
  );

  return (
    check && {
      id: check.id,
      generation: check.generation,
      state: stateOf(check),
      reference: check.reference,
      publicAddress: check.public_address,
      mailbox: check.mailbox,
      mailboxLabel: check.mailbox_label,
      expiresAt: check.expires_at,
      againAt: check.again_at,
      ...mailOf(check),
      newMessage: {
        arrivedAt: check.new_message_at,
        problem:
          check.new_message_problem && PROBLEMS[check.new_message_problem],
      },
      reply: {
        arrivedAt: check.reply_at,
        problem: check.reply_problem && PROBLEMS[check.reply_problem],
      },
      otherSenderAt: check.other_sender_at,
      unmet: unmetOf(check.unmet),
      acceptedAt: check.accepted_at,
      monitoredBy: check.monitored_by,
    }
  );
}
