import { randomUUID } from "node:crypto";

import type { Database, JsonObject } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";
import { z } from "zod";

import {
  DELETE as removeDocument,
  GET as downloadDocument,
  POST as finishDocument,
} from "../../../../packages/api/src/admin/staff-documents/document";
import {
  GET as listDocuments,
  POST as startDocument,
} from "../../../../packages/api/src/admin/staff-documents/index";
import { cleanUpPrivateFiles } from "../../../../packages/api/src/storage/media-store";
import { readColumn, readRowId, readText } from "../../../fixtures/pg-results";
import { proveOnlyProviderSession } from "../shared/provider-session";

const API_URL = process.env.N4_SIGN_IN_IT_URL ?? "";
const DATABASE_URL = process.env.N4_SIGN_IN_IT_DATABASE_URL ?? "";
const ANON_KEY = process.env.N4_SIGN_IN_IT_ANON_KEY ?? "";
const SERVICE_KEY = process.env.N4_SIGN_IN_IT_SERVICE_KEY ?? "";
const IN_LOCAL_SUPABASE_JOB = process.env.GITHUB_JOB === "local-supabase";

const CONFIGURED = [API_URL, DATABASE_URL, ANON_KEY, SERVICE_KEY].every(
  Boolean,
);

const BUCKET = "private-files";
const PDF = "application/pdf";
const PDF_BYTES = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n");

vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", process.env.N4_SIGN_IN_IT_URL);
  vi.stubEnv(
    "NEXT_PUBLIC_SUPABASE_ANON_KEY",
    process.env.N4_SIGN_IN_IT_ANON_KEY,
  );
  vi.stubEnv(
    "SUPABASE_SERVICE_ROLE_KEY",
    process.env.N4_SIGN_IN_IT_SERVICE_KEY,
  );
});

const startedSchema = z.strictObject({
  fileId: z.uuid(),
  uploadUrl: z.url(),
});

interface Person {
  userId: string;
  tenantId: string;
  assignmentId: string;
  token: string;
}

test.runIf(IN_LOCAL_SUPABASE_JOB && !CONFIGURED)(
  "local-supabase supplies the stack settings",
  () => {
    expect(CONFIGURED).toBe(true);
  },
);

