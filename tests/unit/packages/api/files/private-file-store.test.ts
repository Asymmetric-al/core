import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import type { Json, JsonObject } from "@asym/database/types";

import { createFakeSupabaseClient } from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import type { FileKindRule } from "../../../../../packages/api/src/files/kinds";
import type { CommandClient } from "../../../../../packages/api/src/posts/command-client";
import {
  runCheckPrivateFile,
  runCleanUpPrivateFiles,
  runOpenPrivateFile,
  runReadUploadedPrivateFile,
  runStartPrivateFile,
} from "../../../../../packages/api/src/storage/private-file-store";
import { toApiHttpError } from "../../../../../packages/api/src/shared/http-errors";

const TENANT = "11111111-1111-4111-8111-111111111111";
const FILE = "22222222-2222-4222-8222-222222222222";
const OTHER_FILE = "33333333-3333-4333-8333-333333333333";
const PDF = new TextEncoder().encode("%PDF-1.7\nhandbook\n%%EOF\n");
const HTML = new TextEncoder().encode("<!doctype html><script>1</script>");

const RULE = z.custom<FileKindRule>().parse({
  bucket: "private-files",
  addBy: ["finance.view"],
  readBy: ["finance.view"],
  holdBy: ["finance.view"],
  retentionClass: "test_statement",
  maxBytes: 1024,
  contentTypes: ["application/pdf", "text/csv"],
  commands: {
    start: "start_test_statement",
    pending: "pending_test_statement",
    open: "open_test_statement",
  },
});

const GENERATION = "one-upload";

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

const storageSays = (statusCode: string, message: string, status = 400) =>
  Response.json({ statusCode, error: message, message }, { status });

const notFound = () => storageSays("404", "Object not found");

const STORAGE_FAILURES: [string, () => Response][] = [
  ["has no such bucket", () => storageSays("404", "Bucket not found")],
  ["refuses the key", () => storageSays("403", "Invalid Compact JWS")],
  ["is too busy", () => storageSays("429", "Too many requests", 429)],
  ["has no such route", () => storageSays("404", "Route not found", 404)],
  ["times out", () => storageSays("504", "upstream timed out", 504)],
];

async function failure<T>(attempt: Promise<T>) {
  try {
    await attempt;
  } catch (error) {
    return toApiHttpError(error);
  }

  throw new Error("Expected a failure");
}

function world({
  commands = {},
  objects = {},
  storage,
}: {
  commands?: Record<string, Answer>;
  objects?: Record<string, Uint8Array<ArrayBuffer>>;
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
    session: z.custom<CommandClient>().parse(client("person")),
    calls,
    bodies,
    stored,
  };
}

const place = {
  file_id: FILE,
  bucket: "private-files",
  object_key: keyOf(FILE),
};

const pending = (over: JsonObject = {}) =>
  says({
    ...place,
    content_type: "application/pdf",
    byte_size: PDF.byteLength,
    status: "uploading",
    object_generation: GENERATION,
    ...over,
  });

const ready = (over: JsonObject = {}) =>
  says({
    ...place,
    opened: true,
    file_name: "Handbook.pdf",
    content_type: "application/pdf",
    byte_size: PDF.byteLength,
    sha256: digest(PDF),
    ...over,
  });

const HANDBOOK = {
  fileName: "Handbook.pdf",
  contentType: "application/pdf",
  byteSize: PDF.byteLength,
};

describe("the object an answer names", () => {
  const steps = [
    {
      step: "start",
      command: "start_test_statement",
      says: (over: JsonObject) => says({ ...place, ...over }),
      run: async ({ admin, session }: ReturnType<typeof world>) => {
        await runStartPrivateFile(admin, session, RULE, HANDBOOK);
      },
    },
    {
      step: "check",
      command: "pending_test_statement",
      says: pending,
      run: async ({ admin, session }: ReturnType<typeof world>) => {
        await runCheckPrivateFile(admin, session, RULE, FILE);
      },
    },
    {
      step: "open",
      command: "open_test_statement",
      says: ready,
      run: async ({ admin, session }: ReturnType<typeof world>) => {
        await runOpenPrivateFile(admin, session, RULE, FILE);
      },
    },
  ] satisfies {
    step: string;
    command: string;
    says: (over: JsonObject) => Answer;
    run: (files: ReturnType<typeof world>) => Promise<void>;
  }[];

  const answers: [string, JsonObject][] = [
    ["another bucket", { bucket: "receipt-originals" }],
    ["another file", { object_key: keyOf(OTHER_FILE) }],
    ["a path below the file", { object_key: `${keyOf(FILE)}/x` }],
    ["a path above the file", { object_key: `x/${keyOf(FILE)}` }],
    ["no organization", { object_key: `../${FILE}` }],
    ["nothing it can read", { object_key: null }],
  ];

  it.each(
    steps.flatMap(({ step, ...rest }) =>
      answers.map(([label, over]) => ({ step, label, over, ...rest })),
    ),
  )(
    "is never $label, when the server key would $step it",
    async ({ command, says: answer, over, run }) => {
      const files = world({
        commands: { [command]: answer(over) },
        objects: {
          [`private-files/${keyOf(OTHER_FILE)}`]: PDF,
          [`receipt-originals/${keyOf(FILE)}`]: PDF,
        },
      });

      const { status } = await failure(run(files));

      expect(status).toBe(500);
      expect(files.calls).toEqual([`person ${command}`]);
    },
  );

  it("is found when the address wrote the id in capitals", async () => {
    const id = "ABCDEFAB-2222-4222-8222-222222222222";
    const file_id = id.toLowerCase();
    const object_key = keyOf(file_id);

    const files = world({
      commands: { open_test_statement: ready({ file_id, object_key }) },
      objects: { [`private-files/${object_key}`]: PDF },
    });

    const { body } = await runOpenPrivateFile(
      files.admin,
      files.session,
      RULE,
      id,
    );

    expect(new Uint8Array(await new Response(body).arrayBuffer())).toEqual(PDF);
  });
});

