import { randomBytes } from "node:crypto";

import type { Json } from "@asym/database/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  saveReplyDraft,
  sendPreparedReply,
} from "../../../../../../packages/api/src/admin/support-hub/reply-mail";
import type { ReplyMailPorts } from "../../../../../../packages/api/src/admin/support-hub/reply-mail";
import { toApiErrorResponse } from "../../../../../../packages/api/src/admin/support-hub/route-helpers";
import { encryptResendApiKey } from "../../../../../../packages/api/src/email/crypto";
import type { FrozenMailSender } from "../../../../../../packages/api/src/email/frozen-mail";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../../packages/api/tests/fixtures/fake-supabase-client";

const TENANT = "0a000000-0000-4000-8000-000000000001";
const DRAFT = "0b000000-0000-4000-8000-000000000001";
const CONVERSATION = "conversation-1";

const BODY = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "Thank you, Jane." }],
    },
  ],
};

const WORDS = {
  draftId: DRAFT,
  revision: 0,
  answersMessageId: "message-1",
  messagesSeen: 1,
  fingerprint: "0".repeat(64),
  to: "jane@writer.example.test",
  body: BODY,
  withSignature: false,
};

const TAKEN = {
  conversation_id: CONVERSATION,
  message_id: `msg-reply-${DRAFT}`,
  mail_id: "0e000000-0000-4000-8000-000000000001",
};

const ANSWERS = {
  support_save_reply_draft: {
    id: DRAFT,
    revision: 1,
    updated_at: "2026-12-29T08:00:00+00:00",
  },
  support_prepare_reply: {
    target: {
      message_id: "message-1",
      messages_seen: 1,
      recipient_id: "0c000000-0000-4000-8000-000000000001",
      recipient_ref: "recipient",
      profile_ref: "profile",
      to: "jane@writer.example.test",
      from: "jane@writer.example.test",
      others: 0,
      subject: "Question about my gift",
      in_reply_to: null,
      references: [],
      sender_email: "office@mission.example.test",
      sender_name: "Hope Mission",
      reply_to: "help@mission.example.test",
      problem: null,
    },
    body: BODY,
    with_signature: false,
    agent: { name: "Ana", title: null, email: null },
    conversation: {
      subject: "Question about my gift",
      name: "Jane",
      email: "jane@writer.example.test",
    },
  },
};

const SENDER: FrozenMailSender = {
  id: "0d000000-0000-4000-8000-000000000001",
  is_connected: true,
  default_from_email: "office@mission.example.test",
  default_from_name: "Hope Mission",
  reply_to_email: null,
  resend_api_key_encrypted: "",
};

function world(
  change: Record<string, Json> = {},
  ports: Partial<ReplyMailPorts> = {},
) {
  const answers = new Map<string, Json>(
    Object.entries({
      ...ANSWERS,
      support_admit_reply: TAKEN,
      ...change,
    }),
  );

  const deliver = vi.fn<ReplyMailPorts["deliver"]>().mockResolvedValue();

  return {
    answers,
    deliver,
    ports: {
      tenantId: TENANT,
      session: createFakeSupabaseClient(async (input) => {
        const command = postgrestRequestUrl(input).pathname.split("/").at(-1);

        return Response.json(answers.get(command ?? ""));
      }),
      isEnabled: () => true,
      readSender: async () => SENDER,
      deliver,
      ...ports,
    } satisfies ReplyMailPorts,
  };
}

async function digestOf(ports: ReplyMailPorts) {
  const { review } = await saveReplyDraft(ports, CONVERSATION, WORDS);

  if (!review.ready) {
    throw new Error(review.problem.message);
  }

  return review.digest;
}

async function answerTo(work: Promise<unknown>) {
  const failure = await work.catch((error: unknown) => error);

  if (!(failure instanceof Error)) {
    throw new TypeError("The command did not fail");
  }

  const answer = toApiErrorResponse(failure, "It did not work.");

  return { status: answer.status, body: z.json().parse(await answer.json()) };
}

const OPEN = { status: 500, body: { error: "It did not work." } };

