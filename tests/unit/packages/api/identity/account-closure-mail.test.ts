import { randomBytes } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { encryptResendApiKey } from "../../../../../packages/api/src/email/crypto";
import { closureConnection } from "../../../../../packages/api/src/identity/account-closure/connection";
import { closureCodeMail } from "../../../../../packages/api/src/identity/account-closure/mail";

vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://project.example.test");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "closure-mail-service");
  vi.stubEnv("RESEND_BASE_URL", "https://api.resend.com");
  vi.stubEnv("ACCOUNT_CLOSURE_ENABLED", "true");
});

const TENANT = "1f1e2d3c-4b5a-4968-8776-655443322110";
const MEMBERSHIP = "b0b0b0b0-0000-4000-8000-0000000000b1";
const USER = "6b2a1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d";
const REQUEST = "0c9b8a7d-6e5f-4a3b-9c2d-1e0f9a8b7c6d";
const RECORD = "aaaaaaaa-0000-4000-8000-0000000000a1";
const MAILBOX = "person@example.test";
const CODE = "12345678";

const opened = z.object({
  p_expected_tenant_id: z.string(),
  p_source_id: z.string(),
  p_request: z.looseObject({
    purpose: z.string(),
    source_kind: z.string(),
    source_id: z.string(),
    recipient_kind: z.string(),
    recipient_id: z.string(),
    submission_key: z.string(),
    metadata: z.record(z.string(), z.unknown()),
  }),
});

const submitted = z.object({ to: z.array(z.string()), text: z.string() });

const answers = new Map<string, () => Response>();
const commands: { name: string; body: string }[] = [];
const mailed: z.infer<typeof submitted>[] = [];
const logged = vi.fn<(...words: unknown[]) => void>();

const refused = () =>
  Response.json(
    { code: "42501", message: "mail_anchor_not_found" },
    { status: 400 },
  );

async function transport(input: RequestInfo | URL, init?: RequestInit) {
  const request = new Request(input, init);
  const { origin, pathname } = new URL(request.url);
  const body = await request.text();

  if (origin === "https://api.resend.com") {
    mailed.push(submitted.parse(JSON.parse(body)));

    return Response.json({ id: "provider-message" });
  }

  if (origin !== "https://project.example.test") {
    throw new Error(`Unexpected origin: ${origin}`);
  }

  const name = pathname.slice(pathname.lastIndexOf("/") + 1);
  commands.push({ name, body });
  const answer = answers.get(name);

  if (!answer) {
    throw new Error(`Unexpected request: ${pathname}`);
  }

  return answer();
}

function deliver(mailbox = MAILBOX) {
  const connection = closureConnection();

  if (!connection) {
    throw new Error("Closing an account is off");
  }

  return connection.mail.deliver(
    {
      tenantId: TENANT,
      membershipId: MEMBERSHIP,
      requestId: REQUEST,
      userId: USER,
      mailbox,
    },
    closureCodeMail(CODE),
  );
}

beforeEach(() => {
  vi.stubEnv("RESEND_ENCRYPTION_KEY", randomBytes(32).toString("base64url"));
  vi.stubGlobal("fetch", transport);

  for (const method of ["error", "warn", "info", "log"] as const) {
    vi.spyOn(console, method).mockImplementation(logged);
  }

  logged.mockReset();
  commands.length = 0;
  mailed.length = 0;
  answers.clear();

  const sender = encryptResendApiKey("fixture-not-a-key");
  answers.set("mail_suppression_key", () => Response.json(MAILBOX));
  answers.set("email_suppressions", () => Response.json([]));
  answers.set("mail_read_tenant_sender", () =>
    Response.json({
      id: "sender",
      tenant_id: TENANT,
      is_connected: true,
      domain_authenticated: true,
      default_from_email: "accounts@example.test",
      default_from_name: "Fixture Mission",
      reply_to_email: null,
      resend_api_key_encrypted: sender,
    }),
  );
  answers.set("mail_delivery_open_anchored", () =>
    Response.json({ id: RECORD, status: "pending", created: true }),
  );
  answers.set("mail_delivery_claim_anchored", () =>
    Response.json({
      id: RECORD,
      status: "submitting",
      claimed: true,
      claimed_at: "2027-01-01T12:00:00+00:00",
    }),
  );
  answers.set("mail_delivery_settle_anchored", () =>
    Response.json({ id: RECORD, status: "sent" }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the release switch of closing an account (AL-2683)", () => {
  it.each([undefined, "", "false"])("is off for %j", async (value) => {
    vi.stubEnv("ACCOUNT_CLOSURE_ENABLED", value);
    vi.resetModules();

    const shipped =
      await import("../../../../../packages/api/src/identity/account-closure/connection");

    expect(shipped.closureConnection()).toBeNull();
  });

  it("connects once it is on", () => {
    expect(closureConnection()).not.toBeNull();
  });
});

describe("the mail with the closure code (AL-2683, ADR-0239)", () => {
  it("goes to the given mailbox under its own purpose, from the person's own membership", async () => {
    await expect(deliver()).resolves.toEqual({ status: "sent" });

    expect(mailed).toEqual([
      { to: [MAILBOX], text: closureCodeMail(CODE).text },
    ]);

    const open = commands.find(
      ({ name }) => name === "mail_delivery_open_anchored",
    );

    expect(opened.parse(JSON.parse(open?.body ?? "null"))).toMatchObject({
      p_expected_tenant_id: TENANT,
      p_source_id: MEMBERSHIP,
      p_request: {
        purpose: "auth_account_closure",
        source_kind: "auth_request",
        source_id: MEMBERSHIP,
        recipient_kind: "login",
        recipient_id: USER,
        submission_key: `auth/${TENANT}/${REQUEST}/auth_account_closure`,
        metadata: { source: "auth_mail", anchor_kind: "membership" },
      },
    });
  });

  it("writes neither the mailbox nor the code to the mail record or the logs", async () => {
    await deliver();

    const written = commands
      .flatMap(({ name, body }) =>
        name.startsWith("mail_delivery_") ? [body] : [],
      )
      .join("\n");

    for (const secret of [MAILBOX, CODE, "1234 5678"]) {
      expect(written).not.toContain(secret);
    }

    expect(logged).not.toHaveBeenCalled();
  });

  it("never mails the generated address of a donor login", async () => {
    await expect(
      deliver(`${"a".repeat(32)}@donor-login.invalid`),
    ).resolves.toEqual({ status: "not_sent" });
    expect(mailed).toEqual([]);
  });

  it.each(["mail_delivery_open_anchored", "mail_delivery_claim_anchored"])(
    "says not sent when %s refuses, because the provider was never called",
    async (command) => {
      answers.set(command, refused);
      await expect(deliver()).resolves.toEqual({ status: "not_sent" });
      expect(mailed).toEqual([]);
      expect(logged.mock.calls).toEqual([
        ["[auth] account_closure_mail_unavailable"],
      ]);
    },
  );

  it("stays uncertain when the provider was called but the result was not recorded", async () => {
    answers.set("mail_delivery_settle_anchored", refused);
    await expect(deliver()).resolves.toEqual({ status: "unknown" });
    expect(mailed).toHaveLength(1);
    expect(logged.mock.calls).toEqual([
      ["[auth] account_closure_mail_unavailable"],
    ]);
  });
});