describe("starting an upload", () => {
  it("asks the database as the person first, then signs that one path", async () => {
    const { admin, session, calls, bodies } = world({
      commands: { start_test_statement: says(place) },
    });

    const started = await runStartPrivateFile(admin, session, RULE, HANDBOOK);

    expect(calls).toEqual([
      "person start_test_statement",
      `storage POST upload/sign/private-files/${keyOf(FILE)}`,
    ]);
    expect(bodies.start_test_statement).toEqual([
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
    ["55000", "too_many_unfinished_uploads", 409],
  ])(
    "makes no link when the database answers %s %s",
    async (code, message, status) => {
      const { admin, session, calls } = world({
        commands: { start_test_statement: refused(code, message) },
      });

      const attempt = runStartPrivateFile(admin, session, RULE, HANDBOOK);

      await expect(attempt).rejects.toMatchObject({ status });
      await expect(attempt).rejects.not.toThrow(message);
      expect(calls).toEqual(["person start_test_statement"]);
    },
  );

  it("treats any other database error as a server error, not as an answer", async () => {
    const { admin, session, calls } = world({
      commands: {
        start_test_statement: refused("XX000", "relation private.x is broken"),
      },
    });

    const { status, message } = await failure(
      runStartPrivateFile(admin, session, RULE, HANDBOOK),
    );

    expect(status).toBe(500);
    expect(message).not.toContain("private.x");
    expect(calls).toEqual(["person start_test_statement"]);
  });

  it.each(["22P02", "23505", "PGRST116"])(
    "does not blame the person for the database code %s",
    async (code) => {
      const { admin, session } = world({
        commands: { start_test_statement: refused(code, "a broken command") },
      });

      await expect(
        failure(runStartPrivateFile(admin, session, RULE, HANDBOOK)),
      ).resolves.toMatchObject({ status: 500 });
    },
  );

  it.each(STORAGE_FAILURES)(
    "is unavailable, and never the person's fault, when Storage %s",
    async (_label, storage) => {
      const { admin, session } = world({
        commands: { start_test_statement: says(place) },
        storage,
      });

      const { status, cause } = await failure(
        runStartPrivateFile(admin, session, RULE, HANDBOOK),
      );

      expect(status).toBe(503);
      expect(cause).toBeInstanceOf(Error);
    },
  );
});

describe("checking an upload", () => {
  const check = ({ admin, session }: ReturnType<typeof world>) =>
    runCheckPrivateFile(admin, session, RULE, FILE);

  it("records the type, the size and the digest of the bytes it read", async () => {
    const files = world({
      commands: {
        pending_test_statement: pending(),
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
        p_object_generation: GENERATION,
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
        pending_test_statement: pending({ byte_size: declared }),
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
        pending_test_statement: pending({ byte_size: 10 }),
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

  it.each([
    ["the database sees no object", { object_generation: null }],
    ["Storage has no bytes", {}],
  ])(
    "asks for the upload again when %s, and keeps the file open",
    async (_label, over) => {
      const files = world({
        commands: { pending_test_statement: pending(over) },
      });

      await expect(check(files)).rejects.toMatchObject({
        status: 409,
        code: "file_not_uploaded",
      });
      expect(files.bodies.discard_file).toBeUndefined();
    },
  );

  it.each(STORAGE_FAILURES)(
    "is unavailable, and does not give the file up, when Storage %s",
    async (_label, storage) => {
      const files = world({
        commands: { pending_test_statement: pending() },
        storage,
      });

      const { status, cause } = await failure(check(files));

      expect(status).toBe(503);
      expect(cause).toBeInstanceOf(Error);
      expect(files.bodies.discard_file).toBeUndefined();
    },
  );

  it("is unavailable, and does not give the file up, when Storage stops in the middle", async () => {
    const files = world({
      commands: { pending_test_statement: pending() },
      storage: () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(PDF.subarray(0, 8));
            },
            pull(controller) {
              controller.error(new TypeError("terminated"));
            },
          }),
        ),
    });

    await expect(failure(check(files))).resolves.toMatchObject({ status: 503 });
    expect(files.bodies.discard_file).toBeUndefined();
  });

  it("is a server error when the server's own command is refused", async () => {
    const files = world({
      commands: {
        pending_test_statement: pending(),
        record_checked_file: refused("42501", "permission denied for function"),
      },
      objects: { [`private-files/${keyOf(FILE)}`]: PDF },
    });

    await expect(failure(check(files))).resolves.toMatchObject({ status: 500 });
  });

  it("asks for the upload again when it changed while it was checked", async () => {
    const files = world({
      commands: {
        pending_test_statement: pending(),
        record_checked_file: refused("55000", "file_changed"),
      },
      objects: { [`private-files/${keyOf(FILE)}`]: PDF },
    });

    await expect(check(files)).rejects.toMatchObject({
      status: 409,
      code: "file_changed",
    });
  });

  it("takes a CSV only when all of it is text", async () => {
    const start = "a,b\n".repeat(1000);

    const [clean, dirty] = [`${start}1,2\n`, `${start}\u0000${start}`].map(
      (value) => new TextEncoder().encode(value),
    );

    for (const [bytes, last] of [
      [clean, "server record_checked_file"],
      [dirty, "server discard_file"],
    ] as const) {
      const files = world({
        commands: {
          pending_test_statement: pending({
            content_type: "text/csv",
            byte_size: bytes?.byteLength ?? 0,
          }),
          record_checked_file: says({ checked: true }),
          discard_file: says({ discarded: true }),
        },
        objects: { [`private-files/${keyOf(FILE)}`]: bytes ?? PDF },
      });

      await check(files).catch(() => null);
      expect(files.calls.at(-1)).toBe(last);
    }
  });

  it("takes a kept file as done, from its status alone", async () => {
    const files = world({
      commands: { pending_test_statement: says({ status: "ready" }) },
    });

    await check(files);
    expect(files.calls).toEqual(["person pending_test_statement"]);
  });

  it("does not read a checked file again", async () => {
    const files = world({
      commands: {
        pending_test_statement: pending({
          status: "checked",
          sha256: digest(PDF),
        }),
      },
    });

    await check(files);
    expect(files.calls).toEqual(["person pending_test_statement"]);
  });

  it("reads nothing for a person the database refuses", async () => {
    const files = world({
      commands: { pending_test_statement: refused("P0002", "File not found") },
    });

    await expect(check(files)).rejects.toMatchObject({ status: 404 });
    expect(files.calls).toEqual(["person pending_test_statement"]);
  });
});

describe("reading a checked file before it is kept", () => {
  const read = ({ admin, session }: ReturnType<typeof world>) =>
    runReadUploadedPrivateFile(admin, session, RULE, FILE);

  const checked = (over: JsonObject = {}) =>
    pending({ status: "checked", sha256: digest(PDF), ...over });

  it("gives the bytes and the recorded digest", async () => {
    const files = world({
      commands: { pending_test_statement: checked() },
      objects: { [`private-files/${keyOf(FILE)}`]: PDF },
    });

    const { bytes, sha256 } = await read(files);

    expect(new Uint8Array(bytes)).toEqual(PDF);
    expect(sha256).toBe(digest(PDF));
  });

  it.each([
    ["other bytes of the same length", PDF.map((byte) => byte ^ 1)],
    ["fewer bytes", PDF.subarray(0, -1)],
    ["more bytes", new Uint8Array([...PDF, 1])],
  ])("gives nothing when Storage holds %s", async (_label, bytes) => {
    const files = world({
      commands: { pending_test_statement: checked() },
      objects: { [`private-files/${keyOf(FILE)}`]: new Uint8Array(bytes) },
    });

    await expect(read(files)).rejects.toMatchObject({
      status: 409,
      code: "file_changed",
    });
  });

  it("gives nothing when the bytes are gone", async () => {
    const files = world({ commands: { pending_test_statement: checked() } });

    await expect(read(files)).rejects.toMatchObject({ code: "file_changed" });
  });

  it.each([
    ["was not checked", pending(), "file_not_checked"],
    ["is kept", says({ status: "ready" }), "file_already_kept"],
  ])("touches no bytes of a file that %s", async (_label, answer, code) => {
    const files = world({
      commands: { pending_test_statement: answer },
      objects: { [`private-files/${keyOf(FILE)}`]: PDF },
    });

    await expect(read(files)).rejects.toMatchObject({ status: 409, code });
    expect(files.calls).toEqual(["person pending_test_statement"]);
  });

  it("is unavailable when Storage stops in the middle", async () => {
    const files = world({
      commands: { pending_test_statement: checked() },
      storage: () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(PDF.subarray(0, 8));
            },
            pull(controller) {
              controller.error(new TypeError("terminated"));
            },
          }),
        ),
    });

    await expect(read(files)).rejects.toMatchObject({ status: 503 });
  });
});

