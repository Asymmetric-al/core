import { appBasePath } from "@asym/database/app-base-path";

import { generateProviderToken } from "./auth-links";
import { claimAfterLink } from "./claim-after-link";
import { passwordLandingProducer } from "./doorway-password";
import { readOrganizationName } from "./organization-name";
import { endEntryGift, entryGiftCheckout } from "./website-hand-off";
import { linkNamesGivingHistory } from "../identity/protected-links";

async function mailNamedGivingHistory(
  selector: string,
): Promise<boolean | null> {
  try {
    return await linkNamesGivingHistory(selector);
  } catch {
    return null;
  }
}

export const registrationProducer = passwordLandingProducer({
  kind: "registration",
  tokenKind: "signup",
  title: "Finish creating your account",
  async message(context) {
    const [name, both] = await Promise.all([
      readOrganizationName(context.tenantId),
      mailNamedGivingHistory(context.selector),
    ]);

    if (name === null || both === null) {
      console.error("[auth] registration_text_not_read");

      return null;
    }

    const account = `Choose the password you’ll use to sign in. This creates your account with ${name}`;

    return both
      ? `${account} and adds any giving history ${name} holds for this address.`
      : `${account}.`;
  },
  button: "Create account",
  passwordLabel: "Password",
  replaceEarlierPassword: true,
  resumesOpened: true,
  async tokenOf(credential, visitor, replacedFor) {
    if (!replacedFor) {
      return credential;
    }

    const token = await generateProviderToken("signup", replacedFor, visitor);

    return token === "unavailable" ? token : (token?.tokenHash ?? null);
  },
  async afterSave(context, client, person) {
    await claimAfterLink(context, client, person.id);

    const gift = entryGiftCheckout(context.request);

    return gift
      ? { path: `${appBasePath()}${gift}`, cookies: [endEntryGift()] }
      : null;
  },
});
