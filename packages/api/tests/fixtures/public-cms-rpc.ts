import { vi } from "vitest";
import { z } from "zod";

import {
  FAKE_SUPABASE_URL,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "./fake-supabase-client";

const rpcArgsSchema = z.record(z.string(), z.string());

export type PublicCmsRpc = {
  answer: { data: unknown; error: unknown };
  stalled: boolean;
  calls: { fn: string; args: Record<string, string> }[];
  signals: AbortSignal[];
};

export function stubPublicCmsRpc(data: unknown[]): PublicCmsRpc {
  const state: PublicCmsRpc = {
    answer: { data, error: null },
    stalled: false,
    calls: [],
    signals: [],
  };

  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", FAKE_SUPABASE_URL);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", undefined);
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const fn = postgrestRequestUrl(input).pathname.replace(
        /^\/rest\/v1\/rpc\//,
        "",
      );

      const args = await parsePostgrestJsonBody(init, rpcArgsSchema);
      state.calls.push({ fn, args });

      if (init?.signal) {
        state.signals.push(init.signal);
      }

      if (state.stalled) {
        return await Promise.race([]);
      }

      if (state.answer.error !== null && state.answer.error !== undefined) {
        return Response.json(state.answer.error, { status: 500 });
      }

      return Response.json(state.answer.data);
    },
  );

  return state;
}

export function restorePublicCmsRpc() {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
}
