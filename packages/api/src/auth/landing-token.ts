import type { ProviderToken } from "./auth-links";

export type LandingToken =
  | { readonly status: "ready"; readonly tokenHash: string }
  | { readonly status: "refused" }
  | { readonly status: "unavailable" };

export function landingToken(
  token: ProviderToken | null | "unavailable",
): LandingToken {
  if (token === "unavailable") {
    return { status: token };
  }

  return token
    ? { status: "ready", tokenHash: token.tokenHash }
    : { status: "refused" };
}
