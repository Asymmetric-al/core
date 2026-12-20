import { randomBytes, randomUUID } from "node:crypto";

import type { Database } from "@asym/database/types";
import { createClient, isAuthSessionMissingError } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";

const api = process.env.N4_SIGN_IN_IT_URL ?? "";
const anon = process.env.N4_SIGN_IN_IT_ANON_KEY ?? "";
const service = process.env.N4_SIGN_IN_IT_SERVICE_KEY ?? "";
const ready = Boolean(api && anon && service);

const required =
  process.env.N4_SIGN_IN_IT_REQUIRED === "1" ||
  process.env.GITHUB_JOB === "local-supabase";

const options = { auth: { persistSession: false, autoRefreshToken: false } };

describe.skipIf(!ready && !required)("Supabase Auth password changes", () => {
  function requireLoopbackStack() {
    expect(ready, "The local stack job must supply N4_SIGN_IN_IT_*").toBe(true);
    expect(["127.0.0.1", "localhost", "[::1]"]).toContain(
      new URL(api).hostname,
    );
  }

  beforeAll(requireLoopbackStack);

  it.for(["change", "recovery"])(
    "ends the other session after password %s",
    async (flow, { onTestFinished }) => {
      const admin = createClient<Database>(api, service, options).auth.admin;
      const email = `password-${randomUUID()}@example.test`;
      const password = randomBytes(24).toString("base64url");

      const created = await admin.createUser({
        email,
        password,
        email_confirm: true,
      });

      if (!created.data.user) {
        throw new Error("Could not create the local Auth user");
      }

      const id = created.data.user.id;

      onTestFinished(async () => {
        expect((await admin.deleteUser(id)).error).toBeNull();
      });

      const other = createClient<Database>(api, anon, options).auth;
      const current = createClient<Database>(api, anon, options).auth;
      const { data } = await other.signInWithPassword({ email, password });

      if (!data.session) {
        throw new Error("Could not start the other session");
      }

      async function recoverCurrentSession() {
        const link = await admin.generateLink({ type: "recovery", email });

        if (!link.data.properties) {
          throw new Error("Could not issue the recovery link");
        }

        const verified = await current.verifyOtp({
          type: "recovery",
          token_hash: link.data.properties.hashed_token,
        });

        return verified.data.user?.id;
      }

      async function startCurrentSession() {
        const signedIn = await current.signInWithPassword({ email, password });

        return signedIn.data.user?.id;
      }

      const beginSession =
        flow === "recovery" ? recoverCurrentSession : startCurrentSession;

      await expect(beginSession()).resolves.toBe(id);

      expect((await other.getUser()).data.user?.id).toBe(id);

      const saved = await current.updateUser({
        password: randomBytes(24).toString("base64url"),
      });

      expect(saved.data.user?.id).toBe(id);
      expect((await current.getUser()).data.user?.id).toBe(id);

      const refused = await other.getUser();

      expect(isAuthSessionMissingError(refused.error)).toBe(true);
      expect(refused.data.user).toBeNull();
      const renewal = await other.refreshSession(data.session);
      expect(renewal.error?.code).toBe("refresh_token_not_found");
      expect(Boolean(renewal.data.session)).toBe(false);
    },
  );
});
