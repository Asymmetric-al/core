import { randomBytes, randomUUID } from "node:crypto";

import type { Database } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";

import { isLoopbackDatabaseUrl } from "../../../../packages/env/src/database-url.mjs";
import { identityService } from "../../../../packages/api/src/identity/obligation-store";
import { runIdentityWork } from "../../../../packages/api/src/identity/obligations";
import { readColumn, readText } from "../../../fixtures/pg-results";

const api = process.env.N4_SIGN_IN_IT_URL ?? "";
const anon = process.env.N4_SIGN_IN_IT_ANON_KEY ?? "";
const key = process.env.N4_SIGN_IN_IT_SERVICE_KEY ?? "";
const connectionString = process.env.N4_SIGN_IN_IT_DATABASE_URL ?? "";

const required =
  process.env.N4_SIGN_IN_IT_REQUIRED === "1" ||
  process.env.GITHUB_JOB === "local-supabase";

const ready = Boolean(api && anon && key && connectionString);
const options = { auth: { persistSession: false, autoRefreshToken: false } };

describe.skipIf(!required && !ready)(
  "following up on a closure through local Auth and Storage (AL-2683)",
  () => {
    beforeAll(() => {
      if (
        !ready ||
        !isLoopbackDatabaseUrl(connectionString) ||
        !["127.0.0.1", "localhost", "[::1]"].includes(new URL(api).hostname)
      ) {
        throw new Error("A complete, local sign-in stack is required");
      }
    });

    it("preserves the author, ends the session, and removes only images owed at closure", async ({
      onTestFinished,
    }) => {
      const db = new Client({ connectionString });
      await db.connect();
      onTestFinished(async () => await db.end());

      const admin = createClient<Database>(api, key, options);
      const owner = createClient<Database>(api, anon, options);

      const credentials = {
        email: `close-${randomUUID()}@example.test`,
        password: randomBytes(24).toString("base64url"),
      };

      const made = await admin.auth.admin.createUser({
        ...credentials,
        email_confirm: true,
      });

      const id = made.data.user?.id;

      if (!id) {
        throw new Error("Could not create disposable login");
      }

      const signedIn = await owner.auth.signInWithPassword(credentials);
      expect(signedIn.data.user?.id).toBe(id);

      const session = readText(
        readColumn(
          (
            await db.query("select id from auth.sessions where user_id = $1", [
              id,
            ])
          ).rows[0],
          "id",
        ),
      );

      const tenant = readText(
        readColumn(
          (await db.query("select id from public.tenants order by id limit 1"))
            .rows[0],
          "id",
        ),
      );

      const folder = `avatars/${tenant}/${id}/`;
      const earlier = `${folder}folder/photo.png`;
      const later = `${folder}later.png`;
      const bucket = admin.storage.from("profiles");

      const upload = async (name: string) => {
        const sent = await bucket.upload(name, Buffer.from("test-image"), {
          contentType: "image/png",
        });

        expect(sent.error).toBeNull();
      };

      onTestFinished(async () => {
        await bucket.remove([earlier, later]);
      });
      await upload(earlier);

      const proof = {
        p_user_id: id,
        p_session_id: session,
        p_code_digest: `\\x${randomBytes(32).toString("hex")}`,
      };

      const issued = await admin.rpc("issue_closure_code", proof);
      expect(issued.data).toMatchObject({
        issued: true,
        mailbox: credentials.email,
      });
      expect((await admin.rpc("prove_closure_code", proof)).data).toBe(true);

      const closed = await admin.rpc("close_account", {
        p_user_id: id,
        p_session_id: session,
      });

      expect(closed.error).toBeNull();
      await upload(later);

      const work = await db.query(
        "select id, kind from private.identity_obligations where user_id=$1 order by kind",
        [id],
      );

      expect(work.rows.map((row) => readColumn(row, "kind"))).toEqual([
        "remove_images",
        "soft_delete_login",
      ]);

      for (const row of work.rows) {
        const job = readText(readColumn(row, "id"));
        const service = identityService(admin, job);
        await expect(
          runIdentityWork({
            ...service,
            finish: async () => {
              throw new Error("connection lost");
            },
          }),
        ).rejects.toThrow(/^identity_finish_failed$/);
        expect((await bucket.download(earlier)).data).toBeNull();
        expect((await bucket.download(later)).data).not.toBeNull();

        const deleted = await db.query(
          "select id from auth.users where id=$1 and deleted_at is not null",
          [id],
        );

        expect(deleted.rowCount).toBe(
          readColumn(row, "kind") === "remove_images" ? 0 : 1,
        );
        await expect(runIdentityWork(service)).resolves.toMatchObject({
          done: 0,
          open: 0,
        });

        const expired = await db.query(
          "update private.identity_obligations set lease_until=now()-interval '1 second' where id=$1 and attempts=1 and done_at is null",
          [job],
        );

        expect(expired.rowCount).toBe(1);
        await expect(runIdentityWork(service)).resolves.toMatchObject({
          done: 1,
          open: 0,
        });
        await expect(runIdentityWork(service)).resolves.toMatchObject({
          done: 0,
          open: 0,
        });
      }

      expect(
        (
          await db.query(
            "select id from auth.users where id=$1 and deleted_at is not null",
            [id],
          )
        ).rowCount,
      ).toBe(1);
      expect(
        (await db.query("select id from auth.sessions where user_id=$1", [id]))
          .rowCount,
      ).toBe(0);
      expect((await owner.auth.refreshSession()).data.session).toBeNull();
      expect((await bucket.download(earlier)).data).toBeNull();
      expect((await bucket.download(later)).data).not.toBeNull();
    }, 60_000);

    it("keeps a locked account and prevents further sign-ins through Auth", async ({
      onTestFinished,
    }) => {
      const db = new Client({ connectionString });
      await db.connect();
      onTestFinished(async () => await db.end());
      const admin = createClient<Database>(api, key, options);
      const owner = createClient<Database>(api, anon, options);

      const credentials = {
        email: `lock-${randomUUID()}@example.test`,
        password: randomBytes(24).toString("base64url"),
      };

      const made = await admin.auth.admin.createUser({
        ...credentials,
        email_confirm: true,
      });

      const id = made.data.user?.id;

      if (!id) {
        throw new Error("Could not create disposable login");
      }

      expect(
        (await owner.auth.signInWithPassword(credentials)).data.user?.id,
      ).toBe(id);

      const due = await db.query(
        "select private.owe_login($1, 'ban_login', 'lock', $2) as id",
        [id, randomUUID()],
      );

      const job = readText(readColumn(due.rows[0], "id"));
      await expect(
        runIdentityWork(identityService(admin, job)),
      ).resolves.toMatchObject({
        done: 1,
        open: 0,
      });
      expect(
        (
          await db.query(
            "select id from auth.users where id=$1 and deleted_at is null and banned_until > now() + interval '10 years'",
            [id],
          )
        ).rowCount,
      ).toBe(1);
      expect(
        (await db.query("select id from auth.sessions where user_id=$1", [id]))
          .rowCount,
      ).toBe(0);
      expect(
        (await owner.auth.signInWithPassword(credentials)).data.session,
      ).toBeNull();
    }, 60_000);
  },
);
