import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import type { Json, JsonObject } from "@asym/database/types";

import { createFakeSupabaseClient } from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import {
  runCheckPrivateFile,
  runCleanUpPrivateFiles,
  runOpenPrivateFile,
  runStartPrivateFile,
} from "../../../../../packages/api/src/storage/private-file-store";

const TENANT = "11111111-1111-4111-8111-111111111111";
const FILE = "22222222-2222-4222-8222-222222222222";
const OTHER_FILE = "33333333-3333-4333-8333-333333333333";
const PDF = new TextEncoder().encode("%PDF-1.7\nhandbook\n%%EOF\n");
const HTML = new TextEncoder().encode("<!doctype html><script>1</script>");

const keyOf = (id: string) => `${TENANT}/${id}`;

const digest = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

type Answer = (body: Json) => Response;

const says =
  (data: Json): Answer =>
  () =>
    Response.json(data);

const refused =
  (code: string, message: string): Answer =>
  () =>
    Response.json({ code, message }, { status: 400 });

const notFound = () =>
  Response.json(
    { statusCode: "404", error: "not_found", message: "Object not found" },
    { status: 400 },
  );

function world({
  commands = {},
  objects = {},
  storage,
}: {
  commands?: Record<string, Answer>;
  objects?: Record<string, Uint8Array>;
  storage?: (method: string, path: string) => Response | undefined;
}) {
  const stored = new Map(Object.entries(objects));
  const calls: string[] = [];
  const bodies: Record<string, Json[]> = {};

  const command = async (caller: string, name: string, call: Request) => {
    const body = z.json().parse(await call.json());
    calls.push(`${caller} ${name}`);
    (bodies[name] ??= []).push(body);
    const answer = commands[name];

    if (!answer) {
      throw new Error(`Unexpected command ${name}`);
    }

    return answer(body);
  };

  const object = async (call: Request, path: string) => {
    calls.push(`storage ${call.method} ${path}`);
    const answer = storage?.(call.method, path);

    if (answer) {
      return answer;
    }

    if (call.method === "POST" && path.startsWith("upload/sign/")) {
      const key = path.replace("upload/sign/", "");

      if (call.headers.get("x-upsert") === "true") {
        throw new Error("An upload link must never replace a file");
      }

      return Response.json({ url: `/object/${path}?token=once`, key });
    }

    if (call.method === "DELETE") {
      const { prefixes } = z
        .object({ prefixes: z.array(z.string()) })
        .parse(await call.json());

      for (const key of prefixes) {
        stored.delete(`${path}/${key}`);
      }

      return Response.json([]);
    }

    const bytes = stored.get(path);

    if (!bytes) {
      return notFound();
    }

    return new Response(call.method === "HEAD" ? null : new Blob([bytes]));
  };

  const client = (caller: string) =>
    createFakeSupabaseClient(async (input, init) => {
      const call = new Request(input, init);
      const { pathname } = new URL(call.url);
      const rpc = /^\/rest\/v1\/rpc\/(.+)$/.exec(pathname)?.[1];

      if (rpc !== undefined) {
        return await command(caller, rpc, call);
      }

      const path = /^\/storage\/v1\/object\/(.+)$/.exec(pathname)?.[1];

      if (path === undefined || caller !== "server") {
        throw new Error(`Unexpected request from ${caller}: ${pathname}`);
      }

      return await object(call, path);
    });

  return {
    admin: client("server"),
    session: client("person"),
    calls,
    bodies,
    stored,
  };
}

const pending = (over: JsonObject = {}) =>
  says({
    file_id: FILE,
    bucket: "private-files",
    object_key: keyOf(FILE),
    content_type: "application/pdf",
    byte_size: PDF.byteLength,
    status: "uploading",
    ...over,
  });

describe("starting an upload", () => {
  const request = {
    fileName: "Handbook.pdf",
    contentType: "application/pdf",
    byteSize: PDF.byteLength,
  };

  it("asks the database as the person first, then signs that one path", async () => {
    const { admin, session, calls, bodies } = world({
      commands: {
        start_staff_document: says({
          file_id: FILE,
          bucket: "private-files",
          object_key: keyOf(FILE),
        }),
      },
    });

    const started = await runStartPrivateFile(
      admin,
      session,
      "staff_document",
      request,
    );

    expect(calls).toEqual([
      "person start_staff_document",
      `storage POST upload/sign/private-files/${keyOf(FILE)}`,
    ]);
    expect(bodies.start_staff_document).toEqual([
      {
        p_file_name: "Handbook.pdf",
        p_content_type: "application/pdf",
        p_byte_size: PDF.byteLength,
      },
    ]);
    expect(Object.keys(started).sort()).toEqual(["fileId", "uploadUrl"]);
    expect(started.fileId).toBe(FILE);
    expect(started.uploadUrl).toContain(`${keyOf(FILE)}?token=once`);
  });

  it.each([
    ["42501", "tenant_guard: no", 403],
    ["22023", "file_type_not_allowed", 400],
    ["22023", "file_size_not_allowed", 400],
  ])(
    "makes no link when the database answers %s %s",
    async (code, message, status) => {
      const { admin, session, calls } = world({
        commands: { start_staff_document: refused(code, message) },
      });

      const attempt = runStartPrivateFile(
        admin,
        session,
        "staff_document",
        request,
      );

      await expect(attempt).rejects.toMatchObject({ status });
      await expect(attempt).rejects.not.toThrow(message);
      expect(calls).toEqual(["person start_staff_document"]);
    },
  );

  it("treats any other database error as a server error, not as an answer", async () => {
    const { admin, session, calls } = world({
      commands: {
        start_staff_document: refused("XX000", "relation private.x is broken"),
      },
    });

    await expect(
      runStartPrivateFile(admin, session, "staff_document", request),
    ).rejects.not.toHaveProperty("status");
    expect(calls).toEqual(["person start_staff_document"]);
  });
});

