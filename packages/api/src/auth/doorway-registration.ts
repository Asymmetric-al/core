import { appBasePath } from "@asym/database/app-base-path";

import { generateProviderToken } from "./auth-links";
import { claimAfterLink } from "./claim-after-link";
import { landingKey, passwordLandingProducer } from "./doorway-password";
import { landingToken } from "./landing-token";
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
      ? `${account} and adds any giving history ${name} can match to you by this address.`
      : `${account}.`;
  },
  button: "Create account",
  passwordLabel: "Password",
  replaceEarlierPassword: true,
  async tokenOf(credential, visitor, replacedFor) {
    if (!replacedFor) {
      return { status: "ready", tokenHash: credential };
    }

    return landingToken(
      await generateProviderToken("signup", replacedFor, visitor),
    );
  },
  async afterSave(context, client, person) {
    const claimed = await claimAfterLink(
      { tenantId: context.tenantId, ...landingKey(context) },
      client,
      person.id,
    );

    if (claimed === "unavailable") {
      console.error("[auth] registration_claim_not_finished");

      return "retry-claim";
    }

    const gift = entryGiftCheckout(context.request);

    return gift
      ? { path: `${appBasePath()}${gift}`, cookies: [endEntryGift()] }
      : null;
  },
});
