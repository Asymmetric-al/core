import { randomBytes, randomUUID } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import type { Client } from "pg";

import { proveOnlyProviderSession } from "../shared/provider-session";

import type { Database } from "@asym/database/types";

export async function signInForReal(
  db: Client,
  stack: { readonly url: string; readonly anon: string },
  person: { readonly user: string; readonly tenant: string },
): Promise<string> {
  const email = `person-${randomUUID()}@example.test`;
  const password = randomBytes(24).toString("base64url");

  await db.query(
    `UPDATE auth.users
        SET instance_id = '00000000-0000-0000-0000-000000000000', aud = 'authenticated', role = 'authenticated',
            email = $2, encrypted_password = extensions.crypt($3, extensions.gen_salt('bf')),
            email_confirmed_at = now(), created_at = now(), updated_at = now(),
            raw_app_meta_data = '{"provider":"email","providers":["email"]}', raw_user_meta_data = '{}',
            confirmation_token = '', recovery_token = '', email_change_token_new = '', email_change = '',
            phone_change = '', phone_change_token = '', email_change_token_current = '', reauthentication_token = ''
      WHERE id = $1`,
    [person.user, email, password],
  );
  await db.query(
    `INSERT INTO auth.identities (id, user_id, provider_id, provider, identity_data, created_at, updated_at)
     VALUES (gen_random_uuid(), $1::uuid, $1::uuid::text, 'email',
             jsonb_build_object('sub', $1::uuid::text, 'email', $2::text, 'email_verified', true), now(), now())`,
    [person.user, email],
  );
  await db.query("DELETE FROM auth.sessions WHERE user_id = $1", [person.user]);

  const { data, error } = await createClient<Database>(stack.url, stack.anon, {
    auth: { persistSession: false, autoRefreshToken: false },
  }).auth.signInWithPassword({ email, password });

  if (!data.session) {
    throw new Error("The person could not sign in", { cause: error });
  }

  await proveOnlyProviderSession(db, person.user, person.tenant);

  return data.session.access_token;
}