describe("checking an upload", () => {
  const check = ({ admin, session }: ReturnType<typeof world>) =>
    runCheckPrivateFile(admin, session, "staff_document", FILE);

  it("records the type, the size and the digest of the bytes it read", async () => {
    const files = world({
      commands: {
        pending_staff_document: pending(),
        record_checked_file: says({ checked: true }),
      },
      objects: { [`private-files/${keyOf(FILE)}`]: PDF },
    });

    await check(files);

    expect(files.calls.at(-1)).toBe("server record_checked_file");
    expect(files.bodies.record_checked_file).toEqual([
      {
        p_file_id: FILE,
        p_content_type: "application/pdf",
        p_byte_size: PDF.byteLength,
        p_sha256: digest(PDF),
      },
    ]);
  });

  it.each([
    ["a web page sent as a PDF", HTML, HTML.byteLength],
    ["fewer bytes than declared", PDF, PDF.byteLength + 1],
    ["more bytes than declared", PDF, PDF.byteLength - 1],
  ])("refuses %s and gives the file up", async (_label, bytes, declared) => {
    const files = world({
      commands: {
        pending_staff_document: pending({ byte_size: declared }),
        discard_file: says({ discarded: true }),
      },
      objects: { [`private-files/${keyOf(FILE)}`]: bytes },
    });

    await expect(check(files)).rejects.toMatchObject({
      status: 422,
      code: "file_content_differs",
    });
    expect(files.bodies.discard_file).toEqual([
      { p_file_id: FILE, p_reason: "refused" },
    ]);
    expect(files.bodies.record_checked_file).toBeUndefined();
  });

  it("stops reading a file that is larger than it said", async () => {
    let sent = 0;

    const files = world({
      commands: {
        pending_staff_document: pending({ byte_size: 10 }),
        discard_file: says({ discarded: true }),
      },
      storage: () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              sent += 1;
              controller.enqueue(new Uint8Array(1024));

              if (sent > 1000) {
                controller.close();
              }
            },
          }),
        ),
    });

    await expect(check(files)).rejects.toMatchObject({ status: 422 });
    expect(sent).toBeLessThan(20);
  });

  it("asks for the upload again when no bytes arrived, and keeps the file open", async () => {
    const files = world({ commands: { pending_staff_document: pending() } });

    await expect(check(files)).rejects.toMatchObject({
      status: 409,
      code: "file_not_uploaded",
    });
    expect(files.bodies.discard_file).toBeUndefined();
  });

  it("does not give a file up because Storage failed", async () => {
    const files = world({
      commands: { pending_staff_document: pending() },
      storage: () =>
        Response.json({ message: "upstream timed out" }, { status: 504 }),
    });

    await expect(check(files)).rejects.not.toHaveProperty("status");
    expect(files.bodies.discard_file).toBeUndefined();
  });

  it("does not read a checked file again", async () => {
    const files = world({
      commands: { pending_staff_document: pending({ status: "checked" }) },
    });

    await check(files);
    expect(files.calls).toEqual(["person pending_staff_document"]);
  });

  it("reads nothing for a person the database refuses", async () => {
    const files = world({
      commands: { pending_staff_document: refused("P0002", "File not found") },
    });

    await expect(check(files)).rejects.toMatchObject({ status: 404 });
    expect(files.calls).toEqual(["person pending_staff_document"]);
  });
});

