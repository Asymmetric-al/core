import { randomBytes } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import type { PreparedSendAnswer } from "@asym/email";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { encryptResendApiKey } from "../../../../../packages/api/src/email/crypto";
import {
  deliverFrozenMail,
  freezeMail,
} from "../../../../../packages/api/src/email/frozen-mail";
import type {
  FreezeMailInput,
  FrozenMailSender,
} from "../../../../../packages/api/src/email/frozen-mail";
import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { z } from "zod";

const TENANT = "0a000000-0000-4000-8000-000000000001";
const RECORD = "0b000000-0000-4000-8000-000000000001";
const SOURCE = "0c000000-0000-4000-8000-000000000001";
const RECIPIENT = "0d000000-0000-4000-8000-000000000001";
const KEY = "newsletter/copy-1";
const API_KEY = "re_fixture";

const newKey = () => randomBytes(32).toString("base64url");

const email = {
  from: "Hope Mission <news@example.test>",
  to: "ana@example.test",
  subject: "News from the field",
  html: "<p>Hello Ana</p>",
  text: "Hello Ana",
  tags: [{ name: "asym_record", value: "1" }],
};

const sender = (change: Partial<FrozenMailSender> = {}): FrozenMailSender => ({
  id: "0e000000-0000-4000-8000-000000000001",
  is_connected: true,
  default_from_email: "news@example.test",
  default_from_name: "Hope Mission",
  reply_to_email: null,
  resend_api_key_encrypted: encryptResendApiKey(API_KEY),
  ...change,
});

function freeze(from: FrozenMailSender, change: Partial<FreezeMailInput> = {}) {
  return freezeMail({
    tenantId: TENANT,
    purpose: "newsletter",
    sourceId: SOURCE,
    recipientId: RECIPIENT,
    recipientRef: "member:7",
    profileRef: "profile:3",
    submissionKey: KEY,
    sender: from,
    email,
    artifactVersion: "update@2",
    rendererVersion: "message@1",
    ...change,
  });
}

const claimed = (
  { request, frozen }: ReturnType<typeof freeze>,
  change: JsonObject = {},
  frozenChange: JsonObject = {},
): JsonObject => ({
  claimed: true,
  id: RECORD,
  status: "submitting",
  call: 1,
  submission_key: request.submission_key ?? null,
  purpose: request.purpose ?? null,
  source_id: request.source_id ?? null,
  recipient_id: request.recipient_id ?? null,
  recipient_email: "Ana@Example.test",
  frozen: { ...frozen, ...frozenChange },
  ...change,
});

const accepted: PreparedSendAnswer = { answer: "accepted", messageId: "msg_1" };

function world(
  claim: JsonObject,
  from: FrozenMailSender | null,
  answer: PreparedSendAnswer = accepted,
) {
  const commands: { name: string; args: JsonObject }[] = [];

  const client = createFakeSupabaseClient(async (input, init) => {
    const name = postgrestRequestUrl(input).pathname.split("/").at(-1) ?? "";

    commands.push({
      name,
      args: await parsePostgrestJsonBody(init, z.record(z.string(), z.json())),
    });

    return Response.json(
      name === "mail_frozen_claim"
        ? claim
        : { id: RECORD, status: "sent", error_code: null, message_id: "msg_1" },
    );
  });

  const deps = {
    isEnabled: vi.fn(() => true),
    readSender: vi.fn(async () => from),
    sendPreparedEmail: vi.fn(async () => answer),
    audit: vi.fn(async () => undefined),
  };

  return {
    commands,
    deps,
    settled: () =>
      commands.find(({ name }) => name === "mail_frozen_settle")?.args,
    deliver: (tenantId = TENANT) =>
      deliverFrozenMail(
        client,
        { tenantId, recordId: RECORD, purpose: "newsletter" },
        deps,
      ),
  };
}

