import { appBasePath } from "@asym/database/app-base-path";

import { generateProviderToken } from "./auth-links";
import { readOrganizationName } from "./auth-mail";
import { claimAfterLink } from "./claim-after-link";
import { passwordLandingProducer } from "./doorway-password";
import { endEntryGift, entryGiftCheckout } from "./website-hand-off";

export const registrationProducer = passwordLandingProducer({
  kind: "registration",
  tokenKind: "signup",
  title: "Finish creating your account",
  async message(context) {
    const name = await readOrganizationName(context.tenantId);

    return `Choose the password you’ll use to sign in. This creates your account with ${name} and adds any giving history ${name} holds for this address.`;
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
    if (!(await claimAfterLink(context, client, person.id))) {
      return null;
    }

    const gift = entryGiftCheckout(context.request);

    return gift
      ? { path: `${appBasePath()}${gift}`, cookies: [endEntryGift()] }
      : null;
  },
});
