import { passwordLandingProducer } from "./doorway-password";

export const recoveryProducer = passwordLandingProducer({
  kind: "recovery",
  tokenKind: "recovery",
  title: "Choose a new password",
  message: () => "Enter the new password for your account.",
  button: "Save new password",
  checkHeldRecovery: true,
  tokenOf: (credential) => ({ status: "ready", tokenHash: credential }),
});
