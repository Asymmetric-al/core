import type { MailAddress, ProviderAddress } from "@asym/auth/login-mailbox";

import { generateProviderToken } from "./auth-links";
import type { ProviderToken } from "./auth-links";
import { reserveDonorLogin } from "../identity/protected-links";
import type { LoginAnchor } from "../identity/protected-links";

export { readLoginAddress as loginAddressAt } from "../identity/protected-links";

type DonorLogin = ProviderToken | "refused" | "unavailable";

async function openDonorLogin(
  anchor: LoginAnchor,
  mailbox: MailAddress,
  visitor: string | null,
): Promise<DonorLogin | null> {
  let address: ProviderAddress | null;

  try {
    address = await reserveDonorLogin(anchor, mailbox);
  } catch {
    return "unavailable";
  }

  if (address === null) {
    return null;
  }

  return (
    (await generateProviderToken("magiclink", address, visitor)) ?? "refused"
  );
}

export async function donorLogin(
  anchor: LoginAnchor,
  mailbox: MailAddress,
  visitor: string | null,
): Promise<DonorLogin> {
  const first = await openDonorLogin(anchor, mailbox, visitor);

  if (first === null) {
    return "refused";
  }

  if (first !== "refused" && first !== "unavailable") {
    return first;
  }

  return (await openDonorLogin(anchor, mailbox, visitor)) ?? "refused";
}
