import { z } from "zod";

import {
  createRequestSessionClient,
  requestCarriesSupabaseSession,
} from "./request-session-client";

import type { RequestScope } from "@asym/database/request-scope-headers";

type OperatorSessionResponse = {
  data: unknown;
  error: { code?: string; message: string } | null;
};

/** The part of a Supabase client the check uses. */
export interface OperatorCheckClient {
  rpc: (
    fn: "platform_operator_session",
  ) => PromiseLike<OperatorSessionResponse>;
}

const platformOperatorSessionSchema = z.object({
  operator_id: z.string(),
});

export function parsePlatformOperatorSession({
  data,
  error,
}: OperatorSessionResponse): { operatorId: string } | null {
  if (error) {
    if (error.code === "42501") {
      return null;
    }

    throw new Error(`The platform operator check failed: ${error.message}`);
  }

  const parsed = platformOperatorSessionSchema.safeParse(data);

  if (!parsed.success) {
    return null;
  }

  return { operatorId: parsed.data.operator_id };
}

/**
 * The shared operator check (plan 5.4, 5.5; AL-2675 WP2c), run in the
 * database on the caller's own token: `public.platform_operator_session()`
 * passes a caller on the platform operator list whose session passed a second
 * factor (`aal2`), and refuses anyone else with 42501. Server code that acts
 * for an operator outside the database asks this first; the session's own
 * claims and the profile's role decide nothing.
 *
 * Returns false when the request carries no Supabase session, without asking
 * the database (it would arrive as `anon`, to whom the function is not
 * granted; review WC3), and when the database refuses. Returns true only when
 * the database returns the caller's own login. Any other failure throws, so a
 * broken check never admits anyone.
 */
export async function confirmPlatformOperator(input: {
  request: Request;
  userId: string;
  scope: RequestScope | null;
  client?: OperatorCheckClient;
}): Promise<boolean> {
  if (!requestCarriesSupabaseSession(input.request)) {
    return false;
  }

  const client =
    input.client ??
    (await createRequestSessionClient(input.request, input.scope));

  const response = await client.rpc("platform_operator_session");
  const operator = parsePlatformOperatorSession(response);

  return operator !== null && operator.operatorId === input.userId;
}
