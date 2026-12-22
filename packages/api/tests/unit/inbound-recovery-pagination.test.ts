import { expect, test } from "vitest";
import { z } from "zod";

import { recoverInboundReplies } from "../../src/email/inbound-recovery";
import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../fixtures/fake-supabase-client";

import type { listReceivedEmails } from "@asym/email";

type ReceivedMail = Awaited<
  ReturnType<typeof listReceivedEmails>
>["messages"][number];

const tenant = "11111111-1111-4111-8111-111111111111";
const verifiedAt = "2026-06-11T00:00:00.000Z";

const storedBody = z.object({
  p_message: z.looseObject({ resend_email_id: z.string() }),
});

function receivedMail(count: number): ReceivedMail[] {
  const now = Date.now();

  return Array.from({ length: count }, (_, index) => ({
    id: `mail_${index}`,
    message_id: `<mail_${index}@example.org>`,
    from: "sender@example.org",
    to: ["team@example.org"],
    cc: null,
    bcc: null,
    subject: `Hello ${index}`,
    received_for: [],
    created_at: new Date(now - index * 60_000).toISOString(),
    reply_to: null,
    attachments: [],
  }));
}

function recoveryHarness() {
  const stored: string[] = [];
  const dispatched: string[] = [];

  const client = createFakeSupabaseClient(async (input, init) => {
    const url = postgrestRequestUrl(input);

    if (url.pathname !== "/rest/v1/rpc/mail_inbound_store") {
      throw new Error(`Unexpected request ${url.pathname}`);
    }

    const body = await parsePostgrestJsonBody(init, storedBody);
    const emailId = body.p_message.resend_email_id;
    stored.push(emailId);

    return Response.json({
      stored: true,
      tenant_id: tenant,
      id: `row_${emailId}`,
    });
  });

  return {
    client,
    stored,
    dispatched,
    deps: {
      isInboundTenantActive: async () => true,
      dispatchInboundMessage: async (
        _client: unknown,
        _tenant: string,
        rowId: string,
      ) => {
        dispatched.push(rowId);

        return { outcome: "held" as const };
      },
    },
  };
}

test("recovers every in-window message the listing returns, beyond 25", async () => {
  const harness = recoveryHarness();
  const mail = receivedMail(30);

  await expect(
    recoverInboundReplies(
      harness.client,
      tenant,
      verifiedAt,
      "unused",
      undefined,
      {
        ...harness.deps,
        listReceivedEmails: async () => ({ messages: mail, complete: true }),
      },
    ),
  ).resolves.toBe("recovered");
  expect(harness.stored).toEqual(mail.map((row) => row.id));
  expect(harness.dispatched).toHaveLength(30);
});

test("refuses recovered when the provider listing is incomplete", async () => {
  const harness = recoveryHarness();
  const mail = receivedMail(3);

  await expect(
    recoverInboundReplies(
      harness.client,
      tenant,
      verifiedAt,
      "unused",
      undefined,
      {
        ...harness.deps,
        listReceivedEmails: async () => ({ messages: mail, complete: false }),
      },
    ),
  ).rejects.toThrow("Inbound recovery incomplete");
  expect(harness.stored).toEqual(mail.map((row) => row.id));
});

test("asks the provider for the recovery window, not a fixed page size", async () => {
  const harness = recoveryHarness();
  const windows: number[] = [];
  const before = Date.now();

  await recoverInboundReplies(
    harness.client,
    tenant,
    verifiedAt,
    "unused",
    undefined,
    {
      ...harness.deps,
      listReceivedEmails: async (_key, options) => {
        windows.push(options.receivedSince);

        return { messages: [], complete: true };
      },
    },
  );

  const sevenDays = 7 * 24 * 60 * 60 * 1000;
  expect(windows).toHaveLength(1);
  expect(windows[0]).toBeGreaterThanOrEqual(before - sevenDays);
  expect(windows[0]).toBeLessThanOrEqual(Date.now() - sevenDays);
});
