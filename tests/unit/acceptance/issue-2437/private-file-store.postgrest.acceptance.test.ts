import { randomUUID } from "node:crypto";

import type { Database } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";
import { z } from "zod";

import type { FileKindRule } from "../../../../packages/api/src/files/kinds";
import type { CommandClient } from "../../../../packages/api/src/posts/command-client";
import {
  runCheckPrivateFile,
  runCleanUpPrivateFiles,
  runOpenPrivateFile,
  runReadUploadedPrivateFile,
  runStartPrivateFile,
} from "../../../../packages/api/src/storage/private-file-store";
import { isLoopbackDatabaseUrl } from "../../../../packages/env/src/database-url.mjs";
import { readColumn, readText } from "../../../fixtures/pg-results";
import { proveOnlyProviderSession } from "../shared/provider-session";
import {
  CSV_TYPE,
  KIND_ROW,
  filesFor,
  plantTestKind,
  removeTestKind,
} from "./private-file-store-harness";

const API = process.env.WP6_MEDIA_IT_URL ?? "";
const DATABASE = process.env.WP6_MEDIA_IT_DATABASE_URL ?? "";
const ANON = process.env.WP6_MEDIA_IT_ANON_KEY ?? "";
const SERVICE = process.env.WP6_MEDIA_IT_SERVICE_KEY ?? "";
const READY = Boolean(API && DATABASE && ANON && SERVICE);

const isLocalStack = () =>
  isLoopbackDatabaseUrl(DATABASE) &&
  ["127.0.0.1", "localhost", "[::1]"].includes(new URL(API).hostname);

const BYTES = new TextEncoder().encode("Date,Amount\n2027-03-01,12.50\n");
const OTHER_BYTES = new TextEncoder().encode("Date,Amount\n2027-03-01,99.50\n");

const RULE = z.custom<FileKindRule>().parse({
  ...KIND_ROW,
  commands: {
    start: "al2437_start",
    pending: "al2437_pending",
    open: "al2437_open",
  },
});

interface Person {
  user: string;
  tenant: string;
  assignment: string;
  token: string;
}

test.runIf(process.env.GITHUB_JOB === "local-supabase" && !READY)(
  "local-supabase supplies the Storage stack (fails, never skips)",
  () => expect(READY).toBe(true),
);

