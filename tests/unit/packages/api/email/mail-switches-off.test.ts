import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ReceivingPorts } from "../../../../../packages/api/src/email/receiving/operations";
import { createFakeSupabaseClient } from "../../../../../packages/api/tests/fixtures/fake-supabase-client";

const SWITCHES = [
  "RESEND_RECEIVING_ENABLED",
  "REPLY_CHECK_SENDING_ENABLED",
  "SUPPORT_REPLY_SENDING_ENABLED",
  "SUPPORT_REQUESTS_ENABLED",
  "SUPPORT_ADDRESS_SETUP_ENABLED",
] as const;

const PERSON = {
  tenantId: "0a000000-0000-4000-8000-000000000001",
  membershipId: "0a000000-0000-4000-8000-000000000002",
  actorUserId: "0a000000-0000-4000-8000-000000000003",
};

const provider = vi.fn<typeof fetch>(async () => Response.json({}));
const database = vi.fn<typeof fetch>(async () => Response.json([]));
const client = createFakeSupabaseClient(database);

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("fetch", provider);
  provider.mockClear();
  database.mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe.each([undefined, "", "false"])("with every switch at %j", (value) => {
  beforeEach(() => {
    for (const name of SWITCHES) {
      vi.stubEnv(name, value);
    }
  });

  it("is off everywhere", async () => {
    const { isReceivingOn } =
      await import("../../../../../packages/api/src/email/receiving/switch");

    const { isFrozenMailOn } =
      await import("../../../../../packages/api/src/email/frozen-mail-switch");

    const { takesRequests } =
      await import("../../../../../packages/api/src/admin/support-hub/recorded-request");

    const { setsUpAddresses } =
      await import("../../../../../packages/api/src/admin/support-hub/address-setup");

    expect({
      receiving: isReceivingOn(),
      mailboxCheck: isFrozenMailOn("reply_mailbox_check"),
      routeCheck: isFrozenMailOn("reply_route_check"),
      supportReply: isFrozenMailOn("support_reply"),
      requests: takesRequests(),
      addressSetup: setsUpAddresses(),
    }).toEqual({
      receiving: false,
      mailboxCheck: false,
      routeCheck: false,
      supportReply: false,
      requests: false,
      addressSetup: false,
    });
  });

  it("asks neither the mail provider nor the database for mail to send", async () => {
    const { retryFrozenMail } =
      await import("../../../../../packages/api/src/email/frozen-mail-schedule");

    const { isFrozenMailOn } =
      await import("../../../../../packages/api/src/email/frozen-mail-switch");

    for (const purpose of [
      "support_reply",
      "reply_mailbox_check",
      "reply_route_check",
    ] as const) {
      await expect(
        retryFrozenMail(client, purpose, {
          isEnabled: isFrozenMailOn,
          readSender: async () => null,
          sendPreparedEmail: async () => {
            throw new Error("Nothing may be sent");
          },
          audit: async () => undefined,
        }),
      ).resolves.toEqual({ listed: 0, called: 0, sent: 0, failures: 0 });
    }

    expect(database).not.toHaveBeenCalled();
    expect(provider).not.toHaveBeenCalled();
  });

  it("sets up no receiving and takes no signed call", async () => {
    const { receivingOperations } =
      await import("../../../../../packages/api/src/email/receiving/operations");

    const { receivingIngressOperations } =
      await import("../../../../../packages/api/src/email/receiving/ingress");

    const readSender = vi.fn(async () => null);
    const readDomain = vi.fn<ReceivingPorts["readDomain"]>();
    const readAccount = vi.fn<ReceivingPorts["readAccount"]>();

    const handOver = vi.fn(async () => {
      throw new Error("Nothing may be handed over");
    });

    const operations = receivingOperations({
      client: () => client,
      readDomain,
      readAccount,
      readSender,
    });

    await expect(
      operations.saveKey(PERSON, { revision: 0, key: "re_never_used" }),
    ).resolves.toEqual({ outcome: "off" });
    await expect(operations.check(PERSON, 0)).resolves.toEqual({
      outcome: "off",
    });
    await expect(
      operations.checkDomain(PERSON, "in.example.org"),
    ).resolves.toEqual({ outcome: "off" });
    await expect(
      receivingIngressOperations({ client: () => client, handOver }).take({
        addressId: PERSON.tenantId,
        eventId: "evt_1",
        headers: {
          "svix-id": "msg_1",
          "svix-timestamp": "1",
          "svix-signature": "v1,none",
        },
        body: "{}",
      }),
    ).resolves.toEqual({ outcome: "unavailable", code: "receiving_off" });

    expect(readSender).not.toHaveBeenCalled();
    expect(readDomain).not.toHaveBeenCalled();
    expect(readAccount).not.toHaveBeenCalled();
    expect(handOver).not.toHaveBeenCalled();
    expect(database).not.toHaveBeenCalled();
    expect(provider).not.toHaveBeenCalled();
  });
});