describe("opening a file", () => {
  const open = ({ admin, session }: ReturnType<typeof world>) =>
    runOpenPrivateFile(admin, session, RULE, FILE);

  it("asks the database as the person on every request, then streams the bytes", async () => {
    const files = world({
      commands: { open_test_statement: ready() },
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
      expect(files.bodies.open_test_statement).toHaveLength(round);
    }
  });

  it.each([
    ["42501", 403],
    ["P0002", 404],
  ])("touches no bytes when the database answers %s", async (code, status) => {
    const files = world({
      commands: { open_test_statement: refused(code, "tenant_guard: no") },
      objects: { [`private-files/${keyOf(FILE)}`]: PDF },
    });

    await expect(open(files)).rejects.toMatchObject({ status });
    expect(files.calls).toEqual(["person open_test_statement"]);
  });

  it.each([
    ["not_permitted", 403],
    ["not_found", 404],
  ])(
    "touches no bytes when the database recorded the refusal %s",
    async (refusal, status) => {
      const files = world({
        commands: { open_test_statement: says({ opened: false, refusal }) },
        objects: { [`private-files/${keyOf(FILE)}`]: PDF },
      });

      await expect(open(files)).rejects.toMatchObject({ status });
      expect(files.calls).toEqual(["person open_test_statement"]);
    },
  );

  it.each([
    ["other bytes of the same length", PDF.map((byte) => byte ^ 1)],
    ["fewer bytes", PDF.subarray(0, -1)],
    ["more bytes", new Uint8Array([...PDF, 1])],
  ])("never completes a download of %s", async (_label, bytes) => {
    const files = world({
      commands: { open_test_statement: ready() },
      objects: { [`private-files/${keyOf(FILE)}`]: new Uint8Array(bytes) },
    });

    const { body } = await open(files);

    await expect(new Response(body).arrayBuffer()).rejects.toThrow(
      /its record/,
    );
  });

  it("fails as a server error when the bytes of a kept file are gone", async () => {
    const files = world({ commands: { open_test_statement: ready() } });

    await expect(failure(open(files))).resolves.toMatchObject({ status: 500 });
  });

  it.each(STORAGE_FAILURES)(
    "is unavailable, and never the reader's fault, when Storage %s",
    async (_label, storage) => {
      const files = world({
        commands: { open_test_statement: ready() },
        storage,
      });

      const { status, cause } = await failure(open(files));

      expect(status).toBe(503);
      expect(cause).toBeInstanceOf(Error);
    },
  );

  it("holds the last bytes back until the digest is right", async () => {
    const files = world({
      commands: { open_test_statement: ready() },
      storage: () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(PDF.subarray(0, 5));
              controller.enqueue(PDF.subarray(5).map((byte) => byte ^ 1));
              controller.close();
            },
          }),
        ),
    });

    const { body } = await open(files);
    const reader = body.getReader();

    await expect(reader.read()).resolves.toEqual({
      done: false,
      value: PDF.subarray(0, 5),
    });
    await expect(reader.read()).rejects.toThrow(/differs from its record/);
  });
});

describe("what an error may say", () => {
  const SECRET = `private-files/${keyOf(FILE)} Handbook.pdf`;

  const told = (error: unknown): string =>
    error instanceof Error
      ? `${error.message} ${JSON.stringify(error)} ${told(error.cause)}`
      : String(error);

  it.each([
    [
      "the database",
      world({ commands: { open_test_statement: refused("XX000", SECRET) } }),
    ],
    [
      "Storage",
      world({
        commands: { open_test_statement: ready() },
        storage: () => storageSays("500", SECRET, 500),
      }),
    ],
    [
      "an answer of another shape",
      world({ commands: { open_test_statement: says({ told: SECRET }) } }),
    ],
    [
      "an answer that names another object",
      world({
        commands: { open_test_statement: ready({ object_key: SECRET }) },
      }),
    ],
  ])(
    "is no file name, object address or organization, after %s failed",
    async (_label, { admin, session }) => {
      const error: unknown = await runOpenPrivateFile(
        admin,
        session,
        RULE,
        FILE,
      ).catch((error_: unknown) => error_);

      expect(error).toBeInstanceOf(Error);
      expect(told(error)).not.toMatch(
        new RegExp(`Handbook|${TENANT}|${FILE}|private-files`),
      );
    },
  );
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