describe.skipIf(!READY)("AL-2437: private files on real Storage", () => {
  const db = new Client({ connectionString: DATABASE });
  const files = filesFor(db);
  const tenants = { a: randomUUID(), b: randomUUID() };
  const users: string[] = [];
  let planted = false;
  let manager: Person;
  let reader: Person;
  let stranger: Person;

  const client = (key: string, headers: Record<string, string> = {}) =>
    createClient<Database>(API || "http://127.0.0.1", key, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers },
    });

  const admin = client(SERVICE || "not configured");

  const browserOf = (person: Person) =>
    client(ANON, {
      authorization: `Bearer ${person.token}`,
      "x-asym-tenant": person.tenant,
      "x-asym-assignment": person.assignment,
    });

  const sessionOf = (person: Person) =>
    z.custom<CommandClient>().parse(browserOf(person));

  async function staffMember(
    tenant: string,
    isTenantAdmin: boolean,
  ): Promise<Person> {
    const login = {
      email: `al2437-${randomUUID()}@example.test`,
      password: randomUUID(),
    };

    const created = await admin.auth.admin.createUser({
      ...login,
      email_confirm: true,
    });

    const user = readText(created.data.user?.id);
    users.push(user);

    const { data } = await client(ANON).auth.signInWithPassword(login);
    const assignment = randomUUID();

    await db.query("DELETE FROM authz.memberships WHERE user_id = $1", [user]);
    await db.query(
      `INSERT INTO authz.memberships
         (id, user_id, tenant_id, role, staff_role, is_tenant_admin)
       VALUES ($1, $2, $3, 'staff', 'development', $4)`,
      [assignment, user, tenant, isTenantAdmin],
    );
    await proveOnlyProviderSession(db, user, tenant);

    return {
      user,
      tenant,
      assignment,
      token: readText(data.session?.access_token),
    };
  }

  beforeAll(async () => {
    if (!isLocalStack()) {
      throw new Error("Refusing to use a Supabase stack that is not local");
    }

    await db.connect();

    const { rows } = await db.query("SELECT kind FROM platform.environment");

    if (readText(readColumn(rows[0], "kind")) !== "disposable") {
      throw new Error("Refusing to seed a database that is not disposable");
    }

    planted = true;
    await plantTestKind(db);
    await db.query("NOTIFY pgrst, 'reload schema'");
    await db.query(
      `INSERT INTO public.tenants (id, name, slug)
       SELECT id, 'AL-2437 files', 'al2437-files-' || id
         FROM unnest($1::uuid[]) AS id`,
      [Object.values(tenants)],
    );
    manager = await staffMember(tenants.a, true);
    reader = await staffMember(tenants.a, false);
    stranger = await staffMember(tenants.b, true);

    await vi.waitFor(
      async () => {
        const { error } = await sessionOf(manager).rpc("al2437_pending", {
          p_file_id: randomUUID(),
        });

        if (error?.code !== "P0002") {
          throw new Error(`PostgREST answers ${error?.code}`);
        }
      },
      { timeout: 20_000, interval: 250 },
    );
  }, 60_000);

  afterAll(async () => {
    if (planted) {
      const { rows } = await db.query(
        "SELECT name FROM storage.objects WHERE bucket_id = $1",
        [KIND_ROW.bucket],
      );

      if (rows.length > 0) {
        await admin.storage
          .from(KIND_ROW.bucket)
          .remove(rows.map((row) => readText(readColumn(row, "name"))));
      }

      await removeTestKind(db);
      await db.query("NOTIFY pgrst, 'reload schema'");

      for (const table of [
        "public.audit_logs",
        "authz.memberships",
        "private.staff_session_proofs",
      ]) {
        await db.query(`DELETE FROM ${table} WHERE tenant_id = ANY ($1)`, [
          Object.values(tenants),
        ]);
      }

      await db.query("DELETE FROM public.tenants WHERE id = ANY ($1)", [
        Object.values(tenants),
      ]);

      for (const user of users) {
        await admin.auth.admin.deleteUser(user);
      }
    }

    await db.end();
  });

  const start = async (person: Person, over = {}) =>
    await runStartPrivateFile(admin, sessionOf(person), RULE, {
      fileName: "march.csv",
      contentType: CSV_TYPE,
      byteSize: BYTES.byteLength,
      ...over,
    });

  const send = async (
    uploadUrl: string,
    bytes = BYTES,
    headers: Record<string, string> = {},
  ) =>
    await fetch(uploadUrl, {
      method: "PUT",
      headers: { "content-type": CSV_TYPE, ...headers },
      body: bytes,
    });

  const check = async (person: Person, fileId: string) => {
    await runCheckPrivateFile(admin, sessionOf(person), RULE, fileId);
  };

  const keep = async (person: Person, fileId: string) =>
    await sessionOf(person).rpc("al2437_keep", { p_file_id: fileId });

  async function contentsFor(person: Person, fileId: string) {
    const { body } = await runOpenPrivateFile(
      admin,
      sessionOf(person),
      RULE,
      fileId,
    );

    return new Uint8Array(await new Response(body).arrayBuffer());
  }

  async function sent() {
    const file = await start(manager);
    expect((await send(file.uploadUrl)).status).toBe(200);

    return { ...file, key: `${tenants.a}/${file.fileId}` };
  }

  async function kept() {
    const file = await sent();
    await check(manager, file.fileId);
    expect((await keep(manager, file.fileId)).error).toBeNull();

    return file;
  }

  async function isStored(key: string) {
    const { rows } = await db.query(
      "SELECT 1 FROM storage.objects WHERE bucket_id = $1 AND name = $2",
      [KIND_ROW.bucket, key],
    );

    return rows.length > 0;
  }

  async function uploadEnded(fileId: string, ago = "1 second") {
    await files.endUpload(fileId);
    await db.query(
      `UPDATE private.file_removals
          SET upload_ends_at = now() - $2::interval,
              next_at = now() - interval '1 second'
        WHERE file_id = $1`,
      [fileId, ago],
    );
  }

  it("carries a file from the browser to a reader, through Core, and records the opening", async () => {
    const file = await kept();

    await expect(contentsFor(reader, file.fileId)).resolves.toEqual(BYTES);
    await expect(files.openings(file.fileId)).resolves.toMatchObject([
      { user_id: reader.user, action: "private_file.opening_allowed" },
    ]);
  });

  it.each(["nobody", "a reader", "the person who added it"] as const)(
    "gives %s no way to the file through Storage itself",
    async (who) => {
      const file = await kept();

      const browsers = {
        nobody: client(ANON),
        "a reader": browserOf(reader),
        "the person who added it": browserOf(manager),
      };

      const bucket = browsers[who].storage.from(KIND_ROW.bucket);
      const { data: open } = bucket.getPublicUrl(file.key);
      const options = { contentType: CSV_TYPE };

      expect((await fetch(open.publicUrl)).ok).toBe(false);
      expect((await bucket.download(file.key)).data).toBeNull();
      expect((await bucket.createSignedUrl(file.key, 60)).data).toBeNull();
      expect((await bucket.list(tenants.a)).data ?? []).toEqual([]);
      expect(
        (await bucket.upload(`${tenants.a}/${randomUUID()}`, BYTES, options))
          .data,
      ).toBeNull();
      expect(
        (await bucket.update(file.key, OTHER_BYTES, options)).data,
      ).toBeNull();
      expect((await bucket.remove([file.key])).data ?? []).toEqual([]);
      await expect(contentsFor(reader, file.fileId)).resolves.toEqual(BYTES);
    },
  );

  it("issues an upload link that adds one file once and reads nothing", async () => {
    const file = await sent();

    expect((await send(file.uploadUrl, OTHER_BYTES)).ok).toBe(false);
    expect(
      (await send(file.uploadUrl, OTHER_BYTES, { "x-upsert": "true" })).ok,
    ).toBe(false);
    expect((await fetch(file.uploadUrl)).ok).toBe(false);
    expect(
      (await send(file.uploadUrl.replace(file.fileId, randomUUID()))).ok,
    ).toBe(false);

    await check(manager, file.fileId);
    expect((await keep(manager, file.fileId)).error).toBeNull();
    await expect(contentsFor(reader, file.fileId)).resolves.toEqual(BYTES);
  });

  it("reads a checked file for its uploader until it is kept", async () => {
    const file = await sent();
    await check(manager, file.fileId);

    const read = async (person: Person) =>
      await runReadUploadedPrivateFile(
        admin,
        sessionOf(person),
        RULE,
        file.fileId,
      );

    const { bytes } = await read(manager);
    expect(new Uint8Array(bytes)).toEqual(BYTES);
    await expect(read(reader)).rejects.toMatchObject({ status: 403 });
    await expect(read(stranger)).rejects.toMatchObject({ status: 404 });

    expect((await keep(manager, file.fileId)).error).toBeNull();
    await expect(read(manager)).rejects.toMatchObject({
      code: "file_already_kept",
    });
  });

  it("refuses to keep a file that Storage replaced after the check", async () => {
    const file = await sent();
    await check(manager, file.fileId);

    const { error } = await admin.storage
      .from(KIND_ROW.bucket)
      .update(file.key, OTHER_BYTES, { contentType: CSV_TYPE });

    expect(error).toBeNull();
    expect((await keep(manager, file.fileId)).error).toMatchObject({
      code: "55000",
      message: "file_changed",
    });
  });

  it("does not hand out bytes that Storage replaced after they were kept", async () => {
    const file = await kept();

    await admin.storage
      .from(KIND_ROW.bucket)
      .update(file.key, OTHER_BYTES, { contentType: CSV_TYPE });

    await expect(contentsFor(reader, file.fileId)).rejects.toThrow(
      /its record/,
    );
  });

  it("refuses a type the kind does not hold, before and at Storage", async () => {
    await expect(
      start(manager, { contentType: "text/html" }),
    ).rejects.toMatchObject({ status: 400, code: "file_type_not_allowed" });

    const file = await start(manager);

    const answer = await send(file.uploadUrl, BYTES, {
      "content-type": "text/html",
    });

    expect(answer.ok).toBe(false);
    await expect(check(manager, file.fileId)).rejects.toMatchObject({
      status: 409,
      code: "file_not_uploaded",
    });
  });

  it("refuses content that is not what it says, and deletes its bytes", async () => {
    const pdf = new TextEncoder().encode("%PDF-1.7\n%%EOF\n");
    const file = await start(manager, { byteSize: pdf.byteLength });

    expect((await send(file.uploadUrl, pdf)).status).toBe(200);
    await expect(check(manager, file.fileId)).rejects.toMatchObject({
      status: 422,
    });
    await runCleanUpPrivateFiles(admin);
    await expect(isStored(`${tenants.a}/${file.fileId}`)).resolves.toBe(false);
  });

  it("keeps readers from adding, and another organization from everything", async () => {
    const file = await kept();

    await expect(start(reader)).rejects.toMatchObject({ status: 403 });
    await expect(contentsFor(stranger, file.fileId)).rejects.toMatchObject({
      status: 404,
    });
    await expect(check(stranger, file.fileId)).rejects.toMatchObject({
      status: 404,
    });
  });

  it("stops a person whose membership has ended", async () => {
    const file = await kept();
    const leaver = await staffMember(tenants.a, false);

    await expect(contentsFor(leaver, file.fileId)).resolves.toEqual(BYTES);
    await db.query(
      "UPDATE authz.memberships SET is_active = FALSE, revoked_at = now() WHERE id = $1",
      [leaver.assignment],
    );
    await expect(contentsFor(leaver, file.fileId)).rejects.toMatchObject({
      status: 403,
    });
  });

  it("lets Core's own server key neither change nor delete the record of an opening", async () => {
    const file = await kept();
    await contentsFor(reader, file.fileId);
    const before = await files.openings(file.fileId);
    const records = () => admin.from("audit_logs");

    for (const { error } of [
      await records().update({ action: "x" }).eq("resource_id", file.fileId),
      await records().delete().eq("resource_id", file.fileId),
    ]) {
      expect(error?.code).toBe("42501");
    }

    expect(before).toHaveLength(1);
    await expect(files.openings(file.fileId)).resolves.toEqual(before);
  });

  it("clears an abandoned upload, also what its link puts back, and leaves a kept file", async () => {
    const abandoned = await sent();
    const used = await kept();

    await runCleanUpPrivateFiles(admin);
    await expect(isStored(abandoned.key)).resolves.toBe(true);

    await uploadEnded(abandoned.fileId);
    await uploadEnded(used.fileId);
    await runCleanUpPrivateFiles(admin);

    await expect(isStored(abandoned.key)).resolves.toBe(false);
    await expect(check(manager, abandoned.fileId)).rejects.toMatchObject({
      status: 404,
    });
    await expect(contentsFor(reader, used.fileId)).resolves.toEqual(BYTES);
  });

  it("deletes the bytes that a link puts back after the first cleanup, and late ones a day later", async () => {
    const pdf = new TextEncoder().encode("%PDF-1.7\n%%EOF\n");
    const file = await start(manager, { byteSize: pdf.byteLength });
    const key = `${tenants.a}/${file.fileId}`;

    await send(file.uploadUrl, pdf);
    await expect(check(manager, file.fileId)).rejects.toMatchObject({
      status: 422,
    });
    await runCleanUpPrivateFiles(admin);
    await expect(isStored(key)).resolves.toBe(false);

    expect((await send(file.uploadUrl)).status).toBe(200);
    await expect(check(manager, file.fileId)).rejects.toMatchObject({
      status: 404,
    });
    await uploadEnded(file.fileId);
    await runCleanUpPrivateFiles(admin);
    await expect(isStored(key)).resolves.toBe(false);
    await expect(files.planned(file.fileId)).resolves.toBe(true);

    expect((await send(file.uploadUrl)).status).toBe(200);
    await uploadEnded(file.fileId, "1 day");
    await runCleanUpPrivateFiles(admin);
    await expect(isStored(key)).resolves.toBe(false);
    await expect(files.planned(file.fileId)).resolves.toBe(false);
  });
});