describe("opening a file", () => {
  const open = ({ admin, session }: ReturnType<typeof world>) =>
    runOpenPrivateFile(admin, session, "staff_document", FILE);

  const ready = says({
    file_id: FILE,
    bucket: "private-files",
    object_key: keyOf(FILE),
    file_name: "Handbook.pdf",
    content_type: "application/pdf",
    byte_size: PDF.byteLength,
  });

  it("asks the database as the person on every request, then streams the bytes", async () => {
    const files = world({
      commands: { open_staff_document: ready },
      objects: { [`private-files/${keyOf(FILE)}`]: PDF },
    });

    for (const round of [1, 2]) {
      const { body, ...facts } = await open(files);

      expect(facts).toEqual({
        fileName: "Handbook.pdf",
        contentType: "application/pdf",
        byteSize: PDF.byteLength,
      });
      expect(new Uint8Array(await new Response(body).arrayBuffer())).toEqual(
        PDF,
      );
      expect(files.bodies.open_staff_document).toHaveLength(round);
    }
  });

  it.each([
    ["42501", 403],
    ["P0002", 404],
  ])("touches no bytes when the database answers %s", async (code, status) => {
    const files = world({
      commands: { open_staff_document: refused(code, "tenant_guard: no") },
      objects: { [`private-files/${keyOf(FILE)}`]: PDF },
    });

    await expect(open(files)).rejects.toMatchObject({ status });
    expect(files.calls).toEqual(["person open_staff_document"]);
  });

  it("fails as a server error when the bytes of a kept file are gone", async () => {
    const files = world({ commands: { open_staff_document: ready } });

    await expect(open(files)).rejects.not.toHaveProperty("status");
  });
});

describe("cleaning up", () => {
  const due = (...rows: [string, string][]) =>
    says(rows.map(([file_id, task]) => ({ file_id, task })));

  const idOf = (body: Json) =>
    z.object({ p_file_id: z.string() }).parse(body).p_file_id;

  const claim = (body: Json) =>
    Response.json({
      bucket: "private-files",
      object_key: keyOf(idOf(body)),
      attempt: 1,
    });

  const paths = [FILE, OTHER_FILE].map((id) => `private-files/${keyOf(id)}`);
  const both = Object.fromEntries(paths.map((path) => [path, PDF]));

  it("gives up an abandoned upload and deletes its bytes in the same run", async () => {
    const files = world({
      commands: {
        due_file_cleanup: due([FILE, "discard"], [OTHER_FILE, "remove"]),
        discard_file: says({ discarded: true }),
        claim_file_removal: claim,
        finish_file_removal: says({ done: false }),
      },
      objects: both,
    });

    await expect(runCleanUpPrivateFiles(files.admin)).resolves.toEqual({
      discarded: 1,
      removed: 2,
    });
    expect(files.bodies.discard_file).toEqual([
      { p_file_id: FILE, p_reason: "abandoned" },
    ]);
    expect(files.stored.size).toBe(0);
    expect(files.bodies.finish_file_removal).toEqual(
      [FILE, OTHER_FILE].map((id) => ({
        p_file_id: id,
        p_attempt: 1,
        p_problem: null,
      })),
    );
  });

  it("touches no bytes of a file the database kept or another run holds", async () => {
    const files = world({
      commands: {
        due_file_cleanup: due([FILE, "discard"], [OTHER_FILE, "remove"]),
        discard_file: says({ discarded: false }),
        claim_file_removal: says(null),
      },
      objects: both,
    });

    await expect(runCleanUpPrivateFiles(files.admin)).resolves.toEqual({
      discarded: 0,
      removed: 0,
    });
    expect(files.stored.size).toBe(2);
    expect(files.calls.filter((call) => call.startsWith("storage"))).toEqual(
      [],
    );
  });

  it.each([
    [
      "Storage refuses the deletion",
      (method: string) =>
        method === "DELETE"
          ? Response.json({ message: "no" }, { status: 500 })
          : undefined,
      "storage_remove_failed",
    ],
    [
      "the bytes are still there afterwards",
      (method: string) => (method === "DELETE" ? Response.json([]) : undefined),
      "storage_still_present",
    ],
    [
      "Storage does not say whether they are gone",
      (method: string) =>
        method === "HEAD" ? new Response(null, { status: 503 }) : undefined,
      "storage_verify_failed",
    ],
  ])(
    "records the problem, goes on, and fails the run when %s",
    async (_label, answer, problem) => {
      const files = world({
        commands: {
          due_file_cleanup: due([FILE, "remove"], [OTHER_FILE, "remove"]),
          claim_file_removal: claim,
          finish_file_removal: says({ done: false }),
        },
        objects: both,
        storage: (method, path) =>
          method === "HEAD" && path.endsWith(OTHER_FILE)
            ? notFound()
            : answer(method),
      });

      await expect(runCleanUpPrivateFiles(files.admin)).rejects.toThrow(
        /file cleanup/i,
      );
      expect(files.bodies.finish_file_removal).toHaveLength(2);
      expect(files.bodies.finish_file_removal?.[0]).toMatchObject({
        p_file_id: FILE,
        p_problem: problem,
      });
    },
  );

  it("goes on after one organization refuses, and still fails the run", async () => {
    const files = world({
      commands: {
        due_file_cleanup: due([FILE, "remove"], [OTHER_FILE, "remove"]),
        claim_file_removal: (body) =>
          idOf(body) === FILE ? refused("55P03", "fenced")(body) : claim(body),
        finish_file_removal: says({ done: true }),
      },
      objects: both,
    });

    await expect(runCleanUpPrivateFiles(files.admin)).rejects.toThrow(
      /1 .*file cleanup/i,
    );
    expect([...files.stored.keys()]).toEqual([paths[0]]);
  });
});