describe.skipIf(!CONFIGURED)("AL-3564: private files on real Storage", () => {
  const db = new Client({ connectionString: DATABASE_URL });
  const tenants = { a: randomUUID(), b: randomUUID() };
  const userIds: string[] = [];
  let manager: Person;
  let reader: Person;
  let stranger: Person;

  async function authAdmin(path: string, init: RequestInit) {
    return await fetch(`${API_URL}/auth/v1/${path}`, {
      ...init,
      headers: {
        apikey: SERVICE_KEY,
        authorization: `Bearer ${SERVICE_KEY}`,
        "content-type": "application/json",
      },
    });
  }

  async function staffMember(
    tenantId: string,
    isTenantAdmin: boolean,
  ): Promise<Person> {
    const login = {
      email: `al3564-${randomUUID()}@example.test`,
      password: randomUUID(),
    };

    const created = await authAdmin("admin/users", {
      method: "POST",
      body: JSON.stringify({ ...login, email_confirm: true }),
    });

    const userId = readRowId(await created.json());
    userIds.push(userId);

    const { data, error } = await createClient(API_URL, ANON_KEY, {
      auth: { persistSession: false },
    }).auth.signInWithPassword(login);

    if (error) {
      throw error;
    }

    const assignmentId = randomUUID();
    await db.query("DELETE FROM authz.memberships WHERE user_id = $1", [
      userId,
    ]);
    await db.query(
      `INSERT INTO authz.memberships
         (id, user_id, tenant_id, role, staff_role, is_tenant_admin)
       VALUES ($1, $2, $3, 'staff', 'development', $4)`,
      [assignmentId, userId, tenantId, isTenantAdmin],
    );
    await proveOnlyProviderSession(db, userId, tenantId);

    return {
      userId,
      tenantId,
      assignmentId,
      token: readText(data.session?.access_token),
    };
  }

  beforeAll(async () => {
    const { hostname } = new URL(DATABASE_URL);

    if (!["localhost", "127.0.0.1", "[::1]"].includes(hostname)) {
      throw new Error("A local Supabase stack is required");
    }

    await db.connect();

    const { rows } = await db.query("SELECT kind FROM platform.environment");

    if (readText(readColumn(rows[0], "kind")) !== "disposable") {
      throw new Error("A disposable database is required");
    }

    await db.query(
      `INSERT INTO public.tenants (id, name, slug)
       VALUES ($1::UUID, 'Files A', 'files-a-' || $1::UUID::TEXT),
              ($2::UUID, 'Files B', 'files-b-' || $2::UUID::TEXT)`,
      [tenants.a, tenants.b],
    );
    manager = await staffMember(tenants.a, true);
    reader = await staffMember(tenants.a, false);
    stranger = await staffMember(tenants.b, true);
  });

  afterAll(async () => {
    const both = [tenants.a, tenants.b];

    const { rows } = await db.query(
      "SELECT name FROM storage.objects WHERE bucket_id = $1 AND split_part(name, '/', 1) = ANY ($2)",
      [BUCKET, both],
    );

    if (rows.length > 0) {
      await service()
        .storage.from(BUCKET)
        .remove(rows.map((row) => readText(readColumn(row, "name"))));
    }

    await db.query(
      "DELETE FROM private.staff_documents WHERE tenant_id = ANY ($1)",
      [both],
    );
    await db.query(
      "DELETE FROM private.stored_files WHERE tenant_id = ANY ($1)",
      [both],
    );
    await db.query(
      "DELETE FROM private.file_removals WHERE tenant_id = ANY ($1)",
      [both],
    );
    await db.query("DELETE FROM public.audit_logs WHERE tenant_id = ANY ($1)", [
      both,
    ]);
    await db.query("DELETE FROM authz.memberships WHERE tenant_id = ANY ($1)", [
      both,
    ]);
    await db.query(
      "DELETE FROM private.staff_session_proofs WHERE tenant_id = ANY ($1)",
      [both],
    );
    await db.query("DELETE FROM public.tenants WHERE id = ANY ($1)", [both]);
    await db.end();

    for (const userId of userIds) {
      await authAdmin(`admin/users/${userId}`, { method: "DELETE" });
    }

    vi.unstubAllEnvs();
  });

  const service = (): SupabaseClient<Database> =>
    createClient<Database>(API_URL, SERVICE_KEY, {
      auth: { persistSession: false },
    });

  const browserAs = (person: Person | null): SupabaseClient<Database> =>
    createClient<Database>(API_URL, ANON_KEY, {
      auth: { persistSession: false },
      global: {
        headers: person
          ? {
              authorization: `Bearer ${person.token}`,
              "x-asym-tenant": person.tenantId,
              "x-asym-assignment": person.assignmentId,
            }
          : {},
      },
    });

  function request(person: Person, method: string, body?: JsonObject) {
    return new NextRequest("http://localhost/api/admin/staff-documents", {
      method,
      headers: {
        authorization: `Bearer ${person.token}`,
        "content-type": "application/json",
        "x-asym-role-class": "staff",
        "x-asym-tenant": person.tenantId,
        "x-asym-assignment": person.assignmentId,
      },
      ...(body && { body: JSON.stringify(body) }),
    });
  }

  const at = (fileId: string) => ({ params: Promise.resolve({ fileId }) });

  const start = async (person: Person, byteSize = PDF_BYTES.byteLength) =>
    await startDocument(
      request(person, "POST", {
        fileName: "handbook.pdf",
        contentType: PDF,
        byteSize,
      }),
    );

  const send = async (
    uploadUrl: string,
    bytes = PDF_BYTES,
    headers: Record<string, string> = {},
  ) =>
    await fetch(uploadUrl, {
      method: "PUT",
      headers: { "content-type": PDF, ...headers },
      body: new Uint8Array(bytes),
    });

  const finish = async (person: Person, fileId: string) =>
    await finishDocument(
      request(person, "POST", { title: "Staff handbook" }),
      at(fileId),
    );

  const download = async (person: Person, fileId: string) =>
    await downloadDocument(request(person, "GET"), at(fileId));

  async function started(byteSize?: number) {
    const response = await start(manager, byteSize);
    expect(response.status).toBe(201);

    const file = startedSchema.parse(await response.json());

    return { ...file, objectKey: `${tenants.a}/${file.fileId}` };
  }

  async function added() {
    const file = await started();
    expect((await send(file.uploadUrl)).status).toBe(200);
    expect((await finish(manager, file.fileId)).status).toBe(201);

    return file;
  }

  async function isStored(objectKey: string) {
    const { rows } = await db.query(
      "SELECT 1 FROM storage.objects WHERE bucket_id = $1 AND name = $2",
      [BUCKET, objectKey],
    );

    return rows.length > 0;
  }

  async function uploadEnds(fileId: string) {
    await db.query("ALTER TABLE private.stored_files DISABLE TRIGGER USER");
    await db.query(
      "UPDATE private.stored_files SET upload_ends_at = now() - interval '1 second' WHERE id = $1",
      [fileId],
    );
    await db.query("ALTER TABLE private.stored_files ENABLE TRIGGER USER");
    await db.query(
      "UPDATE private.file_removals SET upload_ends_at = now() - interval '1 second', next_at = now() - interval '1 second' WHERE file_id = $1",
      [fileId],
    );
  }

  it("carries a file from the browser to a reader, as a download from Core", async () => {
    const file = await added();
    const response = await download(reader, file.fileId);

    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer())).toStrictEqual(PDF_BYTES);
    expect(response.headers.get("content-disposition")).toMatch(/^attachment;/);
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("cache-control")).toBe("private, no-store");

    const list = await listDocuments(request(reader, "GET"));
    const listed = await list.text();
    expect(listed).toContain(file.fileId);
    expect(listed).not.toContain(file.objectKey);
  });

  it.each(["nobody", "a reader", "the person who added it"] as const)(
    "gives %s no way to the file through Storage itself",
    async (who) => {
      const file = await added();

      const people = {
        nobody: null,
        "a reader": reader,
        "the person who added it": manager,
      };

      const bucket = browserAs(people[who]).storage.from(BUCKET);
      const { data: open } = bucket.getPublicUrl(file.objectKey);

      const [publicAnswer, read, link, list, upload, replaced, removed] = [
        await fetch(open.publicUrl),
        await bucket.download(file.objectKey),
        await bucket.createSignedUrl(file.objectKey, 60),
        await bucket.list(tenants.a),
        await bucket.upload(`${tenants.a}/${randomUUID()}`, PDF_BYTES, {
          contentType: PDF,
        }),
        await bucket.update(file.objectKey, PDF_BYTES, { contentType: PDF }),
        await bucket.remove([file.objectKey]),
      ];

      expect(publicAnswer.ok).toBe(false);
      expect(read.data).toBeNull();
      expect(link.data).toBeNull();
      expect(list.data ?? []).toStrictEqual([]);
      expect(upload.data).toBeNull();
      expect(replaced.data).toBeNull();
      expect(removed.data ?? []).toStrictEqual([]);
      await expect(isStored(file.objectKey)).resolves.toBe(true);
    },
  );

  it("issues an upload link that adds one file once and reads nothing", async () => {
    const file = await started();
    const other = Buffer.from("%PDF-1.7\nanother file of any size\n%%EOF\n");

    expect((await send(file.uploadUrl)).status).toBe(200);
    expect((await send(file.uploadUrl, other)).ok).toBe(false);
    expect((await send(file.uploadUrl, other, { "x-upsert": "true" })).ok).toBe(
      false,
    );
    expect((await fetch(file.uploadUrl)).ok).toBe(false);

    const elsewhere = file.uploadUrl.replace(file.fileId, randomUUID());
    expect((await send(elsewhere)).ok).toBe(false);

    expect((await finish(manager, file.fileId)).status).toBe(201);
    const response = await download(reader, file.fileId);
    expect(Buffer.from(await response.arrayBuffer())).toStrictEqual(PDF_BYTES);
  });

  it("refuses a page labelled as a PDF, and deletes its bytes", async () => {
    const page = Buffer.from("<script>alert(document.cookie)</script>\n");
    const file = await started(page.byteLength);

    expect((await send(file.uploadUrl, page)).status).toBe(200);
    expect((await finish(manager, file.fileId)).status).toBe(422);
    expect((await finish(manager, file.fileId)).status).toBe(404);

    await cleanUpPrivateFiles();
    await expect(isStored(file.objectKey)).resolves.toBe(false);
  });

  it("refuses a type that the kind does not hold, before and at Storage", async () => {
    const refused = await startDocument(
      request(manager, "POST", {
        fileName: "page.html",
        contentType: "text/html",
        byteSize: 10,
      }),
    );

    expect(refused.status).toBe(400);

    const file = await started();

    const sent = await send(file.uploadUrl, PDF_BYTES, {
      "content-type": "text/html",
    });

    expect(sent.ok).toBe(false);
    await expect(isStored(file.objectKey)).resolves.toBe(false);
  });

  it("refuses a file until its bytes have arrived", async () => {
    const file = await started();

    expect((await finish(manager, file.fileId)).status).toBe(409);
    expect((await download(reader, file.fileId)).status).toBe(404);

    expect((await send(file.uploadUrl)).status).toBe(200);
    expect((await finish(manager, file.fileId)).status).toBe(201);
    expect((await finish(manager, file.fileId)).status).toBe(201);
  });

  it("keeps readers from adding, and other organizations from everything", async () => {
    const file = await added();

    expect((await start(reader)).status).toBe(403);
    expect((await download(stranger, file.fileId)).status).toBe(404);

    const removal = await removeDocument(
      request(stranger, "DELETE"),
      at(file.fileId),
    );

    expect(removal.status).toBe(404);

    const list = await listDocuments(request(stranger, "GET"));
    await expect(list.json()).resolves.toStrictEqual({ documents: [] });
    expect((await download(reader, file.fileId)).status).toBe(200);
  });

  it("stops the address a person already has when the right ends", async () => {
    const file = await added();
    const leaver = await staffMember(tenants.a, false);

    expect((await download(leaver, file.fileId)).status).toBe(200);

    await db.query(
      "UPDATE authz.memberships SET is_active = FALSE, revoked_at = now() WHERE id = $1",
      [leaver.assignmentId],
    );

    const after = await download(leaver, file.fileId);
    expect([401, 403]).toContain(after.status);
    await expect(after.text()).resolves.not.toContain("%PDF");
  });

  it("deletes the bytes on removal, also those the upload link puts back", async () => {
    const file = await added();

    const removal = await removeDocument(
      request(manager, "DELETE"),
      at(file.fileId),
    );

    expect(removal.status).toBe(204);
    expect((await download(reader, file.fileId)).status).toBe(404);

    await cleanUpPrivateFiles();
    await expect(isStored(file.objectKey)).resolves.toBe(false);

    expect((await send(file.uploadUrl)).status).toBe(200);
    expect((await download(reader, file.fileId)).status).toBe(404);
    expect((await finish(manager, file.fileId)).status).toBe(404);

    await uploadEnds(file.fileId);
    await cleanUpPrivateFiles();
    await expect(isStored(file.objectKey)).resolves.toBe(false);

    const { rows } = await db.query(
      "SELECT 1 FROM private.file_removals WHERE file_id = $1",
      [file.fileId],
    );

    expect(rows).toEqual([]);
  });

  it("clears an abandoned upload and leaves a file in use", async () => {
    const abandoned = await started();
    const used = await added();
    expect((await send(abandoned.uploadUrl)).status).toBe(200);

    await cleanUpPrivateFiles();
    await expect(isStored(abandoned.objectKey)).resolves.toBe(true);

    await uploadEnds(abandoned.fileId);
    await uploadEnds(used.fileId);
    await cleanUpPrivateFiles();

    await expect(isStored(abandoned.objectKey)).resolves.toBe(false);
    expect((await finish(manager, abandoned.fileId)).status).toBe(404);
    await expect(isStored(used.objectKey)).resolves.toBe(true);
    expect((await download(reader, used.fileId)).status).toBe(200);
  });
});
