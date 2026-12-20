import { createClient } from "@asym/database/supabase/server";

import { refuseUnlessCoreName } from "./core-name-only";
import { noStoreJson, providerUnavailable } from "./sign-in-answers";

export async function POST(request: Request) {
  const refusal = refuseUnlessCoreName(request);

  if (refusal) {
    return refusal;
  }

  try {
    const supabase = await createClient(null);

    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return noStoreJson({ error: "Unauthorized" }, 401);
    }

    const { error } = await supabase.auth.signOut({ scope: "others" });

    if (!error) {
      return noStoreJson({ ok: true });
    }

    return providerUnavailable(error)
      ? noStoreJson({ error: "Other devices couldn’t be signed out." }, 503)
      : noStoreJson({ error: "Other devices couldn’t be signed out." }, 502);
  } catch {
    return noStoreJson({ error: "Other devices couldn’t be signed out." }, 503);
  }
}
