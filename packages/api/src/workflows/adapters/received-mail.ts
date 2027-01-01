import { readMailOrigin } from "@asym/email/mail-origin";
import {
  listReceivedAttachments,
  readOriginalHeader,
  readReceivedMail,
} from "@asym/email/resend";
import type {
  OriginalHeader,
  ReceivedAttachments,
  ReceivedMail,
  ReceivedMailAnswer,
} from "@asym/email/resend";
import { z } from "zod";

import {
  isKeyRefusal,
  noteKeyRefusal,
  openReceivingKey,
} from "../../email/receiving/keys";
import { storedSecretSchema } from "../../email/receiving/sealing";
import { receivingEnvironment } from "../../email/receiving/switch";
import {
  holdInboundForInactiveTenant,
  listFilesAtProvider,
  listInboundAttachments,
  loadInboundEmailForWorkflow,
  readReplyTo,
  RECEIVED_MAIL_CODES,
  recordReadBody,
  recordBodyFailure,
  replyKind,
} from "./inbound-email";
import type {
  InboundEmailRow,
  InboundFileSource,
  InboundProviderSource,
  InboundRun,
  InboundWorkflowClient,
  ListedFiles,
  RetrieveInboundBodyResult,
} from "./inbound-email";

const FUNCTION_NOT_FOUND = "PGRST202";
const LONGEST_ID_BYTES = 998;

const NOT_READ = {
  mail_server: null,
  address: null,
  address_reason: "not_read",
  sender_domain: null,
  sender_reason: "not_read",
};

const codes = new Map<string, string>(Object.entries(RECEIVED_MAIL_CODES));

const sourcesSchema = z.array(
  z
    .object({
      fact: z.enum(["receiving_address", "sender_domain"]),
      mail_server: z.string(),
      written_as: z.string(),
      download_host: z.string(),
    })
    .transform((source) => ({
      fact: source.fact,
      mailServer: source.mail_server,
      writtenAs: source.written_as,
      downloadHost: source.download_host,
    })),
);

const keyAnswer = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("ready"),
    asked_at: z.string(),
    key: storedSecretSchema,
    sources: sourcesSchema,
  }),
  z.object({
    outcome: z.enum(["waiting", "gone", "withdrawn", "older_path"]),
  }),
]);

const originAnswer = z.object({ outcome: z.enum(["recorded", "withdrawn"]) });

type Sources = z.infer<typeof sourcesSchema>;

interface ReceivingKey {
  state: "ready";
  id: string;
  plain: string;
  askedAt: string;
  sources: Sources;
}

type NoKey =
  | "waiting"
  | "gone"
  | "withdrawn"
  | "older_path"
  | "unopened"
  | "unread";

type Reading<Answer> =
  | { state: "answered"; key: ReceivingKey; answer: Answer }
  | { state: NoKey | "held" };

type Unread =
  | NoKey
  | "held"
  | "original"
  | "origin"
  | Exclude<ReceivedMailAnswer["outcome"], "read">;

type Original = OriginalHeader | { outcome: "not_named" };

type FilesAnswer =
  | ReceivedAttachments
  | Exclude<ReceivedMailAnswer, { outcome: "read" }>;

export type ReceivedMailResult =
  | RetrieveInboundBodyResult
  | { ended: "waiting" | "gone" | "withdrawn" | "too_large" };

async function askForKey(
  client: InboundWorkflowClient,
  row: InboundEmailRow,
): Promise<ReceivingKey | { state: NoKey }> {
  const { data, error } = await client.rpc("mail_receiving_read_key", {
    p_expected_tenant_id: row.tenant_id,
    p_inbound_email_id: row.id,
    p_environment: receivingEnvironment(),
  });

  if (error) {
    return {
      state: error.code === FUNCTION_NOT_FOUND ? "older_path" : "unread",
    };
  }

  const { data: answer } = keyAnswer.safeParse(data);

  if (answer?.outcome !== "ready") {
    return { state: answer?.outcome ?? "unread" };
  }

  const { key, asked_at: askedAt, sources } = answer;
  const plain = openReceivingKey(key, row.tenant_id);

  return plain
    ? { state: "ready", id: key.id, plain, askedAt, sources }
    : { state: "unopened" };
}

