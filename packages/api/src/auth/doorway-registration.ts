import { passwordLandingProducer } from "./doorway-password";

export const registrationProducer = passwordLandingProducer({
  kind: "registration",
  tokenKind: "signup",
  title: "Finish creating your account",
  message: "Choose the password you’ll use to sign in.",
  button: "Create account",
  passwordLabel: "Password",
  replaceEarlierPassword: true,
  tokenOf: (credential) => credential,
});
