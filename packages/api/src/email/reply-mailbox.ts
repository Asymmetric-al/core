import type { Json } from "@asym/database/types";
import { normalizeMailbox } from "@asym/email/mailbox";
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
  signals,
  waitRow,
} from "./reply-check-parts";
import type { ReplyCheckPorts } from "./reply-check-parts";
import type {
  CheckStarted,
  MailboxConfirmed,
  ReplyMailboxes,
} from "./reply-destination-answers";
import { readMailboxCode } from "./reply-mailbox-code";

const startSchema = z.strictObject({
  requestId: z.guid(),
  mailbox: z.string().trim().max(320),
  label: z
    .string()
    .trim()
    .max(80)
    .regex(/^\P{Cc}*$/u)
    .nullable()
    .transform((label) => label || null),
});

const confirmSchema = z.strictObject({ code: z.string().max(100) });

const startedRow = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("started") }),
  z.object({
    outcome: z.literal("refused"),
    problem: z.enum(["invalid", "received_here"]),
  }),
  waitRow,
  z.object({ outcome: z.literal("key_reused") }),
]);

const triedRow = z.object({
  outcome: z.enum(["matched", "wrong", "ended", "other_person"]),
  signals,
});

const confirmedRow = z.object({
  outcome: z.enum(["confirmed", "ended", "other_person"]),
});

const mailboxesRow = z.object({
  mailboxes: z.array(
    z.object({
      id: z.guid(),
      label: z.string().nullable(),
      address: z.string(),
      proved_at: z.string(),
    }),
  ),
  check: z
    .object({
      id: z.guid(),
      label: z.string().nullable(),
      address: z.string(),
      expires_at: z.string().nullable(),
      again_at: z.string(),
      open: z.boolean(),
      ended_reason: z.enum(["replaced", "tries_used"]).nullable(),
      mail_status: z.string().nullable(),
      mail_problem: z.string().nullable(),
    })
    .nullable(),
});

type Check = NonNullable<z.infer<typeof mailboxesRow>["check"]>;

const REFUSALS = {
  invalid: "Enter one full email address.",
  received_here:
    "Mail to this address arrives in Asym, so a code sent there would prove nothing. Choose a mailbox that you read outside Asym.",
  sender_not_ready: SENDER_NOT_READY,
} as const;

const refused = (reason: keyof typeof REFUSALS): CheckStarted => ({
  outcome: "refused",
  reason,
  message: REFUSALS[reason],
});

export async function startMailboxCheck(
  ports: ReplyCheckPorts,
  input: Json,
): Promise<CheckStarted> {
  const request = startSchema.safeParse(input);

  if (!request.success) {
    throw invalid();
  }

  if (!ports.isEnabled()) {
    throw refuse(409, "sending_off", "Codes can’t be sent yet.");
  }

  const { tenantId, actorId, session } = ports;
  const { requestId, label } = request.data;
  const mailbox = normalizeMailbox(request.data.mailbox);

  if (mailbox === null) {
    return refused("invalid");
  }

  const letters = await ports.openLetters(tenantId);

  if (!letters) {
    return refused("sender_not_ready");
  }

  const row = answered(
    await session.rpc("request_reply_mailbox_check", {
      p_tenant_id: tenantId,
      p_request_id: requestId,
      p_address: mailbox,
      p_label: label,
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
    "reply_mailbox_check",
    await letters.issueCode({ checkId: requestId, actorId, mailbox }),
  );

  return { outcome: "started", checkId: requestId };
}

export async function confirmMailboxCheck(
  { tenantId, actorId, session, tryCode, warn }: ReplyCheckPorts,
  checkId: string,
  input: Json,
): Promise<MailboxConfirmed> {
  const request = confirmSchema.safeParse(input);

  if (!request.success) {
    throw invalid();
  }

  const code = readMailboxCode(request.data.code);

  if (code === null) {
    return { outcome: "wrong" };
  }

  const { outcome, signals: heard } = answered(
    await tryCode({ tenantId, checkId, actorId }, code),
    triedRow,
  );

  heard.forEach(warn);

  if (outcome !== "matched") {
    return { outcome };
  }

  return answered(
    await session.rpc("confirm_reply_mailbox_check", {
      p_tenant_id: tenantId,
      p_check_id: checkId,
    }),
    confirmedRow,
  );
}

function stateOf(check: Check): NonNullable<ReplyMailboxes["check"]>["state"] {
  if (check.ended_reason !== null) {
    return check.ended_reason;
  }

  if (check.expires_at === null) {
    return "not_written";
  }

  return check.open ? "open" : "expired";
}

export async function readReplyMailboxes({
  tenantId,
  session,
  isEnabled,
}: Pick<
  ReplyCheckPorts,
  "isEnabled" | "session" | "tenantId"
>): Promise<ReplyMailboxes> {
  const { mailboxes, check } = answered(
    await session.rpc("read_reply_mailboxes", { p_tenant_id: tenantId }),
    mailboxesRow,
  );

  return {
    enabled: isEnabled(),
    mailboxes: mailboxes.map(({ id, label, address, proved_at }) => ({
      id,
      label,
      mailbox: address,
      provedAt: proved_at,
    })),
    check: check && {
      id: check.id,
      label: check.label,
      mailbox: check.address,
      state: stateOf(check),
      expiresAt: check.expires_at,
      againAt: check.again_at,
      ...mailOf(check),
    },
  };
}
