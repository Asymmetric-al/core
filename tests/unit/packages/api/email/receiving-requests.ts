import { beforeEach, vi } from "vitest";
import { z } from "zod";

import { sealReceivingSecret } from "../../../../../packages/api/src/email/receiving/sealing";
import { mailCaller, mailRequests, sessionRequests } from "./mail-requests";

import type { JsonObject } from "@asym/database/types";

export const RECEIVING_KEY = "re_local_receiving_fixture";
export const KEY_ID = "60000000-0000-4000-8000-000000000001";

export const CALLER = {
  p_membership_id: mailCaller.assignmentId,
  p_actor_user_id: mailCaller.userId,
  p_environment: "local",
};

const DATABASE = "http://127.0.0.1:54321/rest/v1/rpc/";
const SERVICE = "connection-fixture";
const commandBody = z.record(z.string(), z.json());

const session = sessionRequests(async () => {
  throw new Error("Unexpected request with the person's session");
});

type Command = (name: string, args: JsonObject) => Response;

type Read = (url: URL) => Response;

export function receivingRequests(caller = session) {
  const transport = mailRequests();

  const command = vi.fn<Command>();
  const read = vi.fn<Read>();

  beforeEach(() => {
    vi.stubEnv("RESEND_ENCRYPTION_KEY", "fixture-encryption");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SERVICE);
    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("VERCEL_TARGET_ENV", "");
    command.mockReset();
    read.mockReset();
    command.mockImplementation((name) => {
      throw new Error(`Unexpected command ${name}`);
    });
    read.mockImplementation(({ pathname }) => {
      throw new Error(`Unexpected read ${pathname}`);
    });
    transport.mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      const token = request.headers.get("authorization");

      if (request.url.startsWith("https://api.resend.com/")) {
        if (request.method !== "GET" || token !== `Bearer ${RECEIVING_KEY}`) {
          throw new Error("Resend may only be read, with the receiving key");
        }

        return read(new URL(request.url));
      }

      if (token === `Bearer ${SERVICE}`) {
        if (request.method !== "POST" || !request.url.startsWith(DATABASE)) {
          throw new Error("The server may only run commands");
        }

        return command(
          request.url.slice(DATABASE.length),
          commandBody.parse(await request.json()),
        );
      }

      return await caller(request);
    });
  });

  return { command, read };
}

type SecretPlace = Parameters<typeof sealReceivingSecret>[1];

function sealedSecret(plain: string, place: Partial<SecretPlace>) {
  const { id, ...rest } = {
    id: KEY_ID,
    tenantId: mailCaller.tenantId,
    environment: "local",
    purpose: "receiving_key",
    ...place,
  } satisfies SecretPlace;

  const { sealed, keyId } = sealReceivingSecret(plain, { id, ...rest });

  return { id, sealed, key_id: keyId };
}

export const sealedKey = (plain = RECEIVING_KEY, environment = "local") =>
  sealedSecret(plain, { environment });

export const sealedSigningSecret = (plain: string, id: string) =>
  sealedSecret(plain, { purpose: "signing_secret", id });