async function readWithKey<Answer extends { outcome: string }>(
  client: InboundWorkflowClient,
  row: InboundEmailRow,
  input: InboundRun,
  call: (key: ReceivingKey) => Promise<Answer>,
  refused: string[] = [],
): Promise<Reading<Answer>> {
  const key = await askForKey(client, row);

  if (key.state !== "ready") {
    return key;
  }

  if (await holdInboundForInactiveTenant(client, input)) {
    return { state: "held" };
  }

  const answer = await call(key);

  if (!isKeyRefusal(answer.outcome) || refused.includes(key.id)) {
    return { state: "answered", key, answer };
  }

  const isNoted = await noteKeyRefusal(
    client,
    { tenantId: row.tenant_id, keyId: key.id, askedAt: key.askedAt },
    answer.outcome,
  );

  return isNoted
    ? await readWithKey(client, row, input, call, [...refused, key.id])
    : { state: "unread" };
}

async function listFilesOf(
  key: string,
  emailId: string,
  mail: ReceivedMail,
): Promise<ReceivedAttachments> {
  const files = await listReceivedAttachments(key, emailId);

  return files.outcome === "read" && files.ids.length < mail.attachments
    ? { outcome: "incomplete" }
    : files;
}

async function readFilesOf(key: string, emailId: string): Promise<FilesAnswer> {
  const message = await readReceivedMail(key, emailId);

  return message.outcome === "read"
    ? await listFilesOf(key, emailId, message.mail)
    : message;
}

const listed = (answer: FilesAnswer): ListedFiles =>
  answer.outcome === "read"
    ? { success: true, data: answer.ids }
    : { success: false, error: codes.get(answer.outcome) };

export const receivedFiles = (
  client: InboundWorkflowClient,
  input: InboundRun,
  older: InboundProviderSource,
): InboundFileSource => ({
  listFiles: async (row) => {
    const reading: Reading<FilesAnswer> = row.received_via_connection
      ? await readWithKey(client, row, input, ({ plain }) =>
          readFilesOf(plain, row.resend_email_id),
        )
      : { state: "older_path" };

    if (reading.state === "answered") {
      return listed(reading.answer);
    }

    if (reading.state === "older_path") {
      return await listFilesAtProvider(client, older, row, input);
    }

    return reading.state === "held"
      ? reading.state
      : { success: false, error: codes.get(reading.state) };
  },
});

const hostsOf = (sources: Sources) =>
  sources.flatMap(({ fact, downloadHost }) =>
    fact === "receiving_address" ? [downloadHost] : [],
  );

async function readOriginal(
  { originalUrl }: ReceivedMail,
  sources: Sources,
): Promise<Original | null> {
  const hosts = hostsOf(sources);

  if (hosts.length === 0) {
    return null;
  }

  if (originalUrl === null) {
    return { outcome: "not_named" };
  }

  const original = await readOriginalHeader(originalUrl, hosts);

  if (original.outcome === "not_approved") {
    console.warn(
      "The original of a received message lies where the release has not tested it",
      { origin: original.origin },
    );
  }

  return original;
}

function originOf(original: Original, sources: Sources) {
  if (original.outcome !== "read" && original.outcome !== "too_large") {
    return NOT_READ;
  }

  const origin = readMailOrigin(
    original.outcome === "read" ? original.fields : null,
    sources,
  );

  return {
    mail_server: origin.mailServer,
    address: origin.address,
    address_reason: origin.addressReason,
    sender_domain: origin.senderDomain,
    sender_reason: origin.senderReason,
  };
}

async function recordOrigin(
  client: InboundWorkflowClient,
  row: InboundEmailRow,
  key: ReceivingKey,
  original: Original,
): Promise<z.infer<typeof originAnswer>["outcome"] | "origin"> {
  const { data } = await client.rpc("mail_receiving_record_origin", {
    p_expected_tenant_id: row.tenant_id,
    p_inbound_email_id: row.id,
    p_key_id: key.id,
    p_origin: originOf(original, key.sources),
  });

  return originAnswer.safeParse(data).data?.outcome ?? "origin";
}

function fieldsOf(original: Original | null, mail: ReceivedMail) {
  const written = original?.outcome === "read" ? original.fields : [];

  return written.length > 0
    ? written.map(({ name, value }) => ({ name, value }))
    : Object.entries({
        "message-id": mail.messageId ?? "",
        ...mail.headers,
      }).map(([name, value]) => ({
        name: name.toLowerCase(),
        value: value.trim(),
      }));
}

const isUsableId = (id: string) =>
  id !== "" && Buffer.byteLength(id) <= LONGEST_ID_BYTES;

const onlyId = ([id = "", ...others]: string[]) =>
  others.length === 0 && isUsableId(id) ? id : null;

