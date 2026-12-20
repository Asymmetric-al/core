import { vi } from "vitest";

import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";

export type EveRpcReply = {
  data: unknown;
  error: { message: string; code?: string; hint?: string } | null;
};

export function eveRpcClient(...replies: EveRpcReply[]) {
  const client = createFakeSupabaseClient(async (input) => {
    const { pathname } = postgrestRequestUrl(input);
    const reply = replies.shift();

    if (!pathname.startsWith("/rest/v1/rpc/") || !reply) {
      throw new Error(`Unexpected database request ${pathname}`);
    }

    return reply.error === null
      ? Response.json(reply.data)
      : Response.json(reply.error, { status: 400 });
  });

  const rpc = vi.spyOn(client, "rpc");

  return { client, rpc };
}
