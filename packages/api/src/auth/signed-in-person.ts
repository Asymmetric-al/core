import { createClient } from "@asym/database/supabase/server";

import type { Supabase } from "./doorway-password";
import { providerUnavailable } from "./sign-in-answers";

export interface SignedInPerson {
  id: string;
  email: string;
  supabase: Supabase;
}

export async function signedInPerson(): Promise<
  SignedInPerson | null | "unavailable"
> {
  try {
    const supabase = await createClient(null);
    const { data, error } = await supabase.auth.getUser();

    if (error && providerUnavailable(error)) {
      return "unavailable";
    }

    const user = data.user;

    return user?.id && user.email
      ? { id: user.id, email: user.email, supabase }
      : null;
  } catch {
    return "unavailable";
  }
}