function threadOf(fields: ReturnType<typeof fieldsOf>) {
  const valuesOf = (wanted: string) => [
    ...new Set(
      fields.flatMap(({ name, value }) =>
        name === wanted && value ? [value] : [],
      ),
    ),
  ];

  const parents = valuesOf("in-reply-to");
  const inReplyTo = onlyId(parents);

  const references = [
    ...valuesOf("references"),
    ...(inReplyTo === null ? parents : []),
  ].flatMap((ids) => ids.split(/\s+/u).filter(isUsableId));

  return {
    messageId: onlyId(valuesOf("message-id")),
    inReplyTo,
    references: [...new Set(references)],
  };
}

async function endUnread(
  client: InboundWorkflowClient,
  row: InboundEmailRow,
  input: InboundRun,
  state: Unread,
): Promise<ReceivedMailResult | null> {
  if (state === "older_path") {
    return null;
  }

  if (state === "held") {
    return { status: state, attempts: row.body_retrieval_attempts };
  }

  if (state === "withdrawn") {
    return { ended: state };
  }

  const isOver = state === "gone" || state === "too_large";
  const code = codes.get(state) ?? "inbound_body_provider_error";

  const isRecorded = await recordBodyFailure(
    client,
    input,
    row.body_retrieval_attempts + 1,
    code,
    isOver,
  );

  if (!isRecorded) {
    return { status: "superseded", attempts: row.body_retrieval_attempts };
  }

  if (state !== "waiting" && !isOver) {
    throw new Error(`inbound_body_retrieval_failed: ${code}`);
  }

  return { ended: state };
}

export async function retrieveReceivedMail(
  client: InboundWorkflowClient,
  input: InboundRun,
  isLastTry: boolean,
): Promise<ReceivedMailResult | null> {
  const row = await loadInboundEmailForWorkflow(client, input);

  if (
    !row.received_via_connection ||
    row.body_retrieval_status === "available"
  ) {
    return null;
  }

  const reading = await readWithKey(client, row, input, ({ plain }) =>
    readReceivedMail(plain, row.resend_email_id),
  );

  if (reading.state !== "answered") {
    return await endUnread(client, row, input, reading.state);
  }

  const { key, answer } = reading;

  if (answer.outcome !== "read") {
    return await endUnread(client, row, input, answer.outcome);
  }

  const { mail } = answer;

  const files = await listInboundAttachments(
    client,
    {
      listFiles: async () =>
        (await holdInboundForInactiveTenant(client, input))
          ? "held"
          : listed(await listFilesOf(key.plain, row.resend_email_id, mail)),
    },
    input,
  );

  if (
    files.status === "held" ||
    (await holdInboundForInactiveTenant(client, input))
  ) {
    return await endUnread(client, row, input, "held");
  }

  const original = await readOriginal(mail, key.sources);

  if (original?.outcome === "unavailable" && !isLastTry) {
    return await endUnread(client, row, input, "original");
  }

  const origin = original
    ? await recordOrigin(client, row, key, original)
    : "recorded";

  if (origin !== "recorded") {
    return await endUnread(client, row, input, origin);
  }

  const attempts = row.body_retrieval_attempts + 1;
  const fields = fieldsOf(original, mail);

  const current = await recordReadBody(client, input, attempts, {
    replyTo: readReplyTo({ headers: mail.headers, reply_to: mail.replyTo }),
    text: mail.text?.trim() ?? "",
    html: mail.html?.trim() || null,
    kind: replyKind(fields),
    ...threadOf(fields),
  });

  return current
    ? { status: "available", attempts }
    : { status: "superseded", attempts: row.body_retrieval_attempts };
}

export async function readMissingOriginal(
  client: InboundWorkflowClient,
  input: InboundRun,
): Promise<"settled" | "open" | "away"> {
  const row = await loadInboundEmailForWorkflow(client, input);

  const reading = await readWithKey(
    client,
    row,
    input,
    async ({ plain, sources }) =>
      hostsOf(sources).length === 0
        ? { outcome: "not_trusted" as const }
        : await readReceivedMail(plain, row.resend_email_id),
  );

  if (reading.state === "unopened" || reading.state === "unread") {
    throw new Error(codes.get(reading.state));
  }

  if (reading.state !== "answered") {
    return "open";
  }

  const { key, answer } = reading;

  if (
    answer.outcome === "not_trusted" ||
    (await holdInboundForInactiveTenant(client, input))
  ) {
    return "open";
  }

  const original =
    answer.outcome === "read"
      ? await readOriginal(answer.mail, key.sources)
      : null;

  const recorded = await recordOrigin(
    client,
    row,
    key,
    original ?? { outcome: "unavailable" },
  );

  if (recorded === "origin") {
    throw new Error(codes.get(recorded));
  }

  if (answer.outcome === "unavailable") {
    return "away";
  }

  return original?.outcome === "read" || original?.outcome === "too_large"
    ? "settled"
    : "open";
}
