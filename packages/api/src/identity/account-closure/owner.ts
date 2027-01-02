import { createClient } from "@asym/database/supabase/server";
import { z } from "zod";

import { providerUnavailable } from "../../auth/sign-in-answers";
import type { ClosureOwner } from "../protected-links";

const claimsSchema = z.object({ sub: z.guid(), session_id: z.guid() });

export async function readOwner(): Promise<
  ClosureOwner | null | "unavailable"
> {
  try {
    const { auth } = await createClient(null);
    const live = await auth.getUser();

    if (live.error && providerUnavailable(live.error)) {
      return "unavailable";
    }

    if (!live.data.user) {
      return null;
    }

    const verified = await auth.getClaims();

    if (verified.error && providerUnavailable(verified.error)) {
      return "unavailable";
    }

    const claims = claimsSchema.safeParse(verified.data?.claims);

    return claims.success && claims.data.sub === live.data.user.id
      ? { userId: claims.data.sub, sessionId: claims.data.session_id }
      : null;
  } catch {
    return "unavailable";
  }
}