beforeEach(() => {
  vi.stubEnv("RESEND_ENCRYPTION_KEY", randomBytes(32).toString("base64url"));
  vi.stubEnv("RESEND_ENCRYPTION_KEY_PREVIOUS", "");
  SENDER.resend_api_key_encrypted = encryptResendApiKey("re_fixture_not_a_key");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("the answer when a reply is taken", () => {
  it.each(["first", "again"])(
    "is two ids and hands the mail over when it is asked %s",
    async (time) => {
      const { answers, deliver, ports } = world();
      const digest = await digestOf(ports);

      const more = {
        ...TAKEN,
        message: { author: { name: "" }, body: { text: "Private words" } },
      };

      if (time === "again") {
        answers.set("support_prepare_reply", { answer: more });
      } else {
        answers.set("support_admit_reply", more);
      }

      await expect(
        sendPreparedReply(ports, CONVERSATION, {
          draftId: DRAFT,
          revision: 1,
          digest,
          to: WORDS.to,
        }),
      ).resolves.toStrictEqual({
        id: `msg-reply-${DRAFT}`,
        conversationId: CONVERSATION,
      });
      expect(deliver).toHaveBeenCalledExactlyOnceWith({
        tenantId: TENANT,
        recordId: TAKEN.mail_id,
      });
    },
  );
});

describe("the recipient that the writer confirmed", () => {
  it.each([
    ["another address", "stranger@elsewhere.example.test"],
    ["a name before the address", "Jane <jane@writer.example.test>"],
  ])("is not the one of the email: %s", async (_what, to) => {
    const { answers, deliver, ports } = world();
    const digest = await digestOf(ports);
    answers.delete("support_admit_reply");

    await expect(
      answerTo(
        sendPreparedReply(ports, CONVERSATION, {
          draftId: DRAFT,
          revision: 1,
          digest,
          to,
        }),
      ),
    ).resolves.toMatchObject({
      status: 409,
      body: { code: "review_changed" },
    });
    expect(deliver).not.toHaveBeenCalled();
  });

  it("is the same person in other letters", async () => {
    const { deliver, ports } = world();
    const digest = await digestOf(ports);

    await sendPreparedReply(ports, CONVERSATION, {
      draftId: DRAFT,
      revision: 1,
      digest,
      to: "Jane@Writer.example.test",
    });
    expect(deliver).toHaveBeenCalledOnce();
  });
});

describe("an answer of the database that cannot be read", () => {
  it.each<[string, string, Json]>([
    ["first", "support_admit_reply", {}],
    ["first", "support_admit_reply", { ...TAKEN, message_id: null }],
    ["again", "support_prepare_reply", { answer: { ...TAKEN, mail_id: 7 } }],
  ])(
    "does not call a reply refused that was taken, asked %s",
    async (_time, command, unreadable) => {
      const { answers, deliver, ports } = world();
      const digest = await digestOf(ports);
      answers.set(command, unreadable);

      await expect(
        answerTo(
          sendPreparedReply(ports, CONVERSATION, {
            draftId: DRAFT,
            revision: 1,
            digest,
            to: WORDS.to,
          }),
        ),
      ).resolves.toStrictEqual(OPEN);
      expect(deliver).not.toHaveBeenCalled();
    },
  );

  it("does not call a draft refused that the database may have stored", async () => {
    const { ports } = world({ support_save_reply_draft: {} });

    await expect(
      answerTo(saveReplyDraft(ports, CONVERSATION, WORDS)),
    ).resolves.toStrictEqual(OPEN);
  });
});

describe("a reply that cannot be prepared", () => {
  const unreadable = () => z.object({ id: z.string() }).parse({});

  it.each<[string, () => Promise<Partial<ReplyMailPorts>>]>([
    [
      "the sender cannot be read",
      async () => ({ readSender: async () => unreadable() }),
    ],
    [
      "the sender's address is broken",
      async () => ({
        readSender: async () => ({ ...SENDER, default_from_email: "office" }),
      }),
    ],
    [
      "the message cannot be sealed",
      async () => {
        vi.stubEnv("RESEND_ENCRYPTION_KEY", "");

        return {};
      },
    ],
  ])("is refused, and stays a draft, when %s", async (_why, broken) => {
    vi.spyOn(console, "warn").mockReturnValue();
    const { deliver, ports } = world();
    const digest = await digestOf(ports);

    await expect(
      answerTo(
        sendPreparedReply({ ...ports, ...(await broken()) }, CONVERSATION, {
          draftId: DRAFT,
          revision: 1,
          digest,
          to: WORDS.to,
        }),
      ),
    ).resolves.toMatchObject({
      status: 409,
      body: { code: "review_unavailable" },
    });
    expect(deliver).not.toHaveBeenCalled();
  });
});
