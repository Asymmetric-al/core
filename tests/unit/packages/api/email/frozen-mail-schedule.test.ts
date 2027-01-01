import { randomBytes } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { JsonObject } from "@asym/database/types";

import type { FrozenMailDependencies } from "../../../../../packages/api/src/email/frozen-mail";
import { retryFrozenMail } from "../../../../../packages/api/src/email/frozen-mail-schedule";
import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";

const TENANT = "0a000000-0000-4000-8000-000000000001";
const FIRST = "0b000000-0000-4000-8000-000000000001";
const SECOND = "0b000000-0000-4000-8000-000000000002";

function world(
  isOn: boolean,
  { list = [FIRST, SECOND] }: { list?: string[] | null } = {},
) {
  const commands: { name: string; args: JsonObject }[] = [];

  const client = createFakeSupabaseClient(async (input, init) => {
    const name = postgrestRequestUrl(input).pathname.split("/").at(-1) ?? "";

    const args = await parsePostgrestJsonBody(
      init,
      z.record(z.string(), z.json()),
    );

    commands.push({ name, args });

    if (name === "mail_frozen_due") {
      return list
        ? Response.json({
            rows: list.map((id) => ({ id, tenant_id: TENANT })),
          })
        : Response.json(
            {
              code: "42501",
              message: "permission denied for function mail_frozen_due",
            },
            { status: 403 },
          );
    }

    return args.p_id === FIRST
      ? Response.json(
          { code: "57014", message: "canceled for ana@example.test" },
          { status: 500 },
        )
      : Response.json({
          id: SECOND,
          claimed: false,
          status: "sent",
          error_code: null,
          message_id: "msg_2",
        });
  });

  const deps: FrozenMailDependencies = {
    isEnabled: () => isOn,
    readSender: async () => null,
    sendPreparedEmail: vi.fn<FrozenMailDependencies["sendPreparedEmail"]>(),
    audit: async () => undefined,
  };

  return { client, commands, deps };
}

beforeEach(() => {
  vi.stubEnv("RESEND_ENCRYPTION_KEY", randomBytes(32).toString("base64url"));
  vi.stubEnv("RESEND_ENCRYPTION_KEY_PREVIOUS", "");
  vi.stubEnv("VERCEL_ENV", "preview");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("the schedule of finished messages", () => {
  it("reports a list it could not get, and calls nothing", async () => {
    const { client, commands, deps } = world(true, { list: null });

    await expect(
      retryFrozenMail(client, "support_reply", deps),
    ).rejects.toThrow("permission denied for function mail_frozen_due");
    expect(commands).toHaveLength(1);
  });

  it("does not even look while the switch is off", async () => {
    const { client, commands, deps } = world(false);

    await expect(
      retryFrozenMail(client, "support_reply", deps),
    ).resolves.toEqual({ listed: 0, called: 0, sent: 0, failures: 0 });
    expect(commands).toEqual([]);
  });

  it.each(["reply_mailbox_check", "reply_route_check"] as const)(
    "looks for the mails of %s under the check itself",
    async (purpose) => {
      vi.spyOn(console, "warn").mockReturnValue();
      const { client, commands, deps } = world(true);
      await retryFrozenMail(client, purpose, deps);

      expect(commands[0]?.args).toMatchObject({
        p_purpose: purpose,
        p_source_kind: purpose,
      });
    },
  );

  it("goes on after a message it could not take up, and names no address", async () => {
    const warned = vi.spyOn(console, "warn").mockReturnValue();
    const { client, commands, deps } = world(true);

    await expect(
      retryFrozenMail(client, "support_reply", deps),
    ).resolves.toEqual({ listed: 2, called: 0, sent: 0, failures: 1 });
    expect(commands.map(({ name }) => name)).toEqual([
      "mail_frozen_due",
      "mail_frozen_claim",
      "mail_frozen_claim",
    ]);
    expect(commands[0]?.args).toEqual({
      p_environment: "preview",
      p_key_ids: commands[1]?.args.p_key_ids,
      p_limit: 25,
      p_purpose: "support_reply",
      p_source_kind: "support_reply",
    });
    expect(commands[0]?.args.p_key_ids).toHaveLength(1);
    expect(warned).toHaveBeenCalledOnce();
    expect(JSON.stringify(warned.mock.calls)).not.toContain("ana@example.test");
  });
});

async function switchWith(value: string | undefined) {
  vi.resetModules();
  vi.stubEnv("SUPPORT_REPLY_SENDING_ENABLED", value);

  return await import("../../../../../packages/api/src/email/frozen-mail-switch");
}

describe.each(["reply_mailbox_check", "reply_route_check"] as const)(
  "the %s switch",
  (purpose) => {
    it.each([undefined, "false", "true"])(
      "requires an explicit check-mail setting (%s)",
      async (value) => {
        vi.stubEnv("REPLY_CHECK_SENDING_ENABLED", value);
        const { isFrozenMailOn } = await switchWith("false");

        expect(isFrozenMailOn(purpose)).toBe(value === "true");
        expect(isFrozenMailOn("support_reply")).toBe(false);
      },
    );
  },
);

describe("the switch of each purpose", () => {
  it.each([
    [undefined, false],
    ["", false],
    ["false", false],
    ["true", true],
  ])("reads %j as %s", async (value, isOn) => {
    const { isFrozenMailOn } = await switchWith(value);

    expect(isFrozenMailOn("support_reply")).toBe(isOn);
  });

  it("does not switch another purpose on", async () => {
    const { isFrozenMailOn } = await switchWith("true");

    expect(isFrozenMailOn("newsletter")).toBe(false);
    expect(isFrozenMailOn("newsletter_test")).toBe(false);
  });
});
