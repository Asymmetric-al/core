import { generateProviderToken } from "./auth-links";
import { passwordLandingProducer } from "./doorway-password";

export const registrationProducer = passwordLandingProducer({
  kind: "registration",
  tokenKind: "signup",
  title: "Finish creating your account",
  message: "Choose the password you’ll use to sign in.",
  button: "Create account",
  passwordLabel: "Password",
  replaceEarlierPassword: true,
  async tokenOf(credential, visitor, replacedFor) {
    if (!replacedFor) {
      return credential;
    }

    const token = await generateProviderToken("signup", replacedFor, visitor);

    return token === "unavailable" ? token : (token?.tokenHash ?? null);
  },
});
