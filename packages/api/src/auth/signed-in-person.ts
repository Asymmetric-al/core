import { isDonorLogin, loginMailbox } from "@asym/auth/login-mailbox";
import type { MailAddress } from "@asym/auth/login-mailbox";
import { createClient } from "@asym/database/supabase/server";

import type { Supabase } from "./doorway-password";
import { providerUnavailable } from "./sign-in-answers";

export interface SignedInPerson {
  id: string;
  email: MailAddress;
  separateLogin: boolean;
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

    const { user } = data;
    const email = user ? await loginMailbox(supabase, user) : null;

    return user?.id && email
      ? { id: user.id, email, separateLogin: isDonorLogin(user), supabase }
      : null;
  } catch {
    return "unavailable";
  }
}
