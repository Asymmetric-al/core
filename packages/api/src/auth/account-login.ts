import { generateProviderToken } from "./auth-links";
import type { ProviderToken } from "./auth-links";

export const loginAddressAt = (_tenantId: string, mailbox: string): string =>
  mailbox;

export async function donorLogin(
  tenantId: string,
  mailbox: string,
  visitor: string | null,
): Promise<ProviderToken | "refused" | "unavailable"> {
  const mint = () =>
    generateProviderToken(
      "magiclink",
      loginAddressAt(tenantId, mailbox),
      visitor,
    );

  const token = await mint();
  const minted = token === "unavailable" ? await mint() : token;

  return minted ?? "refused";
}
