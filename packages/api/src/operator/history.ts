import { readPlatformHistory } from "@asym/auth/operator-mfa";

import { operatorSession } from "./mfa";
import { noStoreJson } from "../auth/sign-in-answers";

export async function GET(request: Request) {
  const operator = await operatorSession(request);

  if (operator instanceof Response) {
    return operator;
  }

  try {
    const { data, error } =
      await operator.client.auth.mfa.getAuthenticatorAssuranceLevel();

    if (error || data?.currentLevel !== "aal2") {
      return noStoreJson({ kind: "refused" });
    }
  } catch {
    return noStoreJson({ kind: "failed" });
  }

  return noStoreJson(await readPlatformHistory(operator.client));
}
