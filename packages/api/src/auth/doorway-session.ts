import { z } from "zod";

import {
  confirmedLoginAddress,
  generateProviderToken,
  redeemProviderToken,
} from "./auth-links";
import { openWithLanding, sealWithLanding } from "./link-seal";
import type { LinkContext } from "./link-seal";
import {
  stashProtectedLandingSession,
  openProtectedLanding,
} from "../identity/protected-links";
import type { LandingKey } from "../identity/protected-links";

export type Tokens = { access_token: string; refresh_token: string };

const stashSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  credential: z.string().min(1),
});

type Stash = z.infer<typeof stashSchema>;

export function readStash(
  sealed: Buffer,
  landingId: string,
  link: LinkContext,
): Stash | null {
  const text = openWithLanding(sealed, landingId, link);

  if (!text) {
    return null;
  }

  try {
    const parsed = stashSchema.safeParse(JSON.parse(text));

    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function resumeConfirmation(
  userId: string,
  visitor: string | null,
) {
  const address = await confirmedLoginAddress(userId);

  if (address === "unavailable") {
    return address;
  }

  if (!address.email) {
    return "refused";
  }

  const token = await generateProviderToken("recovery", address.email, visitor);

  if (token === "unavailable") {
    return token;
  }

  if (!token || token.userId !== userId) {
    return "refused";
  }

  return await redeemProviderToken("recovery", token.tokenHash, visitor);
}

export function prepareSessionStash(input: {
  landingId: string;
  link: LinkContext;
  key: LandingKey;
  kind: string;
  recipientUserId: string;
  tokens: Tokens;
  credential: string;
}) {
  const { key, kind, recipientUserId, tokens, credential } = input;

  const sealed = sealWithLanding(
    JSON.stringify({
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token,
      credential,
    }),
    input.landingId,
    input.link,
  );

  let uncertain = false;

  return async (): Promise<boolean | "unavailable"> => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const kept = await stashProtectedLandingSession(
          key,
          kind,
          recipientUserId,
          sealed,
        );

        if (kept || !uncertain) {
          return kept;
        }

        const read = await openProtectedLanding(key, kind);

        return (
          read.status === "session" &&
          read.recipientUserId === recipientUserId &&
          read.sealed.equals(sealed)
        );
      } catch {
        uncertain = true;
      }
    }

    console.error(`[auth] ${kind}_session_not_stashed`);

    return "unavailable";
  };
}