beforeEach(() => {
  vi.stubEnv("VERCEL_ENV", "preview");
  vi.stubEnv("RESEND_ENCRYPTION_KEY", newKey());
  vi.stubEnv("RESEND_ENCRYPTION_KEY_PREVIOUS", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("freezing a finished message", () => {
  it("leaves the address and the text only in the sealed part", () => {
    const mail = freeze(sender());
    const { sealed, ...open } = mail.frozen;
    const readable = JSON.stringify([mail.request, open]);

    expect(sealed).toStrictEqual(expect.any(String));

    for (const secret of [
      email.from,
      email.to,
      email.subject,
      email.html,
      email.text,
      API_KEY,
      "ana@",
      "news@",
    ]) {
      expect(readable).not.toContain(secret);
      expect(sealed).not.toContain(secret);
    }
  });

  it("gives the same request the same digest and a new sealed value", () => {
    const from = sender();
    const first = freeze(from).frozen;
    const second = freeze(from).frozen;

    expect(second.request_sha256).toBe(first.request_sha256);
    expect(second.sealed).not.toBe(first.sealed);
  });

  it.each([
    ["without tags", []],
    ["with its own tag", [{ name: "campaign", value: "march" }]],
    ["with a wrong mark", [{ name: "asym_record", value: "0" }]],
  ])(
    "marks a message %s, so that the provider's events find its record",
    async (_name, tags) => {
      const from = sender();

      const { deliver, deps } = world(
        claimed(freeze(from, { email: { ...email, tags } })),
        from,
      );

      await deliver();

      expect(deps.sendPreparedEmail.mock.calls).toStrictEqual([
        [
          API_KEY,
          {
            ...email,
            tags: [
              { name: "asym_record", value: "1" },
              ...tags.filter(({ name }) => name !== "asym_record"),
            ],
          },
          KEY,
        ],
      ]);
    },
  );

  it.each([
    ["not connected", { is_connected: false }],
    ["without an address", { default_from_email: null }],
    ["without a name", { default_from_name: "" }],
    ["without a key", { resend_api_key_encrypted: null }],
  ])("refuses a sender %s", (_name, change) => {
    expect(() => freeze(sender(change))).toThrow("connected sender");
  });

  it.each(["reply_mailbox_check", "reply_route_check"] as const)(
    "marks a %s as automatic, beside the headers it has",
    async (purpose) => {
      const from = sender();
      const headers = { References: "<first@example.test>" };

      const { deliver, deps } = world(
        claimed(freeze(from, { purpose, email: { ...email, headers } })),
        from,
      );

      await deliver();

      expect(deps.sendPreparedEmail.mock.calls).toStrictEqual([
        [
          API_KEY,
          {
            ...email,
            headers: { ...headers, "Auto-Submitted": "auto-generated" },
          },
          KEY,
        ],
      ]);
    },
  );

  it.each([
    "newsletter",
    "newsletter_test",
    "newsletter_confirmation",
    "newsletter_reply_check",
    "support_reply",
  ] as const)("refuses a %s that says it is automatic", (purpose) => {
    expect(() =>
      freeze(sender(), {
        purpose,
        email: { ...email, headers: { "Auto-Submitted": "auto-generated" } },
      }),
    ).toThrow("automatic");
  });

  it("refuses a message the provider call could not carry", () => {
    expect(() =>
      freeze(sender(), { email: { ...email, subject: "Two\nlines" } }),
    ).toThrow("one line");
  });

  it("refuses an address that is not the sender's own", () => {
    expect(() =>
      freeze(sender(), {
        email: { ...email, from: "Hope Mission <other@example.test>" },
      }),
    ).toThrow("own address");
  });

  it("refuses a message larger than the store takes", () => {
    expect(() =>
      freeze(sender(), { email: { ...email, html: "x".repeat(450_000) } }),
    ).toThrow("too large");
  });
});

describe("delivering a frozen message", () => {
  it("sends the stored message once, under its key, and records the answer", async () => {
    const from = sender();

    const { commands, deliver, deps, settled } = world(
      claimed(freeze(from)),
      from,
    );

    await expect(deliver()).resolves.toStrictEqual({
      recordId: RECORD,
      status: "sent",
      errorCode: null,
      messageId: "msg_1",
      called: true,
    });

    expect(deps.sendPreparedEmail.mock.calls).toStrictEqual([
      [API_KEY, email, KEY],
    ]);

    expect(commands.map(({ name }) => name)).toStrictEqual([
      "mail_frozen_claim",
      "mail_frozen_settle",
    ]);
    const { credential_sha256, key_id } = freeze(from).frozen;

    expect(commands[0]?.args).toStrictEqual({
      p_expected_tenant_id: TENANT,
      p_id: RECORD,
      p_environment: "preview",
      p_key_ids: [key_id],
      p_credential_sha256: credential_sha256,
    });
    expect(settled()).toStrictEqual({
      p_expected_tenant_id: TENANT,
      p_id: RECORD,
      p_call: 1,
      p_answer: "accepted",
      p_code: null,
      p_message_id: "msg_1",
      p_message: null,
    });
  });

  it("does nothing at all while the switch is off", async () => {
    const from = sender();
    const { commands, deliver, deps } = world(claimed(freeze(from)), from);
    deps.isEnabled.mockReturnValue(false);

    await expect(deliver()).resolves.toBeNull();

    expect(commands).toStrictEqual([]);
    expect(deps.readSender).not.toHaveBeenCalled();
    expect(deps.sendPreparedEmail).not.toHaveBeenCalled();
  });

  it("does not call the provider when another worker holds the message", async () => {
    const { deliver, deps, settled } = world(
      {
        id: RECORD,
        claimed: false,
        status: "submitting",
        error_code: null,
        message_id: null,
      },
      sender(),
    );

    await expect(deliver()).resolves.toMatchObject({
      status: "submitting",
      called: false,
    });

    expect(deps.sendPreparedEmail).not.toHaveBeenCalled();
    expect(deps.audit).not.toHaveBeenCalled();
    expect(settled()).toBeUndefined();
  });

  it("writes an audit entry when a restriction stopped the message", async () => {
    const { deliver, deps } = world(
      {
        id: RECORD,
        claimed: false,
        status: "suppressed",
        error_code: "suppressed",
        message_id: null,
        refused: {
          allowed: false,
          reason: "suppressed",
          suppression_type: "bounce",
        },
      },
      sender(),
    );

    await expect(deliver()).resolves.toMatchObject({
      status: "suppressed",
      errorCode: "suppressed",
      called: false,
    });

    expect(deps.sendPreparedEmail).not.toHaveBeenCalled();
    expect(deps.audit.mock.calls).toStrictEqual([
      [
        {
          recordId: RECORD,
          details: {
            source: "newsletter",
            channel: "email",
            reason: "suppressed",
            suppressionType: "bounce",
            recordId: RECORD,
          },
        },
      ],
    ]);
  });

  it("removes addresses from what the provider said", async () => {
    const from = sender();

    const { deliver, settled } = world(claimed(freeze(from)), from, {
      answer: "refused",
      code: "missing_required_field",
      message: "ana@example.test is not valid",
    });

    await deliver();

    expect(settled()).toMatchObject({
      p_answer: "refused",
      p_code: "missing_required_field",
      p_message_id: null,
    });

    expect(JSON.stringify(settled())).not.toContain("ana@example.test");
  });

  it("raises when the provider's answer cannot be recorded", async () => {
    const from = sender();
    const { deps } = world(claimed(freeze(from)), from);
    const mail = claimed(freeze(from));

    const client = createFakeSupabaseClient(async (input) =>
      postgrestRequestUrl(input).pathname.endsWith("mail_frozen_claim")
        ? Response.json(mail)
        : Response.json(
            { code: "57014", message: "canceled" },
            { status: 500 },
          ),
    );

    await expect(
      deliverFrozenMail(
        client,
        { tenantId: TENANT, recordId: RECORD, purpose: "newsletter" },
        deps,
      ),
    ).rejects.toThrow("canceled");

    expect(deps.sendPreparedEmail).toHaveBeenCalledOnce();
  });
});

describe("a stored message that does not belong here", () => {
  const other = "0f000000-0000-4000-8000-000000000009";

  const refusal = (p_code: string) => ({
    p_expected_tenant_id: TENANT,
    p_id: RECORD,
    p_call: 1,
    p_answer: "refused",
    p_code,
    p_message_id: null,
    p_message: null,
  });

  it.each<[string, JsonObject, JsonObject]>([
    ["another source", { source_id: other }, {}],
    ["another recipient", { recipient_id: other }, {}],
    ["another purpose", { purpose: "support_reply" }, {}],
    ["another stored row", {}, { id: other }],
    ["another recipient revision", {}, { recipient_ref: "member:8" }],
    ["another profile revision", {}, { profile_ref: "profile:4" }],
    ["another artifact version", {}, { artifact_version: "update@3" }],
    ["another renderer version", {}, { renderer_version: "message@2" }],
    ["another envelope version", {}, { envelope_version: "sealed_request@2" }],
    ["another digest", {}, { request_sha256: "0".repeat(64) }],
    ["a key nobody holds", {}, { key_id: "gone" }],
    ["a damaged value", {}, { sealed: "v2:broken" }],
  ])("does not open for %s", async (_name, change, frozenChange) => {
    const from = sender();

    const { deliver, deps, settled } = world(
      claimed(freeze(from), change, frozenChange),
      from,
    );

    await expect(deliver()).resolves.toMatchObject({ called: false });
    expect(deps.sendPreparedEmail).not.toHaveBeenCalled();
    expect(settled()).toStrictEqual(refusal("material_unreadable"));
  });

  it("does not open for another organization", async () => {
    const from = sender();
    const { deliver, deps, settled } = world(claimed(freeze(from)), from);

    await deliver(other);

    expect(deps.sendPreparedEmail).not.toHaveBeenCalled();
    expect(settled()).toStrictEqual({
      ...refusal("material_unreadable"),
      p_expected_tenant_id: other,
    });
  });

  it("does not open in another environment", async () => {
    const from = sender();
    const { deliver, deps, settled } = world(claimed(freeze(from)), from);
    vi.stubEnv("VERCEL_ENV", "production");

    await deliver();
    expect(deps.sendPreparedEmail).not.toHaveBeenCalled();
    expect(settled()).toStrictEqual(refusal("material_unreadable"));
  });

  it("does not leave for an address other than the checked one", async () => {
    const from = sender();

    const { deliver, deps, settled } = world(
      claimed(freeze(from), { recipient_email: "moved@example.test" }),
      from,
    );

    await expect(deliver()).resolves.toMatchObject({ called: false });
    expect(deps.sendPreparedEmail).not.toHaveBeenCalled();
    expect(settled()).toStrictEqual(refusal("recipient_changed"));
  });
});

describe("a worker that cannot send", () => {
  const held = {
    id: RECORD,
    claimed: false,
    status: "pending",
    error_code: "key_not_held",
    message_id: null,
  };

  it.each<[string, () => FrozenMailSender | null]>([
    ["there is no sender", () => null],
    ["the sender is not connected", () => sender({ is_connected: false })],
    [
      "the stored key is damaged",
      () => sender({ resend_api_key_encrypted: "v2:other" }),
    ],
    [
      "the stored key is empty",
      () => sender({ resend_api_key_encrypted: encryptResendApiKey("") }),
    ],
    [
      "the stored key is blank",
      () => sender({ resend_api_key_encrypted: encryptResendApiKey(" \n") }),
    ],
  ])("says so in its claim when %s", async (_name, from) => {
    const { commands, deliver, deps } = world(held, from());

    await expect(deliver()).resolves.toMatchObject({
      status: "pending",
      errorCode: "key_not_held",
      called: false,
    });
    expect(commands.map(({ args }) => args)).toStrictEqual([
      expect.objectContaining({ p_credential_sha256: null }),
    ]);
    expect(deps.sendPreparedEmail).not.toHaveBeenCalled();
  });

  it("claims nothing without an encryption key", async () => {
    const { commands, deliver } = world(held, sender());
    vi.stubEnv("RESEND_ENCRYPTION_KEY", "");

    await expect(deliver()).rejects.toThrow("RESEND_ENCRYPTION_KEY");
    expect(commands).toStrictEqual([]);
  });
});

describe("a changed encryption key", () => {
  it("still opens a message sealed under the previous key", async () => {
    const from = sender();
    const mail = claimed(freeze(from));

    vi.stubEnv(
      "RESEND_ENCRYPTION_KEY_PREVIOUS",
      process.env.RESEND_ENCRYPTION_KEY,
    );
    vi.stubEnv("RESEND_ENCRYPTION_KEY", newKey());

    const { deliver, deps } = world(mail, from);

    await expect(deliver()).resolves.toMatchObject({ called: true });
    expect(deps.sendPreparedEmail.mock.calls).toStrictEqual([
      [API_KEY, email, KEY],
    ]);
  });

  it("calls nobody once the old key is gone", async () => {
    const from = sender();
    const mail = claimed(freeze(from));

    vi.stubEnv("RESEND_ENCRYPTION_KEY", newKey());

    const { deliver, deps } = world(mail, from);

    await expect(deliver()).resolves.toMatchObject({ called: false });
    expect(deps.sendPreparedEmail).not.toHaveBeenCalled();
  });
});
